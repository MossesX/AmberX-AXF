"""Decide which conversation a parsed backup message belongs to.

Pure functions, no sibling imports. Messages are the dicts the streaming parser
produces from an SMS Backup & Restore XML file:

    sms: {"kind": "sms", "date_ms": int, "body": str, "direction": "in"|"out",
          "addresses": ["+15551234567"], "contact_name": "Alice"}
    mms: {"kind": "mms", "date_ms": int, "body": str, "direction": "in"|"out",
          "addresses": [{"number": "...", "role": "from"|"to"|"cc"}, ...],
          "contact_name": "Alice, Bob", "address": "num1~num2",
          "parts": [{"content_type": "image/jpeg", "size": 1234}, ...]}

RCS chats arrive as mms rows (kind "mms" or "rcs"); they are handled the same way.
Unknown keys are ignored and missing ones default, so the parser can grow.
"""
from __future__ import annotations

import hashlib
import re
from collections import Counter
from typing import Any, Iterable

# Placeholder SB&R writes as the "from" of outgoing MMS when the phone did not know its own number.
_SELF_TOKENS = {"insert-address-token", ""}
_UNKNOWN_NAMES = {"", "(unknown)", "unknown", "null"}
_SMIL_TYPES = {"application/smil", "application/vnd.wap.smil"}


def normalize_number(raw: Any) -> str:
    """Canonical form of an address.

    US numbers become +1XXXXXXXXXX, other international numbers +<digits>, short
    codes stay as their digits, email and alphanumeric senders stay as they are
    (emails lowercased). The MMS self placeholder normalizes to "".
    """
    if raw is None:
        return ""
    text = str(raw).strip()
    if text.lower() in _SELF_TOKENS:
        return ""
    if "@" in text:
        return text.lower()
    digits = re.sub(r"\D", "", text)
    if not digits:
        return text  # alphanumeric sender id such as a bank or carrier name
    letters = re.sub(r"[\d\s()+\-./]", "", text)
    if letters and not re.fullmatch(r"(?i)(ext?|x)\.?", letters):
        return text  # mixed sender like "AT&T 611": keep it verbatim
    plus = text.lstrip().startswith("+")
    if plus:
        return "+" + digits
    if digits.startswith("00") and len(digits) > 8:
        return "+" + digits[2:]
    if len(digits) == 10 and digits[0] not in "01":
        return "+1" + digits
    if len(digits) == 11 and digits[0] == "1":
        return "+" + digits
    if len(digits) <= 6:
        return digits  # short code
    if len(digits) > 11:
        return "+" + digits  # international number written without the plus
    return digits


def _norm_set(numbers: Iterable[Any] | None) -> set[str]:
    return {n for n in (normalize_number(x) for x in (numbers or ())) if n}


def _direction(msg: dict) -> str:
    d = str(msg.get("direction") or "").lower()
    if d in ("out", "sent", "outgoing", "2"):
        return "out"
    return "in"


def _is_mms(msg: dict) -> bool:
    if str(msg.get("kind") or "").lower() in ("mms", "rcs"):
        return True
    return any(isinstance(a, dict) for a in msg.get("addresses") or ())


def _sms_addresses(msg: dict) -> list[str]:
    """Raw address strings of an sms row (group sms may join numbers with '~')."""
    out: list[str] = []
    for a in msg.get("addresses") or ():
        raw = a.get("number") if isinstance(a, dict) else a
        out.extend(p for p in re.split(r"[~;]", str(raw or "")) if p.strip())
    if not out and msg.get("address"):
        out.extend(p for p in re.split(r"[~;]", str(msg["address"])) if p.strip())
    return out


def _mms_addresses(msg: dict) -> list[tuple[str, str]]:
    """(normalized number, role) for each mms address, duplicates removed (RCS repeats them)."""
    seen: set[tuple[str, str]] = set()
    out: list[tuple[str, str]] = []
    for a in msg.get("addresses") or ():
        if isinstance(a, dict):
            number = normalize_number(a.get("number") or a.get("address"))
            role = str(a.get("role") or a.get("type") or "").lower()
        else:
            number, role = normalize_number(a), ""
        role = {"137": "from", "151": "to", "130": "cc", "129": "bcc"}.get(role, role)
        if (number, role) not in seen:
            seen.add((number, role))
            out.append((number, role))
    return out


def _mms_from(msg: dict) -> str:
    for number, role in _mms_addresses(msg):
        if role == "from":
            return number
    return ""


def participants(msg: dict, own_numbers: Iterable[Any] | None = None) -> list[str]:
    """The other people in the conversation, normalized and sorted.

    Own numbers are removed. When own numbers are unknown, the "from" of an
    outgoing mms and the single "to" of an incoming one-to-one mms are taken as
    the owner. A note-to-self (nobody else left) keeps the owner's number.
    """
    own = _norm_set(own_numbers)
    if not _is_mms(msg):
        numbers = _norm_set(_sms_addresses(msg))
        others = numbers - own
        return sorted(others or numbers)

    addrs = _mms_addresses(msg)
    direction = _direction(msg)
    numbers = {n for n, _ in addrs if n}
    others = numbers - own
    if not own:
        if direction == "out":
            others -= {n for n, r in addrs if r == "from" and n}
        else:
            tos = {n for n, r in addrs if r in ("to", "cc", "bcc") and n}
            sender = _mms_from(msg)
            if len(tos) == 1 and sender and sender not in tos:
                others -= tos
    if not others:
        return sorted(numbers)
    return sorted(others)


def infer_own_numbers(messages: Iterable[dict]) -> set[str]:
    """Guess the owner's numbers from a sample of messages.

    1. The "from" address of outgoing mms (skipping the placeholder token).
    2. Otherwise the address present in every group mms (three or more
       addresses), when there are at least two different groups to compare.
    3. Otherwise the single "to" of incoming one-to-one mms, if one number
       clearly dominates.
    """
    from_out: Counter[str] = Counter()
    groups: list[frozenset[str]] = []
    to_in: Counter[str] = Counter()
    for msg in messages:
        if not _is_mms(msg):
            continue
        addrs = _mms_addresses(msg)
        numbers = frozenset(n for n, _ in addrs if n)
        if _direction(msg) == "out":
            sender = _mms_from(msg)
            if sender:
                from_out[sender] += 1
        else:
            tos = [n for n, r in addrs if r == "to" and n]
            if len(numbers) == 2 and len(tos) == 1:
                to_in[tos[0]] += 1
        if len(numbers) >= 3:
            groups.append(numbers)

    if from_out:
        return set(from_out)
    distinct = set(groups)
    if len(distinct) >= 2:
        common = frozenset.intersection(*distinct)
        if common:
            return set(common)
    if to_in:
        (top, count), = to_in.most_common(1)
        if count * 2 > sum(to_in.values()):
            return {top}
    return set()


def thread_key(numbers: Iterable[Any]) -> str:
    """Stable conversation key: sorted, de-duplicated normalized numbers joined with commas."""
    return ",".join(sorted(_norm_set(numbers)))


def _split_names(contact_name: Any) -> list[str]:
    if not contact_name:
        return []
    return [p.strip() for p in str(contact_name).split(",")]


def _known(name: str) -> bool:
    return name.strip().lower() not in _UNKNOWN_NAMES


def thread_name(contact_name: Any, numbers: Iterable[Any]) -> str:
    """Display name: the backup's contact names when present, the numbers otherwise.

    Group rows carry comma-separated names with "(Unknown)" for unsaved
    contacts; unknown entries are dropped and counted as "+N".
    """
    nums = sorted(_norm_set(numbers))
    names = _split_names(contact_name)
    known = [n for n in names if _known(n)]
    if not known:
        return ", ".join(nums) if nums else "Unknown"
    seen: list[str] = []
    for n in known:
        if n not in seen:
            seen.append(n)
    extra = max(len(nums), len(names)) - len(seen)
    label = ", ".join(seen)
    return f"{label} +{extra}" if extra > 0 and len(nums) > 1 else label


def _name_map(msg: dict) -> dict[str, str]:
    """number -> contact name, from the row's "address" (~ separated) and "contact_name" (comma separated)."""
    names = _split_names(msg.get("contact_name"))
    raw = msg.get("address")
    if raw:
        numbers = [normalize_number(p) for p in re.split(r"[~;]", str(raw)) if p.strip()]
    elif not _is_mms(msg):
        numbers = [normalize_number(a) for a in _sms_addresses(msg)]
    else:
        numbers = []
    out: dict[str, str] = {}
    if numbers and len(numbers) == len(names):
        for number, name in zip(numbers, names):
            if number and _known(name):
                out[number] = name
    return out


def sender_of(msg: dict, own_numbers: Iterable[Any] | None = None) -> tuple[str, str | None, str]:
    """(sender_number, sender_name or None, direction) for one message.

    Outgoing messages are sent by the owner: their configured number (or the
    mms "from" when it is a real number) with no name. Incoming ones are sent
    by the sms address or the mms "from" address, named from the backup's
    contact names when they can be matched.
    """
    own = sorted(_norm_set(own_numbers))
    direction = _direction(msg)
    if direction == "out":
        sender = _mms_from(msg) if _is_mms(msg) else ""
        if not sender or (own and sender not in own):
            sender = own[0] if own else sender
        return sender, None, "out"

    if _is_mms(msg):
        sender = _mms_from(msg)
        if not sender:
            others = participants(msg, own_numbers)
            sender = others[0] if len(others) == 1 else ""
    else:
        addrs = [normalize_number(a) for a in _sms_addresses(msg)]
        addrs = [a for a in addrs if a and a not in own] or [a for a in addrs if a]
        sender = addrs[0] if addrs else ""

    names = _name_map(msg)
    name = names.get(sender)
    if name is None:
        # One-to-one row with a single contact name: that name is the sender's.
        single = _split_names(msg.get("contact_name"))
        if len(single) == 1 and _known(single[0]) and len(participants(msg, own_numbers)) == 1:
            name = single[0]
    return sender, name, "in"


def _part_sizes(msg: dict) -> list[int]:
    sizes: list[int] = []
    for p in msg.get("parts") or ():
        ctype = str(p.get("content_type") or p.get("ct") or "").lower()
        if ctype in _SMIL_TYPES:
            continue
        size = p.get("size")
        if size is None:
            data = p.get("data")
            text = p.get("text")
            size = len(data) if data is not None else len(text or "")
        try:
            sizes.append(int(size))
        except (TypeError, ValueError):
            sizes.append(0)
    return sorted(sizes)


def dedupe_key(msg: dict) -> str:
    """sha256 identifying a message across backups.

    Covers kind, date_ms, sender, body and the non-smil part count and sizes.
    The sender is "me" for outgoing messages (the mms "from" of the owner varies
    between backups) and the normalized address otherwise, so the same message
    from two backups, in any number format, yields the same key.
    """
    kind = "sms" if not _is_mms(msg) else "mms"
    if _direction(msg) == "out":
        sender = "me"
    elif kind == "mms":
        sender = _mms_from(msg)
    else:
        addrs = sorted(_norm_set(_sms_addresses(msg)))
        sender = addrs[0] if len(addrs) == 1 else ",".join(addrs)
    sizes = _part_sizes(msg)
    body = str(msg.get("body") or "").replace("\r\n", "\n")
    payload = "\x1f".join([
        kind,
        str(int(msg.get("date_ms") or 0)),
        sender,
        body,
        str(len(sizes)),
        ",".join(str(s) for s in sizes),
    ])
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()
