"""Streaming parser for SMS Backup & Restore XML files.

``iter_backup(path)`` walks a backup of any size without holding it in
memory: the file is fed to an incremental pull parser in fixed-size chunks
and every ``<sms>`` / ``<mms>`` element is cleared and detached as soon as it
has been turned into a plain dict.

Yields, in order:

* ``{"type": "header", "claimed_count": int | None}`` taken from the
  ``count`` attribute of the root ``<smses>`` element.
* One dict per message:

  - ``{"type": "sms", "addresses": [str], "direction": "in" | "out",
    "date_ms": int, "body": str, "contact_name": str}``
  - ``{"type": "mms", "addresses": [{"number": str, "role": "from" | "to" |
    "cc" | "bcc"}], "direction": "in" | "out", "date_ms": int,
    "contact_name": str, "body": str,
    "parts": [{"seq": int, "content_type": str, "name": str,
    "data_b64": str | None}]}``

RCS chats are exported as ``<mms>`` rows and are parsed the same way.

The backup app writes emoji outside the Basic Multilingual Plane as UTF-16
surrogate-pair character references (``&#55357;&#56832;``), which XML
parsers reject. The raw byte stream is rewritten before parsing so such pairs
become one valid reference, and any other reference to a character XML does
not allow is replaced (lone surrogates) or dropped (control characters).

This module deliberately imports nothing from sibling modules.
"""

from __future__ import annotations

import base64
import binascii
import re
from typing import Any, Dict, Iterator, List, Optional

try:  # lxml is faster and supports huge_tree; the stdlib parser is the fallback.
    from lxml import etree as _lxml_etree  # type: ignore
except ImportError:  # pragma: no cover - depends on the environment
    _lxml_etree = None

import xml.etree.ElementTree as _std_etree

CHUNK_SIZE = 1 << 20  # 1 MiB per feed

# addr type codes from the MMS spec (PduHeaders): FROM, TO, CC, BCC.
ADDR_ROLES = {"137": "from", "151": "to", "130": "cc", "129": "bcc"}

# sms type: 1 inbox, 2 sent, 3 draft, 4 outbox, 5 failed, 6 queued.
# mms msg_box: 1 inbox, 2 sent, 3 drafts, 4 outbox.
_OUT_BOXES = {"2", "3", "4", "5", "6"}

_EMPTY_VALUES = {"null", "(unknown)"}

# Android writes this placeholder for the device owner's own number in MMS
# addr lists; it is not a participant.
_SELF_PLACEHOLDER = "insert-address-token"

_CHAR_REF = rb"&#(x[0-9A-Fa-f]+|X[0-9A-Fa-f]+|[0-9]+);"
_CHAR_REF_RE = re.compile(_CHAR_REF)
_TRAILING_REF_RE = re.compile(_CHAR_REF + rb"$")
_REPLACEMENT_REF = b"&#65533;"
# A pair of references is at most ~20 bytes; keep a generous margin.
_CARRY_WINDOW = 48


# ---------------------------------------------------------------------------
# Character-reference repair
# ---------------------------------------------------------------------------

def _ref_value(token: bytes) -> Optional[int]:
    try:
        if token[:1] in (b"x", b"X"):
            return int(token[1:], 16)
        return int(token)
    except ValueError:
        return None


def _is_xml_char(cp: int) -> bool:
    return (
        cp in (0x9, 0xA, 0xD)
        or 0x20 <= cp <= 0xD7FF
        or 0xE000 <= cp <= 0xFFFD
        or 0x10000 <= cp <= 0x10FFFF
    )


def _render_ref(cp: Optional[int]) -> bytes:
    if cp is None:
        return _REPLACEMENT_REF
    if _is_xml_char(cp):
        return b"&#%d;" % cp
    if 0xD800 <= cp <= 0xDFFF or cp > 0x10FFFF:
        return _REPLACEMENT_REF  # unpaired surrogate or out of range
    return b""  # control characters XML 1.0 forbids: drop them


def fix_char_refs(data: bytes) -> bytes:
    """Rewrite numeric character references in a complete byte block.

    Adjacent high/low surrogate references become one reference to the
    combined code point; references to characters XML forbids are replaced
    or dropped (see ``_render_ref``).
    """
    if b"&#" not in data:
        return data
    out: List[bytes] = []
    pos = 0
    pending = None  # (match, code point) of a high surrogate awaiting its pair
    for m in _CHAR_REF_RE.finditer(data):
        cp = _ref_value(m.group(1))
        if pending is not None:
            pm, pcp = pending
            pending = None
            if m.start() == pm.end() and cp is not None and 0xDC00 <= cp <= 0xDFFF:
                out.append(data[pos:pm.start()])
                out.append(b"&#%d;" % (0x10000 + ((pcp - 0xD800) << 10) + (cp - 0xDC00)))
                pos = m.end()
                continue
            out.append(data[pos:pm.start()])
            out.append(_REPLACEMENT_REF)
            pos = pm.end()
        if cp is not None and 0xD800 <= cp <= 0xDBFF:
            pending = (m, cp)
            continue
        if cp is not None and _is_xml_char(cp):
            continue  # already valid: leave the original bytes untouched
        out.append(data[pos:m.start()])
        out.append(_render_ref(cp))
        pos = m.end()
    if pending is not None:
        pm, _ = pending
        out.append(data[pos:pm.start()])
        out.append(_REPLACEMENT_REF)
        pos = pm.end()
    if pos == 0:
        return data
    out.append(data[pos:])
    return b"".join(out)


def _split_carry(chunk: bytes) -> int:
    """Index from which the chunk must be held back for the next round.

    Any character reference that starts near the end of the chunk may be
    incomplete, or may be the first half of a surrogate pair whose second
    half is in the next chunk, so it is carried over unprocessed.
    """
    start = max(0, len(chunk) - _CARRY_WINDOW)
    idx = chunk.find(b"&", start)
    if idx == -1:
        return len(chunk)
    # If a complete reference sits right before the carried text it may be
    # a high surrogate waiting for its partner: carry it as well.
    while True:
        m = _TRAILING_REF_RE.search(chunk, max(0, idx - 16), idx)
        if not m:
            break
        idx = m.start()
    return idx


def _iter_fixed_chunks(fh, chunk_size: int = CHUNK_SIZE) -> Iterator[bytes]:
    carry = b""
    while True:
        raw = fh.read(chunk_size)
        if not raw:
            break
        data = carry + raw
        cut = _split_carry(data)
        carry = data[cut:]
        if cut:
            yield fix_char_refs(data[:cut])
    if carry:
        yield fix_char_refs(carry)


# ---------------------------------------------------------------------------
# Field helpers
# ---------------------------------------------------------------------------

def _clean(value: Optional[str]) -> str:
    """Normalise an attribute value: missing, 'null' and '(Unknown)' -> ''."""
    if value is None:
        return ""
    stripped = value.strip()
    if stripped.lower() in _EMPTY_VALUES:
        return ""
    return value


def _int(value: Optional[str], default: Optional[int] = None) -> Optional[int]:
    if value is None:
        return default
    try:
        return int(value.strip())
    except (ValueError, AttributeError):
        try:
            return int(float(value))
        except (ValueError, TypeError):
            return default


def _date_ms(value: Optional[str]) -> int:
    ms = _int(value, 0) or 0
    # Some exporters write MMS dates in seconds; ms values are >= 1e11 for
    # any date after 1973.
    if 0 < ms < 100_000_000_000:
        ms *= 1000
    return ms


def _direction(box: Optional[str]) -> str:
    return "out" if (box or "").strip() in _OUT_BOXES else "in"


def _strip_ns(tag: Any) -> str:
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1]


def _decode_text_part(attrs) -> str:
    text = attrs.get("text")
    if text is not None and _clean(text):
        return text
    data = attrs.get("data")
    if data and _clean(data):
        try:
            raw = base64.b64decode(data, validate=False)
        except (binascii.Error, ValueError):
            return ""
        return raw.decode("utf-8", errors="replace")
    return ""


def _sms_row(attrs) -> Dict[str, Any]:
    address = _clean(attrs.get("address"))
    return {
        "type": "sms",
        "addresses": [address] if address else [],
        "direction": _direction(attrs.get("type")),
        "date_ms": _date_ms(attrs.get("date")),
        "body": _clean(attrs.get("body")),
        "contact_name": _clean(attrs.get("contact_name")),
    }


def _mms_row(elem) -> Dict[str, Any]:
    attrs = elem.attrib
    addresses: List[Dict[str, str]] = []
    texts: List[str] = []
    parts: List[Dict[str, Any]] = []
    seen = set()

    for child in elem:
        tag = _strip_ns(child.tag)
        if tag == "addrs":
            for addr in child:
                if _strip_ns(addr.tag) != "addr":
                    continue
                number = _clean(addr.get("address")).strip()
                if not number or number.lower() == _SELF_PLACEHOLDER:
                    continue
                role = ADDR_ROLES.get((addr.get("type") or "").strip(), "to")
                key = (number, role)
                if key in seen:
                    continue
                seen.add(key)
                addresses.append({"number": number, "role": role})
        elif tag == "parts":
            for part in child:
                if _strip_ns(part.tag) != "part":
                    continue
                pattrs = part.attrib
                ctype = (_clean(pattrs.get("ct")) or "").strip().lower()
                if ctype == "application/smil":
                    continue
                if ctype == "text/plain":
                    text = _decode_text_part(pattrs)
                    if text:
                        texts.append(text)
                    continue
                data = _clean(pattrs.get("data")) or None
                if data is None:
                    # Some text-like attachments (vCards) carry inline text.
                    text = _clean(pattrs.get("text"))
                    if text:
                        data = base64.b64encode(text.encode("utf-8")).decode("ascii")
                name = (
                    _clean(pattrs.get("name"))
                    or _clean(pattrs.get("cl"))
                    or _clean(pattrs.get("fn"))
                )
                parts.append(
                    {
                        "seq": _int(pattrs.get("seq"), 0),
                        "content_type": ctype or "application/octet-stream",
                        "name": name,
                        "data_b64": data,
                    }
                )

    if not addresses:
        # Fall back to the row's own address list ("a~b~c").
        for number in (_clean(attrs.get("address")) or "").split("~"):
            number = number.strip()
            if number and number.lower() != _SELF_PLACEHOLDER and (number, "to") not in seen:
                seen.add((number, "to"))
                addresses.append({"number": number, "role": "to"})

    return {
        "type": "mms",
        "addresses": addresses,
        "direction": _direction(attrs.get("msg_box")),
        "date_ms": _date_ms(attrs.get("date")),
        "contact_name": _clean(attrs.get("contact_name")),
        "body": "\n".join(texts),
        "parts": parts,
    }


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def _make_parser():
    if _lxml_etree is not None:
        return _lxml_etree.XMLPullParser(
            events=("start", "end"), huge_tree=True, resolve_entities=False
        ), True
    return _std_etree.XMLPullParser(events=("start", "end")), False


def iter_backup(path, chunk_size: int = CHUNK_SIZE) -> Iterator[Dict[str, Any]]:
    """Stream a backup file, yielding the header and then one dict per message."""
    parser, is_lxml = _make_parser()
    depth = 0
    root = None
    header_sent = False

    def handle(events):
        nonlocal depth, root, header_sent
        for event, elem in events:
            if event == "start":
                depth += 1
                if depth == 1:
                    root = elem
                    claimed = None
                    if _strip_ns(elem.tag) == "smses":
                        claimed = _int(elem.get("count"))
                    header_sent = True
                    yield {"type": "header", "claimed_count": claimed}
                continue

            depth -= 1
            if depth != 1:
                continue
            tag = _strip_ns(elem.tag)
            row = None
            if tag == "sms":
                row = _sms_row(elem.attrib)
            elif tag == "mms":
                row = _mms_row(elem)
            # Free the element before handing the row on.
            elem.clear()
            if is_lxml:
                while elem.getprevious() is not None:
                    del elem.getparent()[0]
            elif root is not None:
                root.remove(elem)
            if row is not None:
                yield row

    with open(path, "rb") as fh:
        for block in _iter_fixed_chunks(fh, chunk_size):
            parser.feed(block)
            yield from handle(parser.read_events())
        parser.close()
        yield from handle(parser.read_events())

    if not header_sent:
        yield {"type": "header", "claimed_count": None}
