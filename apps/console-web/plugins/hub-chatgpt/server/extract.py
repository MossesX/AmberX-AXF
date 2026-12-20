"""Text out of the files in Files, for the ChatGPT endpoint (server/mcp_server.py): search reads it, read_file pages it.

    text_of(path, cache_dir) -> Extracted(path, method, note, kind)

The answer is always a UTF-8 text file on disk, so a caller pages it with a seek however big it is:
  * plain text (by type, by extension, or by its first bytes) is the file itself, never copied;
  * PDF, Word (.docx), spreadsheets (.xlsx / .xlsm / .ods / .csv), slides (.pptx / .odp) and OpenDocument text (.odt)
    are pulled out once into <cache_dir>/<key>.txt, keyed by name, size and modification time, so a changed or renamed
    file is pulled again and a stale entry is pruned;
  * images: text through OCR when the `tesseract` program is on the server, otherwise nothing (the note says why).

PDF uses pypdf when it is installed, else the `pdftotext` program, else a small built-in reader (compressed content
streams, the text operators): good for most text PDFs, not for scans or fonts without a text mapping.

Limits keep a hostile file from filling the disk or the memory: input files over MAX_INPUT bytes and zip members over
MAX_MEMBER bytes are not pulled apart, and the text stops at MAX_TEXT bytes (the note says it was cut).
No state, no index: the cache is derived text, safe to delete at any time.
"""
from __future__ import annotations

import hashlib
import io
import mimetypes
import os
import re
import shutil
import subprocess
import zipfile
import zlib
from dataclasses import dataclass
from pathlib import Path
from xml.etree import ElementTree as ET

MAX_INPUT = 300 * 1024 * 1024
MAX_MEMBER = 200 * 1024 * 1024
MAX_TEXT = 50 * 1024 * 1024
TOOL_TIMEOUT = 120

TEXT_EXT = {
    ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl", ".ndjson", ".xml", ".html", ".htm", ".yaml", ".yml",
    ".toml", ".ini", ".cfg", ".conf", ".log", ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".css", ".scss", ".sh",
    ".bash", ".zsh", ".sql", ".java", ".kt", ".kts", ".gradle", ".c", ".h", ".cpp", ".hpp", ".cs", ".go", ".rs", ".rb",
    ".php", ".swift", ".r", ".tex", ".srt", ".vtt", ".rst", ".env", ".properties", ".svg",
}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".tif", ".tiff", ".bmp"}
OFFICE = {".docx": "word", ".docm": "word", ".xlsx": "sheet", ".xlsm": "sheet", ".pptx": "slides", ".pptm": "slides",
          ".odt": "odf", ".ods": "odf", ".odp": "odf"}


@dataclass
class Extracted:
    path: Path | None  # the UTF-8 text to read (None = no text could be pulled out)
    method: str        # text | pdf:pypdf | pdf:pdftotext | pdf:builtin | word | sheet | slides | odf | ocr | none
    note: str = ""     # why there is no text, or that it was cut
    kind: str = "other"  # text | pdf | document | spreadsheet | presentation | image | other


def kind_of(name: str) -> str:
    ext = Path(name).suffix.lower()
    if ext == ".pdf":
        return "pdf"
    if ext in IMAGE_EXT:
        return "image"
    if ext in (".docx", ".docm", ".odt"):
        return "document"
    if ext in (".xlsx", ".xlsm", ".ods", ".csv", ".tsv"):
        return "spreadsheet"
    if ext in (".pptx", ".pptm", ".odp"):
        return "presentation"
    if ext in TEXT_EXT:
        return "text"
    t = mimetypes.guess_type(name)[0] or ""
    return "text" if t.startswith("text/") else "other"


def capabilities() -> dict[str, str]:
    """What this server can pull text out of (for the setup page)."""
    try:
        import pypdf  # noqa: F401
        pdf = "pypdf"
    except Exception:  # noqa: BLE001
        pdf = "pdftotext" if shutil.which("pdftotext") else "built-in reader"
    return {"text": "yes", "pdf": pdf, "word": "yes", "spreadsheets": "yes", "slides": "yes",
            "images": "tesseract OCR" if shutil.which("tesseract") else "no OCR engine on this server"}


def _looks_text(path: Path) -> bool:
    try:
        with open(path, "rb") as fh:
            head = fh.read(8192)
    except OSError:
        return False
    if b"\0" in head:
        return False
    try:
        head.decode("utf-8")
        return True
    except UnicodeDecodeError as e:  # a multi-byte character cut at the end of the sample is still text
        return e.start >= len(head) - 3


def _key(path: Path) -> str:
    st = path.stat()
    return hashlib.sha256(f"{path.name}\0{st.st_size}\0{st.st_mtime_ns}".encode("utf-8")).hexdigest()[:32]


def text_of(path: Path, cache_dir: Path) -> Extracted:
    path = Path(path)
    kind = kind_of(path.name)
    ext = path.suffix.lower()
    if (ext in TEXT_EXT and ext != ".svg") or (kind == "text" and ext != ".svg") or (kind == "other" and _looks_text(path)):
        return Extracted(path, "text", "", "text" if kind == "other" else kind)
    size = path.stat().st_size
    if size > MAX_INPUT:
        return Extracted(None, "none", f"Too big to pull text out of here ({size} bytes; the limit is {MAX_INPUT}).", kind)
    pull = None
    if ext == ".pdf":
        pull = _pdf
    elif ext in OFFICE:
        pull = {"word": _word, "sheet": _sheet, "slides": _slides, "odf": _odf}[OFFICE[ext]]
    elif ext in IMAGE_EXT:
        if not shutil.which("tesseract"):
            return Extracted(None, "none", "A picture: this server has no OCR engine (tesseract) to read text in it.", kind)
        pull = _ocr
    elif ext == ".svg":
        pull = _svg
    if pull is None:
        return Extracted(None, "none", "No text can be pulled out of this kind of file.", kind)
    cache_dir.mkdir(parents=True, exist_ok=True)
    key = _key(path)
    out = cache_dir / f"{key}.txt"
    meta = cache_dir / f"{key}.method"
    if out.exists() and meta.exists():
        method, _, note = meta.read_text("utf-8").partition("\n")
        return Extracted(out if out.stat().st_size else None, method, note, kind)
    try:
        method, text = pull(path)
        note = ""
    except Exception as e:  # noqa: BLE001 — a damaged file is a note, never a failed search
        method, text, note = "none", "", f"The text couldn't be pulled out: {str(e)[:200] or type(e).__name__}."
    text = _tidy(text)
    raw = text.encode("utf-8")
    if len(raw) > MAX_TEXT:
        raw = raw[:MAX_TEXT].decode("utf-8", "ignore").encode("utf-8")
        note = f"The text was cut at {MAX_TEXT} bytes."
    if not raw and not note:
        note = "No text was found in it (a scan or a picture-only file needs OCR)."
    tmp = out.with_suffix(".tmp")
    tmp.write_bytes(raw)
    os.replace(tmp, out)
    meta.write_text(f"{method}\n{note}", "utf-8")
    return Extracted(out if raw else None, method, note, kind)


def prune(cache_dir: Path, files: list[Path]) -> int:
    """Drop cache entries of files that are gone or changed."""
    if not cache_dir.is_dir():
        return 0
    keep = set()
    for p in files:
        try:
            keep.add(_key(p))
        except OSError:
            continue
    n = 0
    for p in cache_dir.iterdir():
        if p.stem not in keep:
            p.unlink(missing_ok=True)
            n += 1
    return n


def _tidy(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")
    text = re.sub(r"[ \t]+\n", "\n", text)
    return re.sub(r"\n{4,}", "\n\n\n", text).strip() + ("\n" if text.strip() else "")


# ── zip-based office files ─────────────────────────────────────────────────────────────────────────────────────────

def _member(z: zipfile.ZipFile, name: str) -> bytes | None:
    try:
        info = z.getinfo(name)
    except KeyError:
        return None
    if info.file_size > MAX_MEMBER:
        raise ValueError(f"{name} inside it is too big")
    return z.read(info)


def _local(tag: str) -> str:
    return tag.rpartition("}")[2]


def _ooxml_text(xml: bytes) -> str:
    """w:p / a:p paragraphs → lines; w:t / a:t text; tabs and breaks kept."""
    out: list[str] = []
    for ev, el in ET.iterparse(io.BytesIO(xml), events=("start", "end")):
        t = _local(el.tag)
        if ev == "start":
            continue
        if t == "t" and el.text:
            out.append(el.text)
        elif t == "tab":
            out.append("\t")
        elif t in ("br", "cr"):
            out.append("\n")
        elif t == "p":
            out.append("\n")
        elif t == "tc":  # a table cell
            out.append("\t")
    return "".join(out)


def _word(path: Path) -> tuple[str, str]:
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        parts = ["word/document.xml"] + sorted(n for n in names if re.match(r"word/(header|footer)\d*\.xml$", n)) + \
                [n for n in ("word/footnotes.xml", "word/endnotes.xml") if n in names]
        text = [_ooxml_text(b) for n in parts if (b := _member(z, n))]
    return "word", "\n".join(text)


def _sheet(path: Path) -> tuple[str, str]:
    with zipfile.ZipFile(path) as z:
        shared: list[str] = []
        if (b := _member(z, "xl/sharedStrings.xml")):
            for si in ET.fromstring(b):
                shared.append("".join(x.text or "" for x in si.iter() if _local(x.tag) == "t"))
        sheets: list[tuple[str, str]] = []
        rels: dict[str, str] = {}
        if (b := _member(z, "xl/_rels/workbook.xml.rels")):
            for r in ET.fromstring(b):
                rels[r.get("Id", "")] = r.get("Target", "")
        if (b := _member(z, "xl/workbook.xml")):
            for el in ET.fromstring(b).iter():
                if _local(el.tag) == "sheet":
                    rid = next((v for k, v in el.attrib.items() if _local(k) == "id"), "")
                    target = rels.get(rid, "")
                    target = target.lstrip("/") if target.startswith("/") else f"xl/{target}"
                    sheets.append((el.get("name", "Sheet"), target))
        if not sheets:
            sheets = [(Path(n).stem, n) for n in sorted(z.namelist()) if re.match(r"xl/worksheets/sheet\d+\.xml$", n)]
        out: list[str] = []
        for name, member in sheets:
            b = _member(z, member)
            if not b:
                continue
            out.append(f"## {name}")
            for row in (el for el in ET.fromstring(b).iter() if _local(el.tag) == "row"):
                cells = []
                for c in (x for x in row if _local(x.tag) == "c"):
                    typ = c.get("t", "")
                    v = next((x.text or "" for x in c if _local(x.tag) == "v"), "")
                    if typ == "s" and v.isdigit() and int(v) < len(shared):
                        v = shared[int(v)]
                    elif typ == "inlineStr":
                        v = "".join(x.text or "" for x in c.iter() if _local(x.tag) == "t")
                    cells.append(v)
                while cells and not cells[-1]:
                    cells.pop()
                if cells:
                    out.append("\t".join(cells))
            out.append("")
    return "sheet", "\n".join(out)


def _slides(path: Path) -> tuple[str, str]:
    with zipfile.ZipFile(path) as z:
        nums = sorted(int(m.group(1)) for n in z.namelist() if (m := re.match(r"ppt/slides/slide(\d+)\.xml$", n)))
        out = []
        for i in nums:
            b = _member(z, f"ppt/slides/slide{i}.xml")
            if b:
                out.append(f"## Slide {i}\n{_ooxml_text(b).strip()}\n")
    return "slides", "\n".join(out)


def _odf(path: Path) -> tuple[str, str]:
    with zipfile.ZipFile(path) as z:
        b = _member(z, "content.xml") or b""
    out: list[str] = []

    def walk(el: ET.Element) -> None:
        t = _local(el.tag)
        if el.text:
            out.append(el.text)
        for ch in el:
            walk(ch)
            if ch.tail:
                out.append(ch.tail)
        if t in ("p", "h", "table-row"):
            out.append("\n")
        elif t == "table-cell":
            out.append("\t")
        elif t == "tab":
            out.append("\t")
        elif t == "line-break":
            out.append("\n")

    if b:
        walk(ET.fromstring(b))
    return "odf", "".join(out)


def _svg(path: Path) -> tuple[str, str]:
    root = ET.fromstring(path.read_bytes())
    return "text", "\n".join(" ".join(t.split()) for el in root.iter() if _local(el.tag) in ("text", "title", "desc") for t in [("".join(el.itertext()))] if t.strip())


def _ocr(path: Path) -> tuple[str, str]:
    r = subprocess.run(["tesseract", str(path), "stdout"], capture_output=True, timeout=TOOL_TIMEOUT, check=False)
    if r.returncode != 0:
        raise ValueError((r.stderr or b"").decode("utf-8", "replace").strip()[:200] or "OCR failed")
    return "ocr", r.stdout.decode("utf-8", "replace")


# ── PDF ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _pdf(path: Path) -> tuple[str, str]:
    try:
        import pypdf  # type: ignore
    except Exception:  # noqa: BLE001
        pypdf = None
    if pypdf is not None:
        reader = pypdf.PdfReader(str(path))
        return "pdf:pypdf", "\n\n".join((p.extract_text() or "") for p in reader.pages)
    if shutil.which("pdftotext"):
        r = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", str(path), "-"], capture_output=True, timeout=TOOL_TIMEOUT, check=False)
        if r.returncode == 0:
            return "pdf:pdftotext", r.stdout.decode("utf-8", "replace")
    return "pdf:builtin", pdf_text(path.read_bytes())


_STREAM = re.compile(rb"<<(.{0,2000}?)>>\s*stream\r?\n", re.S)


def pdf_text(data: bytes) -> str:
    """The text operators of every content stream (Flate-compressed or plain). Simple fonts only."""
    out: list[str] = []
    pos = 0
    while True:
        m = _STREAM.search(data, pos)
        if not m:
            break
        start = m.end()
        end = data.find(b"endstream", start)
        if end < 0:
            break
        pos = end + 9
        head, body = m.group(1), data[start:end]
        if re.search(rb"/(Subtype\s*/Image|Type\s*/XRef|Type\s*/ObjStm|Length1|FontFile)", head):
            continue
        if b"/FlateDecode" in head:
            try:
                d = zlib.decompressobj()
                body = d.decompress(body, MAX_MEMBER)
            except zlib.error:
                continue
        elif b"/Filter" in head:
            continue
        if b"BT" not in body:
            continue
        t = _content_text(body)
        if t.strip():
            out.append(t)
        if sum(len(x) for x in out) > MAX_TEXT:
            break
    text = "\n".join(out)
    printable = sum(1 for ch in text if ch.isprintable() or ch in "\n\t")
    return text if text and printable / len(text) > 0.85 else ""


_TOKEN = re.compile(rb"\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[|\]|/[^\s/\[\]()<>]+|[-+]?\d*\.?\d+|[A-Za-z'\"*]+", re.S)
_ESC = {b"n": "\n", b"r": "\r", b"t": "\t", b"b": "\b", b"f": "\f", b"(": "(", b")": ")", b"\\": "\\"}


def _pdf_string(tok: bytes) -> str:
    if tok.startswith(b"<"):
        h = re.sub(rb"\s", b"", tok[1:-1])
        if len(h) % 2:
            h += b"0"
        raw = bytes.fromhex(h.decode("ascii"))
        if raw.startswith(b"\xfe\xff"):
            return raw[2:].decode("utf-16-be", "replace")
        return raw.decode("latin-1")
    s = tok[1:-1]
    out = []
    i = 0
    while i < len(s):
        c = s[i:i + 1]
        if c == b"\\" and i + 1 < len(s):
            n = s[i + 1:i + 2]
            if n in _ESC:
                out.append(_ESC[n])
                i += 2
                continue
            m = re.match(rb"[0-7]{1,3}", s[i + 1:i + 4])
            if m:
                out.append(chr(int(m.group(0), 8)))
                i += 1 + len(m.group(0))
                continue
            if n in (b"\n", b"\r"):
                i += 2
                continue
            out.append(n.decode("latin-1"))
            i += 2
            continue
        out.append(c.decode("latin-1"))
        i += 1
    return "".join(out)


def _content_text(body: bytes) -> str:
    out: list[str] = []
    stack: list[object] = []
    in_array: list[str] | None = None
    for m in _TOKEN.finditer(body):
        tok = m.group(0)
        if tok.startswith((b"(", b"<")) and not tok.startswith(b"<<"):
            s = _pdf_string(tok)
            if in_array is not None:
                in_array.append(s)
            else:
                stack.append(s)
            continue
        if tok == b"[":
            in_array = []
            continue
        if tok == b"]":
            stack.append(in_array or [])
            in_array = None
            continue
        if in_array is not None:
            try:  # a big negative kern inside TJ is a space between words
                if float(tok) < -200:
                    in_array.append(" ")
            except ValueError:
                pass
            continue
        op = tok.decode("latin-1")
        if op == "Tj" and stack and isinstance(stack[-1], str):
            out.append(stack[-1])
        elif op == "TJ" and stack and isinstance(stack[-1], list):
            out.append("".join(stack[-1]))  # type: ignore[arg-type]
        elif op in ("'", '"') and stack and isinstance(stack[-1], str):
            out.append("\n" + stack[-1])
        elif op in ("T*", "Td", "TD"):
            if op != "Td" or (len(stack) >= 1 and _num(stack[-1]) not in (0.0, None)):
                out.append("\n")
            elif out and not out[-1].endswith((" ", "\n")):
                out.append(" ")
        elif op == "ET":
            out.append("\n")
        if op.isalpha() or op in ("'", '"', "T*"):
            stack.clear()
        else:
            stack.append(op)
    return "".join(out)


def _num(v: object) -> float | None:
    try:
        return float(v)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
