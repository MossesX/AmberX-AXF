"""The import job: one uploaded backup file into threads, messages and files.

``run_import`` streams the backup once. Every message is counted, routed to
its conversation, and inserted unless the store already has it; attachments
are written to disk only for messages that were new, so importing a newer
backup of the same conversations adds only what is new.

The import report is what the admin page shows: SMS, MMS/RCS, attachment and
new-message counts for each thread (``store.set_import_thread_counts``) and
overall (``store.update_import``), next to ``claimed_count``, the number the
backup file itself says it holds. The counts are of what the file contained,
whether or not it was new, so ``sms_count + mms_count`` falling short of
``claimed_count`` means messages are missing.

Siblings (parser, conversations, media) are imported inside ``run_import`` so
this module loads on its own and tests can pass fakes.
"""

from __future__ import annotations

import logging
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional

log = logging.getLogger(__name__)

# With no own numbers configured they are inferred from the start of the
# file. Rows are held back until either limit is reached; the byte limit
# keeps a run of large videos from piling up in memory.
SAMPLE_MESSAGES = 500
SAMPLE_BYTES = 32 * 1024 * 1024

# Seconds between progress writes to the import row while the job runs.
PROGRESS_SECONDS = 2.0

ERROR_MAX = 2000
UNKNOWN_KEY = "unknown"
UNKNOWN_NAME = "Unknown"

_import_lock = threading.Lock()


def _error_text(exc: BaseException) -> str:
    text = f"{type(exc).__name__}: {exc}".strip().rstrip(":")
    return text[:ERROR_MAX]


def _row_bytes(row: Dict[str, Any]) -> int:
    return sum(len(p.get("data_b64") or "") for p in row.get("parts") or ())


class _Import:
    """State of one run: the counters and the threads seen so far."""

    def __init__(self, import_id, store, config, conv, media):
        self.import_id = import_id
        self.store = store
        self.config = config
        self.conv = conv
        self.media = media
        self.own: tuple = tuple(getattr(config, "own_numbers", ()) or ())
        self.claimed: Optional[int] = None
        self.sms = 0
        self.mms = 0
        self.attachments = 0
        self.new_messages = 0
        self.failed_attachments = 0
        self.first_attachment_error = ""
        self.threads: Dict[str, Dict[str, Any]] = {}  # thread key -> entry

    # -- threads ---------------------------------------------------------

    def _thread(self, row: Dict[str, Any]) -> Dict[str, Any]:
        numbers = list(self.conv.participants(row, self.own) or [])
        key = (self.conv.thread_key(numbers) if numbers else "") or UNKNOWN_KEY
        contact = (row.get("contact_name") or "").strip()
        entry = self.threads.get(key)
        # One upsert per thread, and one more if a later message is the first
        # to carry the contact name.
        if entry is None or (contact and not entry["named"]):
            name = self.conv.thread_name(contact, numbers) or UNKNOWN_NAME
            thread_id = self.store.upsert_thread(key, numbers, name, len(numbers) > 1)
            if entry is None:
                entry = {
                    "thread_id": thread_id,
                    "key": key,
                    "sms": 0,
                    "mms": 0,
                    "attachments": 0,
                    "new_messages": 0,
                }
                self.threads[key] = entry
            entry["name"] = name
            entry["numbers"] = numbers
            entry["named"] = bool(contact)
        return entry

    # -- messages --------------------------------------------------------

    def add(self, row: Dict[str, Any]) -> None:
        kind = "sms" if row.get("type") == "sms" else "mms"
        entry = self._thread(row)
        parts = [p for p in (row.get("parts") or ()) if p.get("data_b64")]

        if kind == "sms":
            self.sms += 1
        else:
            self.mms += 1
        entry[kind] += 1
        self.attachments += len(parts)
        entry["attachments"] += len(parts)

        sender_number, sender_name, direction = self.conv.sender_of(row, self.own)
        message_id = self.store.add_message(
            entry["thread_id"],
            {
                "dedupe": self.conv.dedupe_key(row),
                "kind": kind,
                "direction": direction or row.get("direction") or "in",
                "sender_number": sender_number,
                "sender_name": sender_name,
                "body": row.get("body") or "",
                "sent_at": int(row.get("date_ms") or 0),
            },
            self.import_id,
        )
        if message_id is None:
            return  # already there from an earlier import
        self.new_messages += 1
        entry["new_messages"] += 1
        if parts:
            self._save_parts(entry["thread_id"], message_id, parts)

    def _save_parts(self, thread_id, message_id, parts: List[Dict[str, Any]]) -> None:
        dest_dir = Path(self.config.media_dir) / str(thread_id)
        data_dir = Path(self.config.data_dir)
        # The backup writes seq="0" on every real part, so the position in
        # the message is what tells two photos apart.
        for index, part in enumerate(parts):
            try:
                saved = self.media.save_part(
                    part["data_b64"],
                    part.get("content_type"),
                    part.get("name"),
                    dest_dir,
                    f"{message_id}-{index}",
                )
                path = Path(saved["path"])
                if path.is_absolute():
                    path = path.relative_to(data_dir)
                self.store.add_attachment(
                    message_id,
                    index,
                    saved.get("content_type") or part.get("content_type"),
                    saved["filename"],
                    path.as_posix(),
                    saved.get("size_bytes") or 0,
                )
            except Exception as exc:  # one bad attachment must not lose the message
                self.failed_attachments += 1
                if not self.first_attachment_error:
                    self.first_attachment_error = _error_text(exc)
                log.warning(
                    "import %s: attachment %s of message %s not saved: %s",
                    self.import_id, index, message_id, exc,
                )

    # -- report ----------------------------------------------------------

    def totals(self) -> Dict[str, Any]:
        return {
            "claimed_count": self.claimed,
            "sms_count": self.sms,
            "mms_count": self.mms,
            "attachment_count": self.attachments,
            "new_messages": self.new_messages,
        }

    def write_threads(self) -> None:
        for entry in self.threads.values():
            self.store.refresh_thread_stats(entry["thread_id"])
            self.store.set_import_thread_counts(
                self.import_id,
                entry["thread_id"],
                entry["sms"],
                entry["mms"],
                entry["attachments"],
                entry["new_messages"],
            )

    def attachment_note(self) -> Optional[str]:
        if not self.failed_attachments:
            return None
        noun = "attachment" if self.failed_attachments == 1 else "attachments"
        return (
            f"{self.failed_attachments} {noun} could not be saved "
            f"(first: {self.first_attachment_error})"
        )[:ERROR_MAX]

    def report(self, status: str, error: Optional[str]) -> Dict[str, Any]:
        total = self.sms + self.mms
        threads = [
            {k: e[k] for k in ("thread_id", "key", "name", "numbers", "sms", "mms", "attachments", "new_messages")}
            for e in self.threads.values()
        ]
        threads.sort(key=lambda t: (-(t["sms"] + t["mms"]), str(t["name"]).lower()))
        return {
            "import_id": self.import_id,
            "status": status,
            "error": error,
            "claimed_count": self.claimed,
            "sms": self.sms,
            "mms": self.mms,
            "total": total,
            "shortfall": None if self.claimed is None else self.claimed - total,
            "attachments": self.attachments,
            "failed_attachments": self.failed_attachments,
            "new_messages": self.new_messages,
            "threads": threads,
        }


def _stream(rows: Iterable[Dict[str, Any]], job: _Import) -> None:
    """Feed every row to the job, inferring the own numbers first if needed."""
    held: Optional[List[Dict[str, Any]]] = None if job.own else []
    held_bytes = 0
    last_progress = time.monotonic()

    def release() -> None:
        nonlocal held
        pending, held = held or [], None
        job.own = tuple(job.conv.infer_own_numbers(pending) or ())
        while pending:
            job.add(pending.pop(0))

    for row in rows:
        kind = row.get("type")
        if kind == "header":
            if row.get("claimed_count") is not None:
                job.claimed = row["claimed_count"]
                job.store.update_import(job.import_id, claimed_count=job.claimed)
            continue
        if kind not in ("sms", "mms"):
            continue
        if held is not None:
            held.append(row)
            held_bytes += _row_bytes(row)
            if len(held) >= SAMPLE_MESSAGES or held_bytes >= SAMPLE_BYTES:
                release()
        else:
            job.add(row)
        now = time.monotonic()
        if now - last_progress >= PROGRESS_SECONDS:
            last_progress = now
            job.store.update_import(job.import_id, **job.totals())
    if held is not None:
        release()


def run_import(
    path,
    import_id,
    store,
    config,
    parse: Optional[Callable[[Any], Iterable[Dict[str, Any]]]] = None,
    conv: Any = None,
    media: Any = None,
) -> Dict[str, Any]:
    """Import the backup at ``path`` as import ``import_id``; return the report.

    Never raises for a bad file or a store error: the import row is set to
    ``failed`` with the error and the counts reached so far, and the report
    says the same. Messages stored before the failure stay, and running the
    import again adds only the rest.

    ``parse``, ``conv`` and ``media`` default to ``server.parser.iter_backup``,
    ``server.conversations`` and ``server.media``.
    """
    job: Optional[_Import] = None
    try:
        if parse is None:
            from .parser import iter_backup as parse
        if conv is None:
            from . import conversations as conv
        if media is None:
            from . import media
        job = _Import(import_id, store, config, conv, media)
        store.update_import(import_id, status="importing", error=None)
        _stream(parse(path), job)
        job.write_threads()
        note = job.attachment_note()
        store.update_import(import_id, status="done", error=note, **job.totals())
        return job.report("done", note)
    except Exception as exc:
        log.exception("import %s failed", import_id)
        error = _error_text(exc)
        if job is None:
            job = _Import(import_id, store, config, conv, media)
        try:
            job.write_threads()
        except Exception:
            log.exception("import %s: per-thread counts not written", import_id)
        try:
            store.update_import(import_id, status="failed", error=error, **job.totals())
        except Exception:
            log.exception("import %s: failed status not written", import_id)
        return job.report("failed", error)


def import_running() -> bool:
    """True while an import holds the one-at-a-time lock."""
    return _import_lock.locked()


def start_import_background(
    path,
    import_id,
    store,
    config,
    on_done: Optional[Callable[[Dict[str, Any]], None]] = None,
    **kwargs,
) -> threading.Thread:
    """Run ``run_import`` on its own thread and return the thread at once.

    Only one import runs at a time: a second one waits (its row keeps the
    status it had, ``uploaded``) until the first has finished. ``on_done``,
    when given, is called on the worker thread with the report. Extra keyword
    arguments (``parse``, ``conv``, ``media``) go to ``run_import``.
    """

    def work() -> None:
        with _import_lock:
            report = run_import(path, import_id, store, config, **kwargs)
        if on_done is not None:
            try:
                on_done(report)
            except Exception:
                log.exception("import %s: on_done failed", import_id)

    thread = threading.Thread(target=work, name=f"tt-import-{import_id}", daemon=True)
    thread.start()
    return thread
