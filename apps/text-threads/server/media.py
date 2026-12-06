"""Attachment files for Text Threads: writing them out of a backup, and serving them back.

Everything here works on plain paths under one data directory (the private folder the app keeps its files in).
Attachments live in `media/<thread id>/` below it and are always referred to by a path relative to that root,
so rows in the store never hold an absolute path and a moved data directory keeps working.

    info = save_part(b64, "image/jpeg", "IMG_0042.jpg", data_dir / "media" / thread_id, "m123-p1", data_dir=data_dir)
    kind_of(info["content_type"])                 # "image"
    served = open_range(data_dir, info["path"], request.headers.get("range"))
    return served.response()                      # 200 / 206 / 416, streamed from disk
    remove_files(data_dir, [info["path"]])        # on thread delete

This module imports nothing from its siblings.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import mimetypes
import os
import re
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Iterator, Optional, Union

# Base64 text is decoded this many characters at a time (a multiple of 4): 256 KiB in, 192 KiB out.
B64_CHUNK = 256 * 1024
# Bytes read from disk per chunk when serving a file.
READ_CHUNK = 64 * 1024
# Length of the content hash in a filename. 16 hex characters is 64 bits: no collisions within one thread.
HASH_CHARS = 16
STEM_MAX = 64

GENERIC_TYPES = {"", "application/octet-stream", "binary/octet-stream", "application/unknown", "unknown/unknown"}

# The extension written for a content type. Checked before `mimetypes`, whose answers vary by platform
# (`.jpe` for image/jpeg on some systems) and which does not know several types phones send.
EXT_BY_TYPE = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/pjpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "image/bmp": ".bmp",
    "image/x-ms-bmp": ".bmp",
    "image/svg+xml": ".svg",
    "image/tiff": ".tif",
    "video/mp4": ".mp4",
    "video/3gpp": ".3gp",
    "video/3gpp2": ".3g2",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
    "video/x-matroska": ".mkv",
    "video/mpeg": ".mpg",
    "audio/amr": ".amr",
    "audio/amr-wb": ".awb",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/aac": ".aac",
    "audio/ogg": ".ogg",
    "audio/opus": ".opus",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/3gpp": ".3gp",
    "audio/webm": ".weba",
    "text/plain": ".txt",
    "text/x-vcard": ".vcf",
    "text/vcard": ".vcf",
    "text/x-vcalendar": ".vcs",
    "text/calendar": ".ics",
    "application/pdf": ".pdf",
    "application/zip": ".zip",
}
TYPE_BY_EXT = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
    ".heic": "image/heic", ".heif": "image/heif", ".bmp": "image/bmp", ".svg": "image/svg+xml",
    ".tif": "image/tiff", ".tiff": "image/tiff",
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".3gp": "video/3gpp", ".3g2": "video/3gpp2", ".mov": "video/quicktime",
    ".webm": "video/webm", ".mkv": "video/x-matroska", ".mpg": "video/mpeg", ".mpeg": "video/mpeg",
    ".amr": "audio/amr", ".awb": "audio/amr-wb", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac",
    ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/opus", ".wav": "audio/wav", ".weba": "audio/webm",
    ".txt": "text/plain", ".vcf": "text/x-vcard", ".vcs": "text/x-vcalendar", ".ics": "text/calendar",
    ".pdf": "application/pdf", ".zip": "application/zip",
}
# Types a browser may render inline from this origin. Anything else (HTML, SVG, PDF, text...) is sent as a
# download with a sandboxing CSP, so an attachment can never run script on the site.
INLINE_SAFE = {
    "image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif", "image/bmp",
    "video/mp4", "video/3gpp", "video/3gpp2", "video/quicktime", "video/webm", "video/x-matroska", "video/mpeg",
    "audio/amr", "audio/amr-wb", "audio/mpeg", "audio/mp4", "audio/aac", "audio/ogg", "audio/opus", "audio/wav",
    "audio/webm", "audio/3gpp",
}

_EXT_RE = re.compile(r"^\.[a-z0-9]{1,8}$")
_STEM_BAD = re.compile(r"[^A-Za-z0-9_-]+")
_TYPE_RE = re.compile(r"^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$")
_RANGE_RE = re.compile(r"^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$", re.IGNORECASE)
_WS = re.compile(rb"\s+")

B64Input = Union[str, bytes, bytearray, memoryview, Iterable[Union[str, bytes]]]


class MediaPathError(ValueError):
    """A path that is absolute, malformed or resolves outside the data directory."""


# ---------------------------------------------------------------- content types


def normalize_type(content_type: Optional[str]) -> str:
    """`Image/JPEG; name=x.jpg` -> `image/jpeg`; anything that is not a type/subtype pair -> ``."""
    value = (content_type or "").split(";", 1)[0].strip().lower()
    return value if _TYPE_RE.match(value) else ""


def kind_of(content_type: Optional[str]) -> str:
    """`image`, `video`, `audio` or `file`: how the thread page shows an attachment."""
    major = normalize_type(content_type).split("/", 1)[0]
    if major in ("image", "video", "audio"):
        return major
    if normalize_type(content_type) == "application/ogg":
        return "audio"
    return "file"


def _ext_from_name(name: Optional[str]) -> str:
    """The extension of a sender-supplied name, if it is a plain one. Only the suffix is used, never the path."""
    if not name:
        return ""
    base = re.split(r"[\\/]", str(name))[-1]
    ext = os.path.splitext(base)[1].lower()
    return ext if _EXT_RE.match(ext) else ""


def _ext_from_type(content_type: str) -> str:
    if not content_type or content_type in GENERIC_TYPES:
        return ""
    if content_type in EXT_BY_TYPE:
        return EXT_BY_TYPE[content_type]
    guessed = (mimetypes.guess_extension(content_type, strict=False) or "").lower()
    return guessed if _EXT_RE.match(guessed) else ""


def _type_from_ext(ext: str) -> str:
    if ext in TYPE_BY_EXT:
        return TYPE_BY_EXT[ext]
    guessed = normalize_type(mimetypes.guess_type("x" + ext, strict=False)[0])
    return guessed


def pick_type_and_ext(content_type: Optional[str], name: Optional[str]) -> tuple[str, str]:
    """The content type to record and the extension to write. The declared type wins; a generic or missing type
    falls back to the name's extension; with neither the file is `application/octet-stream` + `.bin`."""
    ctype = normalize_type(content_type)
    ext = _ext_from_type(ctype)
    if ext:
        return ctype, ext
    name_ext = _ext_from_name(name)
    if name_ext:
        return (ctype if ctype not in GENERIC_TYPES else "") or _type_from_ext(name_ext) or "application/octet-stream", name_ext
    return ctype or "application/octet-stream", ".bin"


def safe_stem(stem: Optional[str]) -> str:
    """A filename stem made of letters, digits, `_` and `-` only, at most STEM_MAX characters."""
    cleaned = _STEM_BAD.sub("-", str(stem or "")).strip("-_")[:STEM_MAX].strip("-_")
    return cleaned or "part"


# ---------------------------------------------------------------- base64 in chunks


def _b64_pieces(data_b64: B64Input) -> Iterator[bytes]:
    if isinstance(data_b64, str):
        for i in range(0, len(data_b64), B64_CHUNK):
            yield data_b64[i:i + B64_CHUNK].encode("ascii", "strict")
    elif isinstance(data_b64, (bytes, bytearray, memoryview)):
        view = memoryview(data_b64)
        for i in range(0, len(view), B64_CHUNK):
            yield bytes(view[i:i + B64_CHUNK])
    else:
        for piece in data_b64:
            yield piece.encode("ascii", "strict") if isinstance(piece, str) else bytes(piece)


def iter_b64_decode(data_b64: B64Input) -> Iterator[bytes]:
    """Decode base64 text a chunk at a time. Whitespace and line breaks anywhere are ignored, missing trailing
    padding is tolerated, and anything else that is not base64 raises ValueError."""
    carry = b""
    try:
        for piece in _b64_pieces(data_b64):
            piece = carry + _WS.sub(b"", piece)
            cut = len(piece) - len(piece) % 4
            carry = piece[cut:]
            if cut:
                yield base64.b64decode(piece[:cut], validate=True)
        if carry:
            if len(carry) == 1:
                raise ValueError("base64 data has a dangling character")
            yield base64.b64decode(carry + b"=" * (-len(carry) % 4), validate=True)
    except (binascii.Error, UnicodeEncodeError) as exc:
        raise ValueError(f"invalid base64 data: {exc}") from None


# ---------------------------------------------------------------- writing


def _relative(root: Path, target: Path) -> str:
    try:
        return target.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        raise MediaPathError(f"{target} is not inside {root}") from None


def save_part(
    data_b64: B64Input,
    content_type: Optional[str],
    name: Optional[str],
    dest_dir: Union[str, Path],
    stem: Optional[str],
    data_dir: Union[str, Path, None] = None,
) -> dict:
    """Decode one attachment into `dest_dir` and describe the file.

    The filename is `<stem>-<sha256 prefix><ext>`: the stem is cleaned, the extension comes from the content type
    (or the name's extension when the type is generic), and the sender's name never reaches the path. Writing the
    same bytes again for the same stem finds the file already there and writes nothing new.

    `data_dir` is the root the returned `path` is relative to; it defaults to two levels above `dest_dir`
    (`<data_dir>/media/<thread id>`). Returns `{filename, path, content_type, size_bytes}`.
    """
    dest = Path(dest_dir)
    root = Path(data_dir) if data_dir is not None else dest.parent.parent
    dest.mkdir(parents=True, exist_ok=True)
    _relative(root, dest)  # refuse a dest_dir outside the root before writing anything
    ctype, ext = pick_type_and_ext(content_type, name)
    digest = hashlib.sha256()
    size = 0
    tmp = dest / f".part-{secrets.token_hex(8)}.tmp"
    try:
        with open(tmp, "wb") as out:
            for chunk in iter_b64_decode(data_b64):
                out.write(chunk)
                digest.update(chunk)
                size += len(chunk)
        filename = f"{safe_stem(stem)}-{digest.hexdigest()[:HASH_CHARS]}{ext}"
        final = dest / filename
        if final.exists() and final.stat().st_size == size:
            tmp.unlink()
        else:
            os.replace(tmp, final)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return {"filename": filename, "path": _relative(root, final), "content_type": ctype, "size_bytes": size}


# ---------------------------------------------------------------- resolving and removing


def resolve_inside(data_dir: Union[str, Path], path: Union[str, Path]) -> Path:
    """The absolute file for a stored relative path. Raises MediaPathError for an absolute path, a NUL byte, or
    anything (`..`, a symlink) that ends up outside data_dir."""
    text = str(path or "")
    if not text or "\x00" in text:
        raise MediaPathError("empty or malformed media path")
    if text.startswith(("/", "\\")) or Path(text).is_absolute() or re.match(r"^[A-Za-z]:", text):
        raise MediaPathError("media paths are relative to the data directory")
    root = Path(data_dir).resolve()
    target = (root / text).resolve()
    if target == root or root not in target.parents:
        raise MediaPathError("media path leaves the data directory")
    return target


def remove_files(data_dir: Union[str, Path], paths: Iterable[Union[str, Path]]) -> dict:
    """Delete stored attachment files (a thread delete). Paths outside data_dir are refused and left alone;
    folders left empty are removed up to, never including, data_dir.
    Returns `{removed, missing, refused}` counts."""
    root = Path(data_dir).resolve()
    removed = missing = refused = 0
    parents: set[Path] = set()
    for path in paths:
        try:
            target = resolve_inside(root, path)
        except MediaPathError:
            refused += 1
            continue
        if target.is_dir():
            refused += 1
            continue
        try:
            target.unlink()
            removed += 1
            parents.add(target.parent)
        except FileNotFoundError:
            missing += 1
    for folder in sorted(parents, key=lambda p: len(p.parts), reverse=True):
        while folder != root and root in folder.parents:
            try:
                folder.rmdir()
            except OSError:
                break
            folder = folder.parent
    return {"removed": removed, "missing": missing, "refused": refused}


# ---------------------------------------------------------------- serving with Range


@dataclass
class RangeFile:
    """What a route needs to answer a media request: status, headers, and the bytes to send (start..end
    inclusive) read lazily from `file`. `response()` builds the Starlette response."""

    status: int
    file: Path
    size: int
    start: int = 0
    end: int = -1
    media_type: str = "application/octet-stream"
    headers: dict = field(default_factory=dict)

    @property
    def length(self) -> int:
        return max(0, self.end - self.start + 1) if self.status in (200, 206) else 0

    def iter_bytes(self, chunk_size: int = READ_CHUNK) -> Iterator[bytes]:
        remaining = self.length
        if remaining <= 0:
            return
        with open(self.file, "rb") as fh:
            fh.seek(self.start)
            while remaining > 0:
                chunk = fh.read(min(chunk_size, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    def response(self):
        from starlette.responses import Response, StreamingResponse

        if self.status == 416:
            return Response(status_code=416, headers=self.headers)
        return StreamingResponse(self.iter_bytes(), status_code=self.status, media_type=self.media_type,
                                 headers=self.headers)


def parse_range(range_header: Optional[str], size: int) -> Optional[tuple[int, int]]:
    """`(start, end)` inclusive for a single `bytes=` range; None to send the whole file (no header, a header we
    do not handle such as several ranges); `(-1, -1)` when the range cannot be satisfied."""
    if not range_header:
        return None
    m = _RANGE_RE.match(range_header)
    if not m or not (m.group(1) or m.group(2)):
        return None
    first, last = m.group(1), m.group(2)
    if first:
        start = int(first)
        end = min(int(last), size - 1) if last else size - 1
        if last and int(last) < start:
            return None  # syntactically invalid: ignore the header (RFC 9110 14.1.1)
    else:
        suffix = int(last)
        if suffix == 0:
            return (-1, -1)
        start, end = max(0, size - suffix), size - 1
    if start >= size or size == 0:
        return (-1, -1)
    return (start, end)


def open_range(data_dir: Union[str, Path], path: Union[str, Path], range_header: Optional[str]) -> RangeFile:
    """Prepare a stored attachment for sending, honouring one HTTP byte range so a phone can seek in a video.

    Raises MediaPathError for a path that leaves data_dir and FileNotFoundError for a missing file; the route
    turns both into a 404. Returns a RangeFile with status 200, 206 or 416."""
    target = resolve_inside(data_dir, path)
    if not target.is_file():
        raise FileNotFoundError(str(path))
    stat = target.stat()
    size = stat.st_size
    ctype = _type_from_ext(target.suffix.lower()) or "application/octet-stream"
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=86400",
        "ETag": f'"{stat.st_size:x}-{int(stat.st_mtime_ns):x}"',
        "X-Content-Type-Options": "nosniff",
    }
    if ctype in INLINE_SAFE:
        media_type = ctype
    else:
        media_type = "application/octet-stream"
        headers["Content-Disposition"] = f'attachment; filename="{target.name}"'
        headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
    span = parse_range(range_header, size)
    if span == (-1, -1):
        headers["Content-Range"] = f"bytes */{size}"
        return RangeFile(416, target, size, 0, -1, media_type, headers)
    if span is None:
        headers["Content-Length"] = str(size)
        return RangeFile(200, target, size, 0, size - 1, media_type, headers)
    start, end = span
    headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    headers["Content-Length"] = str(end - start + 1)
    return RangeFile(206, target, size, start, end, media_type, headers)
