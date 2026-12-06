"""server/conversations.py: python3 -m pytest apps/text-threads/server/tests/test_conversations.py"""
from __future__ import annotations

import importlib.util
from pathlib import Path

# Load by path: the module is pure and must not depend on the package's other files.
_PATH = Path(__file__).resolve().parents[1] / "conversations.py"
_spec = importlib.util.spec_from_file_location("tt_conversations", _PATH)
conv = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(conv)  # type: ignore[union-attr]

ME = "+15550001111"
ALICE = "+15552223333"
BOB = "+15554445555"
CAROL = "+15556667777"


def sms(address, direction="in", body="hi", date_ms=1700000000000, contact_name="Alice"):
    return {"kind": "sms", "date_ms": date_ms, "body": body, "direction": direction,
            "addresses": [address], "contact_name": contact_name}


def mms(addrs, direction="in", body="", date_ms=1700000000000, parts=None,
        contact_name=None, address=None, kind="mms"):
    return {"kind": kind, "date_ms": date_ms, "body": body, "direction": direction,
            "addresses": [{"number": n, "role": r} for n, r in addrs],
            "parts": parts or [], "contact_name": contact_name, "address": address}


# normalize_number

def test_normalize_us_formats():
    for raw in ("(555) 222-3333", "555-222-3333", "5552223333", "1 555 222 3333",
                "+1 (555) 222-3333", "+15552223333", " 555.222.3333 "):
        assert conv.normalize_number(raw) == ALICE, raw


def test_normalize_keeps_short_codes_emails_and_names():
    assert conv.normalize_number("22000") == "22000"
    assert conv.normalize_number("611") == "611"
    assert conv.normalize_number("Someone@Example.com") == "someone@example.com"
    assert conv.normalize_number("VERIZON") == "VERIZON"
    assert conv.normalize_number("insert-address-token") == ""
    assert conv.normalize_number(None) == ""


def test_normalize_international():
    assert conv.normalize_number("+44 20 7946 0958") == "+442079460958"
    assert conv.normalize_number("0044 20 7946 0958") == "+442079460958"


# one-to-one

def test_one_to_one_sms_both_directions_share_a_thread():
    a = sms("(555) 222-3333", "in")
    b = sms("+15552223333", "out")
    assert conv.participants(a, [ME]) == [ALICE]
    assert conv.participants(b, [ME]) == [ALICE]
    assert conv.thread_key(conv.participants(a, [ME])) == conv.thread_key(conv.participants(b, [ME])) == ALICE


def test_one_to_one_mms_joins_the_sms_thread():
    pic_in = mms([(ALICE, "from"), (ME, "to")], "in")
    pic_out = mms([("insert-address-token", "from"), ("555-222-3333", "to")], "out")
    assert conv.participants(pic_in, [ME]) == [ALICE]
    assert conv.participants(pic_out, [ME]) == [ALICE]
    # Without own numbers configured, the roles still identify the owner.
    assert conv.participants(pic_in, None) == [ALICE]
    assert conv.participants(mms([(ME, "from"), (ALICE, "to")], "out"), None) == [ALICE]


def test_sender_of_one_to_one():
    assert conv.sender_of(sms("5552223333", "in"), [ME]) == (ALICE, "Alice", "in")
    assert conv.sender_of(sms("5552223333", "out"), [ME]) == (ME, None, "out")
    assert conv.sender_of(sms("5552223333", "in", contact_name="(Unknown)"), [ME]) == (ALICE, None, "in")


def test_thread_name_falls_back_to_numbers():
    assert conv.thread_name("Alice", [ALICE]) == "Alice"
    assert conv.thread_name("(Unknown)", ["555-222-3333"]) == ALICE
    assert conv.thread_name(None, [BOB, ALICE]) == f"{ALICE}, {BOB}"


# groups

def group_in(sender=BOB):
    others = [n for n in (ALICE, BOB, CAROL) if n != sender]
    return mms([(sender, "from")] + [(n, "to") for n in others + [ME]], "in",
               contact_name="Alice, Bob, Carol", address=f"{ALICE}~{BOB}~{CAROL}")


def test_group_mms_thread_key_and_sender():
    msg = group_in(BOB)
    people = conv.participants(msg, [ME])
    assert people == [ALICE, BOB, CAROL]
    assert conv.thread_key(people) == f"{ALICE},{BOB},{CAROL}"
    assert conv.sender_of(msg, [ME]) == (BOB, "Bob", "in")
    assert conv.thread_name("Alice, Bob, Carol", people) == "Alice, Bob, Carol"


def test_group_out_lands_in_same_thread():
    out = mms([(ME, "from"), (ALICE, "to"), (BOB, "to"), (CAROL, "to")], "out")
    assert conv.thread_key(conv.participants(out, [ME])) == conv.thread_key(conv.participants(group_in(), [ME]))
    assert conv.sender_of(out, [ME]) == (ME, None, "out")


def test_group_name_with_unknown_member():
    assert conv.thread_name("Alice, (Unknown), Carol", [ALICE, BOB, CAROL]) == "Alice, Carol +1"


def test_rcs_group_with_mixed_formats_and_repeated_addresses():
    # RCS rows arrive as mms; numbers may be formatted differently and repeated.
    rcs = mms([("(555) 444-5555", "from"), ("+1 555 222 3333", "to"), ("15556667777", "to"),
               ("555-000-1111", "to"), ("5552223333", "to")], "in", kind="rcs",
              body="lunch?", contact_name="Alice, Bob, Carol", address="5552223333~5554445555~5556667777")
    people = conv.participants(rcs, [ME])
    assert people == [ALICE, BOB, CAROL]
    assert conv.thread_key(people) == conv.thread_key(conv.participants(group_in(), [ME]))
    assert conv.sender_of(rcs, ["555-000-1111"]) == (BOB, "Bob", "in")


def test_thread_key_sorts_and_dedupes():
    assert conv.thread_key(["5556667777", ALICE, "+1 555 222 3333"]) == f"{ALICE},{CAROL}"
    assert conv.thread_key([]) == ""


# infer_own_numbers

def test_infer_own_from_outgoing_mms():
    sample = [sms(ALICE), mms([("555-000-1111", "from"), (ALICE, "to")], "out"),
              mms([("insert-address-token", "from"), (BOB, "to")], "out")]
    assert conv.infer_own_numbers(sample) == {ME}


def test_infer_own_from_groups():
    g1 = mms([(ALICE, "from"), (BOB, "to"), (ME, "to")], "in")
    g2 = mms([(CAROL, "from"), (BOB, "to"), (ME, "to"), (ALICE, "to")], "in")
    g3 = mms([(CAROL, "from"), ("+15558889999", "to"), (ME, "to")], "in")
    assert conv.infer_own_numbers([g1, g2, g3]) == {ME}


def test_infer_own_empty_when_unknown():
    assert conv.infer_own_numbers([sms(ALICE), sms(BOB)]) == set()


# dedupe across backups

def test_same_message_in_two_backups_has_same_key():
    parts = [{"content_type": "application/smil", "size": 400},
             {"content_type": "image/jpeg", "size": 120000},
             {"content_type": "text/plain", "size": 5}]
    old = mms([("(555) 444-5555", "from"), (ME, "to"), (ALICE, "to")], "in",
              body="look", date_ms=1700000000123, parts=parts)
    new = mms([("+15554445555", "from"), ("555-000-1111", "to"), ("555-222-3333", "to")], "in",
              body="look", date_ms=1700000000123, parts=list(reversed(parts)))
    assert conv.dedupe_key(old) == conv.dedupe_key(new)
    # Outgoing mms "from" varies between backups (placeholder vs real number).
    a = mms([("insert-address-token", "from"), (ALICE, "to")], "out", body="x", date_ms=5)
    b = mms([(ME, "from"), (ALICE, "to")], "out", body="x", date_ms=5)
    assert conv.dedupe_key(a) == conv.dedupe_key(b)
    assert conv.dedupe_key(sms("555-222-3333", body="yo")) == conv.dedupe_key(sms("+15552223333", body="yo"))


def test_different_messages_have_different_keys():
    base = sms(ALICE, body="yo", date_ms=10)
    assert conv.dedupe_key(base) != conv.dedupe_key(sms(ALICE, body="yo", date_ms=11))
    assert conv.dedupe_key(base) != conv.dedupe_key(sms(ALICE, body="yo!", date_ms=10))
    assert conv.dedupe_key(base) != conv.dedupe_key(sms(BOB, body="yo", date_ms=10))
    assert conv.dedupe_key(base) != conv.dedupe_key(sms(ALICE, "out", body="yo", date_ms=10))
    p1 = mms([(ALICE, "from")], parts=[{"content_type": "image/jpeg", "size": 1}])
    p2 = mms([(ALICE, "from")], parts=[{"content_type": "image/jpeg", "size": 2}])
    p3 = mms([(ALICE, "from")], parts=[{"content_type": "image/jpeg", "size": 1}] * 2)
    assert len({conv.dedupe_key(p1), conv.dedupe_key(p2), conv.dedupe_key(p3)}) == 3
    assert len(conv.dedupe_key(base)) == 64
