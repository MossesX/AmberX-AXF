#!/usr/bin/env python3
"""Synthetic SMS Backup & Restore file, of any size, for tests and load runs.

    python3 make_backup.py out.xml --sms 5000 --mms 800 --threads 12 --attachment-kb 512
    python3 make_backup.py big.xml --sms 20000 --mms 3000 --threads 25 --attachment-kb 220   # ~445 MB, ~5 s
    python3 make_backup.py short.xml --sms 100 --mms 20 --lie 7                    # count="127", holds 120

What it writes looks like the real app's export:

* the XML declaration, the "File Created By" comment and the sms.xsl stylesheet line;
* ``<smses count="...">``: the number of rows in the file, or more with ``--lie``;
* ``<sms>`` rows in one-to-one threads, incoming and outgoing, addresses written
  in mixed formats (+1 E.164, 10 digits, "(555) 200-0001");
* ``<mms>`` rows in one-to-one and group threads (every third thread is a group
  of three): a smil part, a text part and, on every other row, an attachment of
  ``--attachment-kb`` KB rotating through jpeg, png, mp4 and mp3;
* RCS-style rows (every fourth mms): ``ct_t="application/vnd.gsma.rcs-ft-http+xml"``,
  ``tr_id="proto:..."``, text only, the owner written as ``insert-address-token``;
* text with emoji and accents written as numeric entities the way the app does it:
  characters above U+FFFF as UTF-16 surrogate pairs (``&#55357;&#56832;``), others
  as one reference, plus ``&amp;``, ``&lt;``, quotes and ``&#10;`` newlines.

Everything is a pure function of the row index, so a backup made with larger
``--sms`` / ``--mms`` holds the smaller one's rows unchanged, plus newer ones.
That is what "a newer backup of the same phone" looks like, and what the
re-import test needs.

Used as a module, ``write_backup(path, ...)`` returns a ``Summary`` with what the
file holds: per-thread counts, the expected message order and the attachment
bytes, so a test can check an import against it. Standard library only; the file
is streamed out, never built in memory, so multi-GB files are fine.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import random
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import IO, Dict, List, Optional, Tuple

OWN_NUMBER = "+15550000001"
BASE_MS = 1_735_707_600_000  # 2025-01-01 05:00 UTC (midnight Eastern)
STEP_MS = 61_000  # rows are 61 s apart; sms take the even slots, mms the odd ones
RCS_EVERY = 4  # mms j with j % 4 == 3 is RCS style
GROUP_EVERY = 3  # thread t with t % 3 == 2 is a group (when there are 3+ threads)
B64_BLOCK = 3 * 64 * 1024  # bytes encoded per write; a multiple of 3 keeps base64 contiguous

MEDIA = (
    ("image/jpeg", "jpg", b"\xff\xd8\xff\xe0\x00\x10JFIF\x00"),
    ("image/png", "png", b"\x89PNG\r\n\x1a\n"),
    ("video/mp4", "mp4", b"\x00\x00\x00\x18ftypmp42"),
    ("audio/mpeg", "mp3", b"ID3\x04\x00\x00\x00\x00\x00\x00"),
)

FIRST_NAMES = ("Alice", "Bob", "Carmen", "Dev", "Erin", "Farid", "Grace", "Hiro", "Ines", "Jamal", "Kofi", "Lena")
EMOJI = ("\U0001F600", "\U0001F44D", "❤️", "\U0001F389", "\U0001F602", "\U0001F4F7", "☕")
PHRASES = (
    "Are we still on for tonight? {e}",
    "Running 10 min late & stuck in traffic {e}",
    "Café at 7? <the usual> {e}",
    "Ok \"sounds good\" {e}",
    "Line one\nline two {e}",
    "Happy birthday!!! {e}{e}",
    "Can you send the pics from Saturday? {e}",
    "On my way {e}",
)


# -- threads ------------------------------------------------------------------


@dataclass(frozen=True)
class ThreadSpec:
    index: int
    numbers: Tuple[str, ...]  # the other people, E.164
    names: Tuple[str, ...]  # contact names, "" when the phone has no contact
    is_group: bool

    @property
    def contact_name(self) -> str:
        if not any(self.names):
            return "(Unknown)"
        return ", ".join(n or num for n, num in zip(self.names, self.numbers))


def thread_spec(t: int, threads: int) -> ThreadSpec:
    if threads >= GROUP_EVERY and t % GROUP_EVERY == GROUP_EVERY - 1:
        numbers = tuple(f"+1555300{t * 3 + k:04d}" for k in range(3))
        names = tuple(f"{FIRST_NAMES[(t + k) % len(FIRST_NAMES)]} G{t}" for k in range(3))
        return ThreadSpec(t, numbers, names, True)
    name = "" if t % 4 == 3 else f"{FIRST_NAMES[t % len(FIRST_NAMES)]} Example{t}"
    return ThreadSpec(t, (f"+1555200{t:04d}",), (name,), False)


def one_to_one(threads: int) -> List[int]:
    return [t for t in range(threads) if not thread_spec(t, threads).is_group]


# -- rows ---------------------------------------------------------------------


def sms_date(i: int) -> int:
    return BASE_MS + (2 * i) * STEP_MS


def mms_date(j: int) -> int:
    return BASE_MS + (2 * j + 1) * STEP_MS


def sms_thread(i: int, threads: int) -> int:
    singles = one_to_one(threads)
    return singles[i % len(singles)]


def mms_thread(j: int, threads: int) -> int:
    return j % threads


def sms_outgoing(i: int) -> bool:
    return i % 3 == 1


def mms_outgoing(j: int) -> bool:
    return j % 3 == 0


def is_rcs(j: int) -> bool:
    return j % RCS_EVERY == RCS_EVERY - 1


def sms_body(i: int) -> str:
    """The decoded text of sms ``i``: what the viewer must show."""
    phrase = PHRASES[i % len(PHRASES)].format(e=EMOJI[i % len(EMOJI)])
    return f"SMS {i}: {phrase}"


def mms_text(j: int) -> str:
    """The decoded text of mms ``j``."""
    e = EMOJI[(j + 3) % len(EMOJI)]
    kind = "RCS" if is_rcs(j) else "MMS"
    return f"{kind} {j}: look at this {e} & that"


def has_attachment(j: int, attachment_kb: int) -> bool:
    return attachment_kb > 0 and not is_rcs(j) and j % 2 == 0


def attachment_meta(j: int) -> Tuple[str, str]:
    """(content type, file name) of mms ``j``'s attachment."""
    ctype, ext, _ = MEDIA[(j // 2) % len(MEDIA)]
    return ctype, f"IMG_{j:06d}.{ext}"


def attachment_bytes(j: int, attachment_kb: int) -> bytes:
    """The exact bytes of mms ``j``'s attachment (deterministic, starts with the type's magic)."""
    return b"".join(_attachment_blocks(j, attachment_kb))


def _attachment_blocks(j: int, attachment_kb: int):
    total = attachment_kb * 1024
    _, _, magic = MEDIA[(j // 2) % len(MEDIA)]
    rng = random.Random(f"tt-attachment-{j}")
    head = magic[:total]
    produced = len(head)
    first = head + rng.randbytes(min(B64_BLOCK, total) - produced) if total > produced else head
    yield first
    produced = len(first)
    while produced < total:
        n = min(B64_BLOCK, total - produced)
        yield rng.randbytes(n)
        produced += n


# -- XML ------------------------------------------------------------------------


def entity(text: str) -> str:
    """Attribute text the way SMS Backup & Restore writes it: markup escaped, non-ASCII as
    numeric references, characters above U+FFFF as a UTF-16 surrogate pair."""
    out = []
    for ch in text:
        cp = ord(ch)
        if ch == "&":
            out.append("&amp;")
        elif ch == "<":
            out.append("&lt;")
        elif ch == ">":
            out.append("&gt;")
        elif ch == '"':
            out.append("&quot;")
        elif ch == "'":
            out.append("&apos;")
        elif ch == "\n":
            out.append("&#10;")
        elif cp > 0xFFFF:
            v = cp - 0x10000
            out.append(f"&#{0xD800 + (v >> 10)};&#{0xDC00 + (v & 0x3FF)};")
        elif cp > 0x7E:
            out.append(f"&#{cp};")
        else:
            out.append(ch)
    return "".join(out)


def readable(ms: int) -> str:
    import datetime as _dt

    d = _dt.datetime.fromtimestamp(ms / 1000, tz=_dt.timezone.utc)
    return d.strftime("%b %-d, %Y %-I:%M:%S %p")


def sms_address(number: str, i: int) -> str:
    """The same number in the formats real backups mix."""
    digits = number[2:]
    style = i % 3
    if style == 0:
        return number
    if style == 1:
        return digits
    return f"({digits[:3]}) {digits[3:6]}-{digits[6:]}"


def write_sms(out: IO[str], i: int, threads: int) -> None:
    spec = thread_spec(sms_thread(i, threads), threads)
    date = sms_date(i)
    out.write(
        f'  <sms protocol="0" address="{entity(sms_address(spec.numbers[0], i))}" date="{date}" '
        f'type="{2 if sms_outgoing(i) else 1}" subject="null" body="{entity(sms_body(i))}" toa="null" '
        f'sc_toa="null" service_center="null" read="1" status="-1" locked="0" date_sent="{date - 1000}" '
        f'sub_id="1" readable_date="{readable(date)}" contact_name="{entity(spec.contact_name)}" />\n'
    )


def write_mms(out: IO[str], j: int, threads: int, attachment_kb: int) -> None:
    spec = thread_spec(mms_thread(j, threads), threads)
    date = mms_date(j)
    outgoing = mms_outgoing(j)
    rcs = is_rcs(j)
    sender = spec.numbers[j % len(spec.numbers)]
    if outgoing:
        own = "insert-address-token" if rcs else OWN_NUMBER
        addrs = [(own, 137)] + [(n, 151) for n in spec.numbers]
    else:
        to = [OWN_NUMBER] + [n for n in spec.numbers if n != sender]
        addrs = [(sender, 137)] + [(n, 151) for n in to]
    address = "~".join(spec.numbers + ((OWN_NUMBER,) if spec.is_group else ()))
    ct_t = "application/vnd.gsma.rcs-ft-http+xml" if rcs else "application/vnd.wap.multipart.related"
    tr_id = f"proto:rcs-{j:08d}" if rcs else f"tr-{j:08d}"
    out.write(
        f'  <mms date="{date}" rr="null" sub="null" ct_t="{ct_t}" read_status="null" seen="1" '
        f'msg_box="{2 if outgoing else 1}" address="{entity(address)}" sub_cs="null" resp_st="null" '
        f'retr_st="null" d_tm="null" text_only="{1 if rcs else 0}" exp="604800" locked="0" '
        f'm_id="m-{j:08d}" st="null" retr_txt_cs="null" retr_txt="null" '
        f'creator="com.google.android.apps.messaging" date_sent="{date // 1000 - 1}" read="1" '
        f'm_size="{attachment_kb * 1024 if has_attachment(j, attachment_kb) else 0}" rpt_a="null" '
        f'ct_cls="null" pri="129" sub_id="{-1 if rcs else 1}" tr_id="{tr_id}" resp_txt="null" ct_l="null" '
        f'm_cls="personal" d_rpt="129" v="18" _id="{100000 + j}" m_type="{128 if outgoing else 132}" '
        f'readable_date="{readable(date)}" contact_name="{entity(spec.contact_name)}">\n'
    )
    out.write("    <parts>\n")
    seq = 0
    if not rcs:
        smil = '<smil><head></head><body><par dur="5000ms"><text src="text_0.txt"/></par></body></smil>'
        out.write(
            f'      <part seq="-1" ct="application/smil" name="null" chset="null" cd="null" fn="null" '
            f'cid="&lt;smil&gt;" cl="smil.xml" ctt_s="null" ctt_t="null" text="{entity(smil)}" />\n'
        )
    if has_attachment(j, attachment_kb):
        ctype, name = attachment_meta(j)
        out.write(
            f'      <part seq="{seq}" ct="{ctype}" name="{name}" chset="null" cd="null" fn="null" '
            f'cid="&lt;{name}&gt;" cl="{name}" ctt_s="null" ctt_t="null" text="null" data="'
        )
        for block in _attachment_blocks(j, attachment_kb):
            out.write(base64.b64encode(block).decode("ascii"))
        out.write('" />\n')
        seq += 1
    out.write(
        f'      <part seq="{seq}" ct="text/plain" name="null" chset="106" cd="null" fn="null" '
        f'cid="&lt;text_0&gt;" cl="text_0.txt" ctt_s="null" ctt_t="null" text="{entity(mms_text(j))}" />\n'
    )
    out.write("    </parts>\n    <addrs>\n")
    for number, kind in addrs:
        out.write(f'      <addr address="{entity(number)}" type="{kind}" charset="106" />\n')
    out.write("    </addrs>\n  </mms>\n")


# -- summary --------------------------------------------------------------------


@dataclass
class ThreadSummary:
    spec: ThreadSpec
    sms: int = 0
    mms: int = 0
    attachments: int = 0
    dates: List[int] = field(default_factory=list)  # every message's date, oldest first
    attachment_rows: List[int] = field(default_factory=list)  # mms indexes that carry an attachment


@dataclass
class Summary:
    path: Path
    sms: int
    mms: int
    rcs: int
    attachments: int
    claimed: int
    attachment_kb: int
    threads: Dict[Tuple[str, ...], ThreadSummary]

    @property
    def messages(self) -> int:
        return self.sms + self.mms


def plan(sms: int, mms: int, threads: int, attachment_kb: int) -> Dict[Tuple[str, ...], ThreadSummary]:
    out: Dict[Tuple[str, ...], ThreadSummary] = {}
    for t in range(threads):
        spec = thread_spec(t, threads)
        out[tuple(sorted(spec.numbers))] = ThreadSummary(spec)
    by_index = {s.spec.index: s for s in out.values()}
    for k in range(2 * max(sms, mms)):
        i, odd = divmod(k, 2)
        if not odd and i < sms:
            s = by_index[sms_thread(i, threads)]
            s.sms += 1
            s.dates.append(sms_date(i))
        elif odd and i < mms:
            s = by_index[mms_thread(i, threads)]
            s.mms += 1
            s.dates.append(mms_date(i))
            if has_attachment(i, attachment_kb):
                s.attachments += 1
                s.attachment_rows.append(i)
    return out


def write_backup(
    path,
    sms: int = 100,
    mms: int = 20,
    threads: int = 4,
    attachment_kb: int = 4,
    lie: int = 0,
) -> Summary:
    """Write the backup to ``path`` and return what it holds."""
    if threads < 1:
        raise ValueError("threads must be at least 1")
    if min(sms, mms, attachment_kb, lie) < 0:
        raise ValueError("counts must not be negative")
    path = Path(path)
    claimed = sms + mms + lie
    with open(path, "w", encoding="ascii", newline="\n", buffering=1 << 20) as out:
        out.write("<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>\n")
        out.write("<!--File Created By SMS Backup & Restore v10.20.002 on 06/12/2026 10:00:00-->\n")
        out.write('<?xml-stylesheet type="text/xsl" href="sms.xsl"?>\n')
        backup_set = hashlib.sha256(f"{sms}-{mms}-{threads}".encode()).hexdigest()[:32]
        out.write(
            f'<smses count="{claimed}" backup_set="{backup_set}" '
            f'backup_date="{BASE_MS + 2 * max(sms, mms, 1) * STEP_MS}" type="full">\n'
        )
        for k in range(2 * max(sms, mms)):
            i, odd = divmod(k, 2)
            if not odd and i < sms:
                write_sms(out, i, threads)
            elif odd and i < mms:
                write_mms(out, i, threads, attachment_kb)
        out.write("</smses>\n")
    threads_plan = plan(sms, mms, threads, attachment_kb)
    return Summary(
        path=path,
        sms=sms,
        mms=mms,
        rcs=sum(1 for j in range(mms) if is_rcs(j)),
        attachments=sum(s.attachments for s in threads_plan.values()),
        claimed=claimed,
        attachment_kb=attachment_kb,
        threads=threads_plan,
    )


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Write a synthetic SMS Backup & Restore XML file.")
    p.add_argument("out", help="file to write")
    p.add_argument("--sms", type=int, default=100, help="number of <sms> rows (default 100)")
    p.add_argument("--mms", type=int, default=20, help="number of <mms> rows, a quarter of them RCS style (default 20)")
    p.add_argument("--threads", type=int, default=4, help="number of conversations, every third a group (default 4)")
    p.add_argument("--attachment-kb", type=int, default=4, help="size of each attachment in KB, 0 for none (default 4)")
    p.add_argument(
        "--lie", type=int, nargs="?", const=1, default=0, metavar="N",
        help="claim N more messages in count=\"\" than the file holds (default 1 when given without N)",
    )
    a = p.parse_args(argv)
    s = write_backup(a.out, a.sms, a.mms, a.threads, a.attachment_kb, a.lie)
    size = s.path.stat().st_size
    print(
        f"{s.path}: {size / 1024 / 1024:.1f} MB, {s.sms} sms, {s.mms} mms ({s.rcs} RCS style), "
        f"{s.attachments} attachments, {len(s.threads)} threads, count=\"{s.claimed}\""
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
