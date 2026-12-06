"""Tests for the streaming SMS Backup & Restore parser."""

import base64
import os
import sys
import tracemalloc

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import parser as backup_parser  # noqa: E402

FIXTURE = os.path.join(HERE, "fixtures", "sample-backup.xml")
GRIN = "\U0001F600"


def _rows(path=FIXTURE, **kwargs):
    return list(backup_parser.iter_backup(path, **kwargs))


def test_header_comes_first_with_claimed_count():
    rows = _rows()
    assert rows[0] == {"type": "header", "claimed_count": 7}
    assert all(r["type"] in ("sms", "mms") for r in rows[1:])
    assert len(rows) == 1 + 7


def test_sms_in_and_out():
    sms = [r for r in _rows() if r["type"] == "sms"]
    first, second = sms[0], sms[1]
    assert first == {
        "type": "sms",
        "addresses": ["+15551230001"],
        "direction": "in",
        "date_ms": 1764590400000,
        "body": "Hey, are we still on for tonight? " + GRIN,
        "contact_name": "Alice Example",
    }
    assert second["direction"] == "out"
    assert second["body"] == "Yes! See you at 7 " + GRIN + " & bring snacks"


def test_surrogate_pair_becomes_one_emoji():
    sms = [r for r in _rows() if r["type"] == "sms"]
    body = sms[1]["body"]
    assert GRIN in body
    assert not any(0xD800 <= ord(c) <= 0xDFFF for c in body)


def test_unknown_and_null_are_empty():
    sms = [r for r in _rows() if r["type"] == "sms"]
    assert sms[2]["contact_name"] == ""
    assert sms[3]["contact_name"] == ""
    assert sms[3]["addresses"] == []
    assert sms[3]["body"] == ""


def test_invalid_refs_are_repaired_not_fatal():
    sms = [r for r in _rows() if r["type"] == "sms"]
    last = sms[-1]
    assert last["direction"] == "out"  # type 5 = failed outgoing
    assert last["body"] == "Bad ref here � done"


def test_group_mms_with_image_and_smil_skipped():
    mms = [r for r in _rows() if r["type"] == "mms"]
    group = mms[0]
    assert group["direction"] == "in"
    assert group["date_ms"] == 1764594000000
    assert group["contact_name"] == "Alice Example, Bob Example"
    assert group["addresses"] == [
        {"number": "+15551230002", "role": "from"},
        {"number": "+15551239999", "role": "to"},
        {"number": "+15551230001", "role": "to"},
        {"number": "+15551230003", "role": "cc"},
    ]
    assert group["body"] == "Group photo \U0001F4F7"
    assert len(group["parts"]) == 1
    part = group["parts"][0]
    assert part["seq"] == 0
    assert part["content_type"] == "image/png"
    assert part["name"] == "dot.png"
    assert base64.b64decode(part["data_b64"]).startswith(b"\x89PNG\r\n\x1a\n")
    assert all(p["content_type"] != "application/smil" for p in group["parts"])


def test_rcs_mms_is_kept():
    mms = [r for r in _rows() if r["type"] == "mms"]
    rcs = mms[1]
    assert rcs["direction"] == "out"
    assert rcs["body"] == "RCS hello " + GRIN + GRIN + "\nsecond line"
    assert rcs["parts"] == []
    # The self placeholder is dropped; only the real recipient remains.
    assert rcs["addresses"] == [{"number": "+15551230001", "role": "to"}]


@pytest.mark.parametrize("chunk_size", [1, 2, 3, 5, 7, 11, 13, 64, 257])
def test_tiny_chunks_give_identical_rows(chunk_size):
    assert _rows(chunk_size=chunk_size) == _rows()


def test_fix_char_refs_pairs_and_strays():
    fix = backup_parser.fix_char_refs
    assert fix(b"a&#55357;&#56832;b") == b"a&#128512;b"
    assert fix(b"&#xD83D;&#xDE00;") == b"&#128512;"
    assert fix(b"&#55357;&#55357;&#56832;") == b"&#65533;&#128512;"
    assert fix(b"&#56832;") == b"&#65533;"
    assert fix(b"x&#0;y&#8;z") == b"xyz"
    assert fix(b"&#65;&amp;#55357;") == b"&#65;&amp;#55357;"
    assert fix(b"no refs") == b"no refs"


def test_missing_root_count(tmp_path):
    path = tmp_path / "nocount.xml"
    path.write_bytes(b"<smses><sms address='1' type='1' date='1700000000000' body='x'/></smses>")
    rows = _rows(str(path))
    assert rows[0] == {"type": "header", "claimed_count": None}
    assert rows[1]["body"] == "x"


def test_memory_stays_flat_on_large_file(tmp_path):
    """A file with many messages must not be held in memory as a tree."""
    path = tmp_path / "big.xml"
    count = 20000
    row = (
        '<sms address="+15550000001" date="1764590400000" type="1" '
        'body="%s" contact_name="Bulk" />\n' % ("lorem ipsum " * 40)
    )
    with open(path, "w", encoding="utf-8") as fh:
        fh.write('<?xml version="1.0" encoding="UTF-8"?>\n<smses count="%d">\n' % count)
        for _ in range(count):
            fh.write(row)
        fh.write("</smses>\n")
    size = os.path.getsize(path)

    tracemalloc.start()
    seen = 0
    for r in backup_parser.iter_backup(str(path), chunk_size=64 * 1024):
        if r["type"] == "sms":
            seen += 1
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()

    assert seen == count
    assert peak < size / 4, (peak, size)
