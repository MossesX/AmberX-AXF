"""server/importer.py against fakes: python3 -m pytest apps/text-threads/server/tests/test_importer.py"""
from __future__ import annotations

import hashlib
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

APP_DIR = Path(__file__).resolve().parents[2]  # apps/text-threads
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server import importer  # noqa: E402

ME = "+15550000001"
JOHNNY = "+15550000002"
SUE = "+15550000003"


# ---------------------------------------------------------------- fakes


class FakeStore:
    def __init__(self):
        self.imports = {}
        self.status_log = []
        self.threads = {}  # key -> {id, numbers, name, is_group}
        self.upserts = 0
        self.messages = {}  # (thread_id, dedupe) -> message
        self.attachments = []
        self.refreshed = []
        self.thread_counts = {}  # (import_id, thread_id) -> counts
        self.fail_on_message = None

    def update_import(self, id, **fields):
        self.imports.setdefault(id, {}).update(fields)
        if "status" in fields:
            self.status_log.append((id, fields["status"]))
        return True

    def upsert_thread(self, key, numbers, name, is_group):
        self.upserts += 1
        thread = self.threads.setdefault(key, {"id": len(self.threads) + 1})
        thread.update(numbers=list(numbers), name=name, is_group=is_group)
        return thread["id"]

    def add_message(self, thread_id, msg, import_id):
        if self.fail_on_message is not None and len(self.messages) >= self.fail_on_message:
            raise RuntimeError("database went away")
        slot = (thread_id, msg["dedupe"])
        if slot in self.messages:
            return None
        self.messages[slot] = dict(msg, id=len(self.messages) + 1, thread_id=thread_id, import_id=import_id)
        return self.messages[slot]["id"]

    def add_attachment(self, message_id, seq, content_type, filename, path, size_bytes):
        self.attachments.append(
            dict(message_id=message_id, seq=seq, content_type=content_type, filename=filename, path=path, size_bytes=size_bytes)
        )
        return len(self.attachments)

    def refresh_thread_stats(self, thread_id):
        self.refreshed.append(thread_id)

    def set_import_thread_counts(self, import_id, thread_id, sms, mms, attachments, new_messages):
        self.thread_counts[(import_id, thread_id)] = dict(sms=sms, mms=mms, attachments=attachments, new_messages=new_messages)


class FakeConv:
    """The conversations contract, reduced to what the importer relies on."""

    def __init__(self, inferred=(ME,)):
        self.inferred = tuple(inferred)
        self.infer_calls = []
        self.own_seen = set()

    def infer_own_numbers(self, sample):
        self.infer_calls.append(len(sample))
        return list(self.inferred)

    def participants(self, msg, own_numbers):
        self.own_seen.add(tuple(own_numbers))
        numbers = [a["number"] if isinstance(a, dict) else a for a in msg["addresses"]]
        return sorted({n for n in numbers if n not in own_numbers})

    def thread_key(self, numbers):
        return ",".join(sorted(numbers))

    def thread_name(self, contact_name, numbers):
        return contact_name or ", ".join(numbers)

    def sender_of(self, msg, own_numbers):
        if msg["direction"] == "out":
            return (own_numbers[0] if own_numbers else None), None, "out"
        first = msg["addresses"][0]
        if isinstance(first, dict):
            first = next(a["number"] for a in msg["addresses"] if a["role"] == "from")
        return first, msg.get("contact_name") or None, "in"

    def dedupe_key(self, msg):
        parts = [len(p.get("data_b64") or "") for p in msg.get("parts") or ()]
        raw = repr((msg["type"], msg["date_ms"], msg["direction"], msg["body"], parts))
        return hashlib.sha256(raw.encode()).hexdigest()


class FakeMedia:
    def __init__(self, data_dir, absolute=False):
        self.data_dir = Path(data_dir)
        self.absolute = absolute
        self.saved = []
        self.fail_types = set()

    def save_part(self, data_b64, content_type, name, dest_dir, stem):
        if content_type in self.fail_types:
            raise ValueError("bad base64")
        filename = f"{stem}.bin"
        full = Path(dest_dir) / filename
        self.saved.append(full)
        return {
            "filename": filename,
            "path": str(full) if self.absolute else full.relative_to(self.data_dir).as_posix(),
            "content_type": content_type,
            "size_bytes": len(data_b64),
        }


def sms(date_ms, body, address=JOHNNY, direction="in", contact="Johnny"):
    return {"type": "sms", "addresses": [address], "direction": direction, "date_ms": date_ms, "body": body, "contact_name": contact}


def mms(date_ms, body, sender, others, parts=(), contact="", direction="in"):
    addresses = [{"number": sender, "role": "from"}] + [{"number": n, "role": "to"} for n in others]
    return {
        "type": "mms",
        "addresses": addresses,
        "direction": direction,
        "date_ms": date_ms,
        "body": body,
        "contact_name": contact,
        "parts": [dict(p) for p in parts],
    }


def part(content_type="image/jpeg", data="QUJD", seq=0, name="IMG.jpg"):
    return {"seq": seq, "content_type": content_type, "name": name, "data_b64": data}


def backup(claimed=5):
    """Two SMS with Johnny, one photo MMS with Johnny, two group messages (one RCS-style, two photos)."""
    return [
        {"type": "header", "claimed_count": claimed},
        sms(1000, "hi"),
        sms(2000, "hello back", direction="out"),
        mms(3000, "look", JOHNNY, [ME], [part()], contact="Johnny"),
        mms(4000, "group pics", SUE, [ME, JOHNNY], [part(data="AAAA"), part(data="BBBBBBBB")], contact="Johnny, Sue"),
        mms(5000, "nice", ME, [JOHNNY, SUE], [part("text/x-vcard", None)], contact="Johnny, Sue", direction="out"),
    ]


@pytest.fixture
def env(tmp_path):
    config = SimpleNamespace(data_dir=tmp_path, media_dir=tmp_path / "media", own_numbers=(ME,))
    return SimpleNamespace(store=FakeStore(), conv=FakeConv(), media=FakeMedia(tmp_path), config=config)


def run(env, rows, import_id=1):
    seen = []

    def parse(path):
        seen.append(path)
        yield from rows

    report = importer.run_import("/private/backup.xml", import_id, env.store, env.config, parse=parse, conv=env.conv, media=env.media)
    assert seen == ["/private/backup.xml"]  # the file is streamed exactly once
    return report


# ---------------------------------------------------------------- tests


def test_import_counts_threads_and_report(env):
    report = run(env, backup())

    assert env.store.status_log == [(1, "importing"), (1, "done")]
    assert env.store.imports[1] == {
        "status": "done",
        "error": None,
        "claimed_count": 5,
        "sms_count": 2,
        "mms_count": 3,
        "attachment_count": 3,
        "new_messages": 5,
    }

    one_to_one = env.store.threads[JOHNNY]
    group = env.store.threads[f"{JOHNNY},{SUE}"]
    assert one_to_one["name"] == "Johnny" and one_to_one["is_group"] is False
    assert group["name"] == "Johnny, Sue" and group["is_group"] is True
    assert group["numbers"] == [JOHNNY, SUE]
    assert env.store.upserts == 2  # once per thread, not once per message

    assert env.store.thread_counts == {
        (1, one_to_one["id"]): dict(sms=2, mms=1, attachments=1, new_messages=3),
        (1, group["id"]): dict(sms=0, mms=2, attachments=2, new_messages=2),
    }
    assert sorted(env.store.refreshed) == sorted([one_to_one["id"], group["id"]])

    assert report["status"] == "done" and report["error"] is None
    assert (report["sms"], report["mms"], report["total"]) == (2, 3, 5)
    assert (report["claimed_count"], report["shortfall"]) == (5, 0)
    assert (report["attachments"], report["new_messages"]) == (3, 5)
    assert [t["name"] for t in report["threads"]] == ["Johnny", "Johnny, Sue"]
    assert report["threads"][0]["thread_id"] == one_to_one["id"]


def test_messages_carry_sender_direction_and_dedupe(env):
    run(env, backup())
    by_body = {m["body"]: m for m in env.store.messages.values()}

    assert by_body["hi"]["kind"] == "sms" and by_body["hi"]["direction"] == "in"
    assert by_body["hi"]["sender_number"] == JOHNNY and by_body["hi"]["sender_name"] == "Johnny"
    assert by_body["hi"]["sent_at"] == 1000 and by_body["hi"]["import_id"] == 1
    assert by_body["hello back"]["direction"] == "out" and by_body["hello back"]["sender_number"] == ME
    assert by_body["group pics"]["kind"] == "mms" and by_body["group pics"]["sender_number"] == SUE
    assert len({m["dedupe"] for m in env.store.messages.values()}) == 5


def test_attachments_are_saved_per_thread_with_distinct_slots(env):
    run(env, backup())
    group_id = env.store.threads[f"{JOHNNY},{SUE}"]["id"]
    pics = next(m for m in env.store.messages.values() if m["body"] == "group pics")

    rows = [a for a in env.store.attachments if a["message_id"] == pics["id"]]
    # Both photos say seq 0 in the backup; each still gets its own slot and file.
    assert [a["seq"] for a in rows] == [0, 1]
    assert [a["size_bytes"] for a in rows] == [4, 8]
    assert [a["path"] for a in rows] == [f"media/{group_id}/{pics['id']}-0.bin", f"media/{group_id}/{pics['id']}-1.bin"]
    assert len(env.store.attachments) == 3  # the part with no data is not an attachment
    assert all(p.parent.parent == env.config.media_dir for p in env.media.saved)


def test_absolute_media_paths_are_stored_relative_to_data_dir(env):
    env.media = FakeMedia(env.config.data_dir, absolute=True)
    run(env, backup())
    assert env.store.attachments
    assert all(a["path"].startswith("media/") for a in env.store.attachments)


def test_second_import_of_the_same_data_adds_nothing(env):
    run(env, backup(), import_id=1)
    messages = dict(env.store.messages)
    attachments = list(env.store.attachments)
    saved = list(env.media.saved)

    report = run(env, backup(), import_id=2)

    assert env.store.messages == messages
    assert env.store.attachments == attachments
    assert env.media.saved == saved  # no file is written for a message already stored
    assert report["status"] == "done" and report["new_messages"] == 0
    # The report still counts what the file held, so it matches claimed_count.
    assert (report["sms"], report["mms"], report["attachments"], report["shortfall"]) == (2, 3, 3, 0)
    assert env.store.imports[2]["new_messages"] == 0
    assert all(c["new_messages"] == 0 for (imp, _), c in env.store.thread_counts.items() if imp == 2)
    assert {c["sms"] + c["mms"] for (imp, _), c in env.store.thread_counts.items() if imp == 2} == {3, 2}


def test_newer_backup_adds_only_the_new_messages(env):
    run(env, backup(), import_id=1)
    newer = backup(claimed=7) + [
        sms(6000, "new one"),
        mms(7000, "new pic", JOHNNY, [ME], [part(data="CCCC")], contact="Johnny"),
    ]

    report = run(env, newer, import_id=2)

    assert report["new_messages"] == 2 and report["total"] == 7 and report["shortfall"] == 0
    assert len(env.store.messages) == 7
    assert len(env.store.attachments) == 4 and len(env.media.saved) == 4
    johnny_id = env.store.threads[JOHNNY]["id"]
    assert env.store.thread_counts[(2, johnny_id)] == dict(sms=3, mms=2, attachments=2, new_messages=2)


def test_shortfall_against_the_claimed_count_is_reported(env):
    report = run(env, backup(claimed=9))
    assert report["claimed_count"] == 9 and report["total"] == 5 and report["shortfall"] == 4
    assert env.store.imports[1]["claimed_count"] == 9
    assert env.store.imports[1]["sms_count"] + env.store.imports[1]["mms_count"] == 5


def test_missing_claimed_count_leaves_no_shortfall(env):
    rows = [{"type": "header", "claimed_count": None}, sms(1000, "hi")]
    report = run(env, rows)
    assert report["claimed_count"] is None and report["shortfall"] is None
    assert env.store.imports[1]["claimed_count"] is None


def test_parser_error_marks_the_import_failed_with_partial_counts(env):
    def parse(path):
        yield {"type": "header", "claimed_count": 5}
        yield sms(1000, "hi")
        yield sms(2000, "second")
        raise SyntaxError("unclosed token: line 3, column 0")

    report = importer.run_import("x.xml", 1, env.store, env.config, parse=parse, conv=env.conv, media=env.media)

    assert env.store.status_log == [(1, "importing"), (1, "failed")]
    assert "unclosed token" in env.store.imports[1]["error"]
    assert env.store.imports[1]["sms_count"] == 2 and env.store.imports[1]["new_messages"] == 2
    assert report["status"] == "failed" and report["shortfall"] == 3
    # What was stored before the failure is still reported per thread.
    johnny_id = env.store.threads[JOHNNY]["id"]
    assert env.store.thread_counts[(1, johnny_id)]["sms"] == 2
    assert env.store.refreshed == [johnny_id]


def test_store_error_marks_the_import_failed_and_a_rerun_finishes_it(env):
    env.store.fail_on_message = 2
    report = run(env, backup())
    assert report["status"] == "failed" and "database went away" in report["error"]
    assert len(env.store.messages) == 2

    env.store.fail_on_message = None
    report = run(env, backup())
    assert report["status"] == "done" and report["new_messages"] == 3
    assert env.store.imports[1]["error"] is None  # the earlier error is cleared
    assert len(env.store.messages) == 5 and len(env.store.attachments) == 3


def test_one_bad_attachment_does_not_lose_the_message(env):
    env.media.fail_types = {"video/mp4"}
    rows = [
        {"type": "header", "claimed_count": 1},
        mms(1000, "clip", JOHNNY, [ME], [part("video/mp4", "XXXX"), part()], contact="Johnny"),
    ]

    report = run(env, rows)

    assert report["status"] == "done" and report["new_messages"] == 1
    assert report["attachments"] == 2 and report["failed_attachments"] == 1
    assert [a["seq"] for a in env.store.attachments] == [1]
    assert "1 attachment could not be saved" in env.store.imports[1]["error"]
    assert "bad base64" in env.store.imports[1]["error"]


def test_own_numbers_are_inferred_once_when_not_configured(env):
    env.config.own_numbers = ()
    report = run(env, backup())

    assert env.conv.infer_calls == [5]  # the whole (small) file was the sample
    assert env.conv.own_seen == {(ME,)}  # no message was routed before the numbers were known
    assert report["total"] == 5 and set(env.store.threads) == {JOHNNY, f"{JOHNNY},{SUE}"}


def test_inference_sample_is_bounded_by_messages_and_bytes(env, monkeypatch):
    env.config.own_numbers = ()
    monkeypatch.setattr(importer, "SAMPLE_MESSAGES", 3)
    report = run(env, backup())
    assert env.conv.infer_calls == [3] and report["total"] == 5

    env.store, env.conv = FakeStore(), FakeConv()
    monkeypatch.setattr(importer, "SAMPLE_MESSAGES", 500)
    monkeypatch.setattr(importer, "SAMPLE_BYTES", 10)
    report = run(env, backup())
    assert env.conv.infer_calls == [4]  # stopped once the held parts passed the byte limit
    assert report["total"] == 5 and report["new_messages"] == 5


def test_configured_own_numbers_skip_inference(env):
    run(env, backup())
    assert env.conv.infer_calls == []


def test_thread_name_is_filled_in_by_a_later_message(env):
    rows = [
        {"type": "header", "claimed_count": 3},
        sms(1000, "who dis", contact=""),
        sms(2000, "it's me", contact="Johnny"),
        sms(3000, "ok", contact="Johnny"),
    ]
    report = run(env, rows)
    assert env.store.threads[JOHNNY]["name"] == "Johnny"
    assert env.store.upserts == 2
    assert report["threads"][0]["name"] == "Johnny"


def test_message_with_no_address_goes_to_the_unknown_thread(env):
    rows = [{"type": "header", "claimed_count": 1}, dict(sms(1000, "draft"), addresses=[], direction="out", contact_name="")]
    report = run(env, rows)
    assert report["total"] == 1 and report["shortfall"] == 0
    assert env.store.threads[importer.UNKNOWN_KEY]["name"] == importer.UNKNOWN_NAME


def test_progress_is_written_while_the_job_runs(env, monkeypatch):
    monkeypatch.setattr(importer, "PROGRESS_SECONDS", 0)
    snapshots = []
    update = env.store.update_import

    def spy(id, **fields):
        if "status" not in fields and "sms_count" in fields:
            snapshots.append(fields["sms_count"] + fields["mms_count"])
        return update(id, **fields)

    env.store.update_import = spy
    run(env, backup())
    assert snapshots == [1, 2, 3, 4, 5]


def test_missing_sibling_modules_fail_the_import_cleanly(env, monkeypatch):
    for name in ("server.parser", "server.conversations", "server.media"):
        monkeypatch.setitem(sys.modules, name, None)  # makes the lazy import raise ImportError
    report = importer.run_import("x.xml", 1, env.store, env.config)
    assert report["status"] == "failed" and env.store.imports[1]["status"] == "failed"
    assert "ImportError" in env.store.imports[1]["error"] or "ModuleNotFoundError" in env.store.imports[1]["error"]


def test_background_import_runs_one_at_a_time(env):
    gate = threading.Event()
    first_started = threading.Event()
    running = []
    peak = []

    def parse(path):
        running.append(path)
        peak.append(len(running))
        if path == "a.xml":
            first_started.set()
            assert gate.wait(5)
        yield from backup()
        running.remove(path)

    reports = []
    kwargs = dict(parse=parse, conv=env.conv, media=env.media, on_done=reports.append)
    first = importer.start_import_background("a.xml", 1, env.store, env.config, **kwargs)
    assert first_started.wait(5)
    second = importer.start_import_background("b.xml", 2, env.store, env.config, **kwargs)

    assert importer.import_running()
    second.join(0.2)
    assert second.is_alive() and (2, "importing") not in env.store.status_log  # waiting its turn

    gate.set()
    first.join(5)
    second.join(5)
    assert not first.is_alive() and not second.is_alive()
    assert not importer.import_running()
    assert peak == [1, 1]
    assert env.store.status_log == [(1, "importing"), (1, "done"), (2, "importing"), (2, "done")]
    assert [r["import_id"] for r in reports] == [1, 2]
    assert reports[0]["new_messages"] == 5 and reports[1]["new_messages"] == 0
