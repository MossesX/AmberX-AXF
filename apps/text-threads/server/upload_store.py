"""Disk side of the chunked, resumable upload: chunk files in, one backup file out.

Layout under ``<data_dir>/uploads`` (private, never served directly):

    <upload id>/000000.chunk     received chunks, one file each, written atomically
    <upload id>.assembling/      the same folder while ``complete`` runs (claimed, so it runs once)
    files/<import id>-<name>     assembled backups, handed to the importer

There are no state files. Everything an upload needs is in its id::

    <hash>-<size>-<chunk bytes>-<name>

``hash`` is taken over (fingerprint, size, chunk bytes, name), so the same file
from the same browser always gets the same id and resumes where it stopped,
and the chunk size an upload started with stays fixed even if the server
setting changes. Received chunks are whatever ``NNNNNN.chunk`` files exist: a
chunk is written to a temp file and renamed into place only once its size is
right, so a dropped connection never leaves a half chunk that counts.
"""

from __future__ import annotations

import errno
import hashlib
import os
import re
import secrets
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Iterable, Optional

MAX_UPLOAD_BYTES = 4 * 1024 ** 3
"""Largest file accepted. Backups up to 2 GB must work; this leaves headroom."""

MAX_NAME_CHARS = 80
"""Longest file name kept in an id (it also names the assembled file)."""

COPY_BUFFER = 1024 * 1024

ID_RE = re.compile(r"^([0-9a-f]{24})-([1-9][0-9]{0,12})-([1-9][0-9]{0,10})-([A-Za-z0-9][A-Za-z0-9._-]{0,%d})$" % (MAX_NAME_CHARS - 1))
CHUNK_RE = re.compile(r"^([0-9]{6,})\.chunk$")
FILES_DIR = "files"
ASSEMBLING = ".assembling"


class UploadError(Exception):
    """A request the upload store refuses. ``status`` is the HTTP status to answer with."""

    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


def safe_name(filename: str) -> str:
    """A file name reduced to letters, digits, dot, dash and underscore; never empty, never hidden."""
    base = re.split(r"[\\/]", str(filename or ""))[-1]
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._-")
    if not cleaned:
        cleaned = "backup.xml"
    if len(cleaned) > MAX_NAME_CHARS:
        stem, dot, ext = cleaned.rpartition(".")
        if dot and 0 < len(ext) <= 10:
            cleaned = stem[: MAX_NAME_CHARS - len(ext) - 1].rstrip("._-") + "." + ext
        else:
            cleaned = cleaned[:MAX_NAME_CHARS].rstrip("._-")
    return cleaned


@dataclass(frozen=True)
class Upload:
    """One upload, as described by its id."""

    id: str
    size: int
    chunk_bytes: int
    name: str

    @property
    def total_chunks(self) -> int:
        return (self.size + self.chunk_bytes - 1) // self.chunk_bytes

    def chunk_size(self, n: int) -> int:
        """Exact byte length chunk ``n`` must have (the last one may be shorter)."""
        if n < 0 or n >= self.total_chunks:
            raise UploadError(400, f"chunk {n} is out of range (0..{self.total_chunks - 1})")
        return min(self.chunk_bytes, self.size - n * self.chunk_bytes)


def parse_id(upload_id: str) -> Optional[Upload]:
    """The upload an id names, or None when the id is not one this store makes."""
    m = ID_RE.match(upload_id or "")
    if not m:
        return None
    size, chunk = int(m.group(2)), int(m.group(3))
    if size > MAX_UPLOAD_BYTES:
        return None
    return Upload(id=upload_id, size=size, chunk_bytes=chunk, name=m.group(4))


def make_id(fingerprint: str, size: int, chunk_bytes: int, filename: str) -> str:
    name = safe_name(filename)
    digest = hashlib.sha256(f"{fingerprint}\0{size}\0{chunk_bytes}\0{name}".encode("utf-8")).hexdigest()[:24]
    return f"{digest}-{size}-{chunk_bytes}-{name}"


def chunk_file_name(n: int) -> str:
    return f"{n:06d}.chunk"


class UploadStore:
    """Chunk files for uploads under ``root`` (``<data_dir>/uploads``)."""

    def __init__(self, root: Path | str, chunk_bytes: int) -> None:
        if int(chunk_bytes) <= 0:
            raise ValueError("chunk_bytes must be greater than zero")
        self.root = Path(root)
        self.chunk_bytes = int(chunk_bytes)

    # -- paths -----------------------------------------------------------

    def _ensure_root(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)

    def _dir(self, upload: Upload) -> Path:
        return self.root / upload.id

    def files_dir(self) -> Path:
        return self.root / FILES_DIR

    def get(self, upload_id: str) -> Upload:
        """The upload with this id; 404 when the id is malformed or its folder is gone."""
        upload = parse_id(upload_id)
        if upload is None or not self._dir(upload).is_dir():
            raise UploadError(404, "upload not found")
        return upload

    # -- create / inspect --------------------------------------------------

    def create(self, filename: str, size: int, fingerprint: str) -> Upload:
        """Start an upload, or return the unfinished one for the same fingerprint, size and name."""
        if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
            raise UploadError(400, "size must be a positive whole number of bytes")
        if size > MAX_UPLOAD_BYTES:
            raise UploadError(413, f"file is larger than {MAX_UPLOAD_BYTES} bytes")
        fingerprint = str(fingerprint or "").strip()
        if not fingerprint:
            raise UploadError(400, "fingerprint is required")
        upload = parse_id(make_id(fingerprint, size, self.chunk_bytes, filename))
        assert upload is not None
        self._ensure_root()
        folder = self._dir(upload)
        if not folder.is_dir():
            self._check_space(upload.size * 2)  # chunks plus the assembled file
            folder.mkdir(mode=0o700, exist_ok=True)
        return upload

    def _check_space(self, needed: int) -> None:
        try:
            free = shutil.disk_usage(self.root).free
        except OSError:
            return
        if free < needed:
            raise UploadError(507, f"not enough disk space: {needed} bytes needed, {free} free")

    def received(self, upload: Upload) -> list[int]:
        """Chunk numbers already on disk with the right size, in order."""
        out: list[int] = []
        try:
            entries = list(os.scandir(self._dir(upload)))
        except FileNotFoundError:
            return out
        for entry in entries:
            m = CHUNK_RE.match(entry.name)
            if not m:
                continue
            n = int(m.group(1))
            if n >= upload.total_chunks:
                continue
            try:
                if entry.stat().st_size == upload.chunk_size(n):
                    out.append(n)
            except OSError:
                continue
        out.sort()
        return out

    # -- chunks ------------------------------------------------------------

    def begin_chunk(self, upload_id: str, n: int) -> "ChunkWriter":
        """A writer for chunk ``n``; call ``write`` for each piece of the body, then ``commit``."""
        upload = self.get(upload_id)
        expected = upload.chunk_size(n)
        return ChunkWriter(self._dir(upload), n, expected)

    def write_chunk(self, upload_id: str, n: int, pieces: Iterable[bytes]) -> Upload:
        """Write chunk ``n`` from ``pieces`` in one go (sync callers and tests)."""
        writer = self.begin_chunk(upload_id, n)
        try:
            for piece in pieces:
                writer.write(piece)
            writer.commit()
        finally:
            writer.close()
        return self.get(upload_id)

    # -- complete / delete -------------------------------------------------

    def claim(self, upload_id: str) -> "Claim":
        """Take the upload for assembly: its folder is renamed, so only one caller ever gets it
        and late chunk writes answer 404. Missing chunks give 409 and leave the upload as it was."""
        upload = self.get(upload_id)
        missing = sorted(set(range(upload.total_chunks)) - set(self.received(upload)))
        if missing:
            shown = ", ".join(str(n) for n in missing[:20]) + (" ..." if len(missing) > 20 else "")
            raise UploadError(409, f"{len(missing)} chunk(s) missing: {shown}")
        folder = self._dir(upload)
        work = folder.with_name(folder.name + ASSEMBLING)
        try:
            os.rename(folder, work)
        except FileNotFoundError:
            raise UploadError(404, "upload not found") from None
        except OSError as exc:
            if exc.errno in (errno.EEXIST, errno.ENOTEMPTY):
                raise UploadError(409, "upload is already being completed") from None
            raise
        return Claim(self, upload, work)

    def delete(self, upload_id: str) -> bool:
        """Remove an unfinished upload and its chunks. False when there was nothing to remove."""
        upload = parse_id(upload_id)
        if upload is None:
            return False
        folder = self._dir(upload)
        if not folder.is_dir():
            return False
        shutil.rmtree(folder, ignore_errors=True)
        return True


class ChunkWriter:
    """Streams one chunk into a temp file and renames it into place once the size is exactly right."""

    def __init__(self, folder: Path, n: int, expected: int) -> None:
        self.final = folder / chunk_file_name(n)
        self.expected = expected
        self.written = 0
        self.tmp = folder / f".{chunk_file_name(n)}.{secrets.token_hex(6)}.tmp"
        try:
            self.fh: Optional[BinaryIO] = open(self.tmp, "xb")
        except FileNotFoundError:
            raise UploadError(404, "upload not found") from None

    def write(self, data: bytes) -> None:
        if not data:
            return
        self.written += len(data)
        if self.written > self.expected:
            raise UploadError(413, f"chunk is larger than the {self.expected} bytes expected")
        assert self.fh is not None
        self.fh.write(data)

    def commit(self) -> None:
        if self.written != self.expected:
            raise UploadError(400, f"chunk has {self.written} bytes, {self.expected} expected")
        assert self.fh is not None
        self.fh.flush()
        os.fsync(self.fh.fileno())
        self.fh.close()
        self.fh = None
        try:
            os.replace(self.tmp, self.final)  # the same chunk sent twice simply replaces itself
        except FileNotFoundError:
            raise UploadError(404, "upload not found") from None

    def close(self) -> None:
        """Drop the temp file unless it was committed. Safe to call more than once."""
        if self.fh is not None:
            try:
                self.fh.close()
            finally:
                self.fh = None
        try:
            self.tmp.unlink()
        except FileNotFoundError:
            pass


class Claim:
    """An upload taken for assembly. ``assemble`` builds the file; ``finish`` moves it to its
    final name and drops the chunks; ``release`` puts the upload back after a failure."""

    def __init__(self, store: UploadStore, upload: Upload, work: Path) -> None:
        self.store = store
        self.upload = upload
        self.work = work
        self.assembled = work / "assembled.tmp"

    def assemble(self) -> int:
        """Concatenate the chunks into one file, a buffer at a time. Returns the byte count and
        fails (400) when it is not the size the upload was started with."""
        total = 0
        with open(self.assembled, "wb") as out:
            for n in range(self.upload.total_chunks):
                with open(self.work / chunk_file_name(n), "rb") as src:
                    while True:
                        buf = src.read(COPY_BUFFER)
                        if not buf:
                            break
                        out.write(buf)
                        total += len(buf)
            out.flush()
            os.fsync(out.fileno())
        if total != self.upload.size:
            raise UploadError(400, f"assembled file has {total} bytes, {self.upload.size} expected")
        return total

    def finish(self, import_id: object) -> Path:
        """Move the assembled file to ``files/<import id>-<name>`` and remove the chunks."""
        files = self.store.files_dir()
        files.mkdir(parents=True, exist_ok=True, mode=0o700)
        target = files / f"{import_id}-{self.upload.name}"
        os.replace(self.assembled, target)
        os.chmod(target, 0o600)
        shutil.rmtree(self.work, ignore_errors=True)
        return target

    def release(self) -> None:
        """Undo the claim: drop the partial file and give the chunks back, so a retry works."""
        try:
            self.assembled.unlink()
        except FileNotFoundError:
            pass
        folder = self.work.with_name(self.upload.id)
        try:
            os.rename(self.work, folder)
        except OSError:
            pass
