"""Voice Cut: find where someone speaks in a clip and keep only those parts (plus a buffer), joined into one file.

A port of Brett's voicecut.py prototype (Dec 15 2026): Silero VAD (ONNX, CPU) over 16 kHz mono audio decoded by ffmpeg,
voice hits merged when closer than the merge gap, each hit widened by the buffer, the sections cut and joined with
ffmpeg. Needs numpy, onnxruntime and ffmpeg; no torch.

What it needs and the machine lacks it gets for itself, into the plugin's data folder (so removing the plugin removes
it): the model out of the silero-vad wheel, and ffmpeg out of the imageio-ffmpeg wheel (a static build), both with
`pip download`. Nothing is installed into the console's Python and no system package is needed.

Differences from the prototype, all for long clips on the VPS:
  - the audio is streamed from ffmpeg and scanned chunk by chunk (a one-hour clip never sits in memory whole), with a
    progress callback and a cancel check;
  - the voice probabilities are the expensive part and the plan (threshold, min hit, merge gap, buffer) is cheap, so
    `scan` and `plan` are separate: the preview re-plans instantly when a setting moves;
  - two Silero ONNX layouts are read: the silero-vad package's (`input`, `state`, `sr`) and the copy faster-whisper
    ships (`input` with the context in front, `h`, `c`), so the console works with the model it already has.

Pure functions (find_hits, merge, plan) need numpy only and are tested on their own.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any, Callable

SR = 16000
CHUNK = 512        # 32 ms at 16 kHz
CONTEXT = 64
STEP = CHUNK / SR  # seconds per probability

DEFAULTS = {"buffer": 10.0, "mergeGap": 10.0, "threshold": 0.4, "minHit": 0.2}
LIMITS = {"buffer": (0.0, 300.0), "mergeGap": (0.0, 600.0), "threshold": (0.05, 0.95), "minHit": (0.0, 10.0)}
MODEL_NAME = "silero_vad.onnx"
FFMPEG_NAME = "ffmpeg"

# The plugin's own tools folder (in its data folder): where Get what's missing puts ffmpeg. Set by the routes.
_tools_dir: Path | None = None


def use_tools_dir(p: Path | None) -> None:
    global _tools_dir
    _tools_dir = p


class VoiceCutError(Exception):
    """A plain-words failure the route turns into an HTTP error."""


class Cancelled(Exception):
    pass


# ── tools: ffmpeg, the model, numpy / onnxruntime ──────────────────────────────────────────────────────────────────

def ffmpeg() -> str | None:
    """AXF_FFMPEG, the machine's own ffmpeg, then the copy in the plugin's data folder."""
    found = os.environ.get("AXF_FFMPEG") or shutil.which("ffmpeg")
    if found:
        return found
    local = _tools_dir / FFMPEG_NAME if _tools_dir else None
    return str(local) if local and local.is_file() and os.access(local, os.X_OK) else None


def ffprobe() -> str | None:
    return os.environ.get("AXF_FFPROBE") or shutil.which("ffprobe")


def model_candidates(models_dir: Path) -> list[tuple[str, Path]]:
    """Where the model is looked for, first hit wins: AXF_VOICECUT_MODEL, the plugin's data folder (Get what's missing puts
    silero-vad's own copy there), next to this file, then the copy faster-whisper ships with the console."""
    out: list[tuple[str, Path]] = []
    env = os.environ.get("AXF_VOICECUT_MODEL")
    if env:
        out.append(("AXF_VOICECUT_MODEL", Path(env)))
    out.append(("data folder", models_dir / MODEL_NAME))
    out.append(("plugin folder", Path(__file__).resolve().parent / MODEL_NAME))
    try:
        import importlib.util
        spec = importlib.util.find_spec("faster_whisper")
        if spec and spec.origin:
            assets = Path(spec.origin).parent / "assets"
            for p in sorted(assets.glob("silero_vad*.onnx"), reverse=True):
                out.append(("faster-whisper", p))
    except Exception:  # noqa: BLE001 - optional fallback only
        pass
    return out


def find_model(models_dir: Path) -> tuple[str, Path] | None:
    for source, p in model_candidates(models_dir):
        if p.is_file():
            return source, p
    return None


def libs_missing() -> list[str]:
    missing = []
    for mod in ("numpy", "onnxruntime"):
        try:
            __import__(mod)
        except ImportError:
            missing.append(mod)
    return missing


def tools(models_dir: Path) -> dict[str, Any]:
    """What Voice Cut has and what it still needs, in plain words."""
    m = find_model(models_dir)
    missing = libs_missing()
    need = [f"python package {x}" for x in missing]
    if not ffmpeg():
        need.append("ffmpeg")
    if not m:
        need.append("the Silero VAD model")
    # what Get what's missing can bring by itself: the model and ffmpeg, never a Python package
    return {"ready": not need, "need": need, "canGet": bool(not missing and (not m or not ffmpeg())), "ffmpeg": ffmpeg(), "ffprobe": ffprobe(),
            "model": str(m[1]) if m else None, "modelSource": m[0] if m else None,
            "defaults": DEFAULTS, "limits": {k: list(v) for k, v in LIMITS.items()}}


def fetch_model(models_dir: Path, run: Callable[..., Any] = subprocess.run) -> Path:
    """`pip download --no-deps silero-vad`, then copy silero_vad/data/silero_vad.onnx into the data folder."""
    models_dir.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="voicecut-model-"))
    try:
        r = run([sys.executable, "-m", "pip", "download", "--no-deps", "--disable-pip-version-check", "-q", "silero-vad", "-d", str(tmp)],
                capture_output=True, timeout=300)
        if r.returncode != 0:
            raise VoiceCutError(f"pip download silero-vad failed: {(r.stderr or b'').decode(errors='replace')[-500:]}")
        wheels = list(tmp.glob("silero_vad-*.whl"))
        if not wheels:
            raise VoiceCutError("pip download silero-vad brought no wheel")
        with zipfile.ZipFile(wheels[0]) as z:
            try:
                data = z.read(f"silero_vad/data/{MODEL_NAME}")
            except KeyError:
                raise VoiceCutError(f"the silero-vad wheel has no silero_vad/data/{MODEL_NAME}") from None
        dst = models_dir / MODEL_NAME
        part = models_dir / f".{MODEL_NAME}.part"
        part.write_bytes(data)
        os.replace(part, dst)
        return dst
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def fetch_ffmpeg(tools_dir: Path, run: Callable[..., Any] = subprocess.run) -> Path:
    """`pip download --no-deps imageio-ffmpeg`, then copy the static ffmpeg it carries into the plugin's tools folder."""
    tools_dir.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="voicecut-ffmpeg-", dir=str(tools_dir)))
    try:
        r = run([sys.executable, "-m", "pip", "download", "--no-deps", "--only-binary", ":all:", "--disable-pip-version-check", "-q",
                 "imageio-ffmpeg", "-d", str(tmp)], capture_output=True, timeout=900)
        if r.returncode != 0:
            raise VoiceCutError(f"pip download imageio-ffmpeg failed: {(r.stderr or b'').decode(errors='replace')[-500:]}")
        wheels = list(tmp.glob("imageio_ffmpeg-*.whl"))
        if not wheels:
            raise VoiceCutError("pip download imageio-ffmpeg brought no wheel")
        part = tools_dir / f".{FFMPEG_NAME}.part"
        with zipfile.ZipFile(wheels[0]) as z:
            inside = [n for n in z.namelist() if n.startswith("imageio_ffmpeg/binaries/ffmpeg")]
            if not inside:
                raise VoiceCutError("the imageio-ffmpeg wheel for this machine carries no ffmpeg")
            with z.open(inside[0]) as src, open(part, "wb") as dst:
                shutil.copyfileobj(src, dst, 4 * 1024 * 1024)
        os.chmod(part, 0o755)
        dst_path = tools_dir / FFMPEG_NAME
        os.replace(part, dst_path)
        return dst_path
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _run(cmd: list[str]) -> bytes:
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0:
        raise VoiceCutError(f"{Path(cmd[0]).name} failed: {r.stderr.decode(errors='replace')[-1500:]}")
    return r.stdout


def _need_ffmpeg() -> str:
    f = ffmpeg()
    if not f:
        raise VoiceCutError("ffmpeg is not installed on the console server")
    return f


# ── probe ──────────────────────────────────────────────────────────────────────────────────────────────────────────

_DUR = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")


def probe(path: Path) -> tuple[float, bool]:
    """(duration in seconds, has a real video stream). Cover art in an audio file (attached_pic) is not video."""
    fp = ffprobe()
    if fp:
        info = json.loads(_run([fp, "-v", "error", "-show_entries", "format=duration:stream=codec_type:stream_disposition=attached_pic",
                                "-of", "json", str(path)]))
        dur = float(info.get("format", {}).get("duration") or 0.0)
        video = any(s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic") for s in info.get("streams", []))
        return dur, video
    # no ffprobe: read what ffmpeg -i prints
    r = subprocess.run([_need_ffmpeg(), "-hide_banner", "-i", str(path)], capture_output=True)
    text = r.stderr.decode(errors="replace")
    m = _DUR.search(text)
    dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else 0.0
    video = any("Video:" in line and "attached pic" not in line for line in text.splitlines())
    if "Audio:" not in text and not video:
        raise VoiceCutError(f"ffmpeg can't read {path.name}: {text.strip().splitlines()[-1] if text.strip() else 'no streams'}")
    return dur, video


# ── voice probabilities (the slow part) ────────────────────────────────────────────────────────────────────────────

class _Vad:
    """One Silero ONNX session, either layout, fed 512-sample chunks with the 64-sample context in front."""

    def __init__(self, model: Path):
        import numpy as np
        import onnxruntime as ort
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        self.np = np
        self.sess = ort.InferenceSession(str(model), sess_options=opts, providers=["CPUExecutionProvider"])
        names = {i.name for i in self.sess.get_inputs()}
        self.hc = {"h", "c"} <= names
        if not self.hc and not {"input", "state", "sr"} <= names:
            raise VoiceCutError(f"{model.name} is not a Silero VAD model (inputs {sorted(names)})")
        self.reset()

    def reset(self) -> None:
        np = self.np
        self.ctx = np.zeros((1, CONTEXT), dtype=np.float32)
        if self.hc:
            self.h = np.zeros((1, 1, 128), dtype=np.float32)
            self.c = np.zeros((1, 1, 128), dtype=np.float32)
        else:
            self.state = np.zeros((2, 1, 128), dtype=np.float32)
            self.sr = np.array(SR, dtype=np.int64)

    def __call__(self, chunk) -> float:
        np = self.np
        x = np.concatenate([self.ctx, chunk[None, :]], axis=1)
        if self.hc:
            out, self.h, self.c = self.sess.run(None, {"input": x, "h": self.h, "c": self.c})
        else:
            out, self.state = self.sess.run(None, {"input": x, "state": self.state, "sr": self.sr})
        self.ctx = x[:, -CONTEXT:]
        return float(np.asarray(out).reshape(-1)[0])


def voice_probs(path: Path, model: Path, duration: float = 0.0,
                progress: Callable[[float], None] | None = None, cancelled: Callable[[], bool] | None = None):
    """The voice probability of every 32 ms of the clip's audio (mono, 16 kHz), streamed from ffmpeg."""
    import numpy as np
    vad = _Vad(model)
    expected = max(1, int(duration * SR / CHUNK)) if duration > 0 else 0
    err = tempfile.TemporaryFile()
    proc = subprocess.Popen([_need_ffmpeg(), "-v", "error", "-nostdin", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR), "-f", "s16le", "-"],
                            stdout=subprocess.PIPE, stderr=err)
    probs: list[float] = []
    leftover = b""
    block = CHUNK * 2 * 256  # 256 chunks (about 8 s of audio) per read
    try:
        assert proc.stdout is not None
        while True:
            raw = proc.stdout.read(block)
            if not raw:
                break
            raw = leftover + raw
            usable = len(raw) - len(raw) % (CHUNK * 2)
            leftover = raw[usable:]
            audio = np.frombuffer(raw[:usable], dtype=np.int16).astype(np.float32) / 32768.0
            for i in range(len(audio) // CHUNK):
                probs.append(vad(audio[i * CHUNK:(i + 1) * CHUNK]))
            if cancelled and cancelled():
                raise Cancelled()
            if progress and expected:
                progress(min(0.999, len(probs) / expected))
        rc = proc.wait()
        if rc != 0:
            err.seek(0)
            raise VoiceCutError(f"ffmpeg could not read the audio: {err.read().decode(errors='replace')[-1500:]}")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        err.close()
    if not probs:
        raise VoiceCutError("the clip has no audio")
    return np.asarray(probs, dtype=np.float32)


# ── the plan (cheap, pure) ─────────────────────────────────────────────────────────────────────────────────────────

def find_hits(probs, threshold: float, min_hit: float, step: float = STEP) -> list[tuple[float, float]]:
    """Runs of chunks at or over the threshold, as (start, end) seconds, dropping runs shorter than min_hit."""
    hits, start = [], None
    for i, p in enumerate(probs):
        if p >= threshold and start is None:
            start = i
        elif p < threshold and start is not None:
            hits.append((start * step, i * step))
            start = None
    if start is not None:
        hits.append((start * step, len(probs) * step))
    return [h for h in hits if h[1] - h[0] >= min_hit]


def merge(segs, gap: float) -> list[list[float]]:
    """Sections closer than gap become one (they must be sorted by start)."""
    out: list[list[float]] = []
    for s, e in segs:
        if out and s - out[-1][1] < gap:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return out


def clean_options(body: dict[str, Any]) -> dict[str, float]:
    """buffer / mergeGap / threshold / minHit from a request, defaults filled in, refused when out of range."""
    out = {}
    for k, d in DEFAULTS.items():
        v = body.get(k, d)
        if v is None:
            v = d
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise VoiceCutError(f"{k} must be a number")
        lo, hi = LIMITS[k]
        if not lo <= float(v) <= hi:
            raise VoiceCutError(f"{k} must be between {lo:g} and {hi:g}")
        out[k] = float(v)
    return out


def plan(probs, duration: float, opts: dict[str, float]) -> dict[str, Any]:
    """The prototype's pipeline: hits → merged by the gap → widened by the buffer → overlaps joined."""
    dur = duration if duration > 0 else len(probs) * STEP
    # two numbers a caller may add (Voice Cut's dialog): minSilence, a pause shorter than this is not a pause (the
    # speech on both sides is one hit), and bufferAfter, a buffer after the speech that differs from the one before
    quiet = float(opts.get("minSilence") or 0.0)
    after = opts.get("bufferAfter")
    after = opts["buffer"] if after is None else float(after)
    runs = find_hits(probs, opts["threshold"], 0.0 if quiet > 0 else opts["minHit"])
    if quiet > 0:
        runs = [(s, e) for s, e in merge(runs, quiet) if e - s >= opts["minHit"]]
    hits = merge(runs, opts["mergeGap"])
    segs = merge([[max(0.0, s - opts["buffer"]), min(dur, e + after)] for s, e in hits], 0.0)
    segs = [[round(s, 3), round(e, 3)] for s, e in segs if e > s]
    kept = sum(e - s for s, e in segs)
    return {"duration": round(dur, 3), "hits": [[round(s, 3), round(e, 3)] for s, e in hits], "segments": segs,
            "kept": round(kept, 3), "cut": round(max(0.0, dur - kept), 3), "options": opts}


# ── cut and join ───────────────────────────────────────────────────────────────────────────────────────────────────

def output_name(name: str, has_video: bool, taken: Callable[[str], bool]) -> str:
    """<stem>_cut.mp4 (video) or .m4a (audio), with (2), (3)… when that name is taken."""
    stem = name.rsplit(".", 1)[0] if "." in name.strip(".") else name
    ext = ".mp4" if has_video else ".m4a"
    cand = f"{stem}_cut{ext}"
    n = 2
    while taken(cand):
        cand = f"{stem}_cut ({n}){ext}"
        n += 1
    return cand


def part_fades(i: int, count: int, length: float, sound: dict[str, Any] | None) -> str:
    """The fades of one kept part, as an ffmpeg audio filter ('' when it has none): fadeIn at its start and fadeOut
    at its end, and at a join half the crossfade on each side (the sound dips out of one part and into the next)."""
    sound = sound or {}
    half = float(sound.get("crossfade") or 0.0) / 2
    fin = min(length / 2, max(float(sound.get("fadeIn") or 0.0), half if i > 0 else 0.0))
    fout = min(length / 2, max(float(sound.get("fadeOut") or 0.0), half if i < count - 1 else 0.0))
    parts = ([f"afade=t=in:st=0:d={fin:.3f}"] if fin > 0 else []) + ([f"afade=t=out:st={max(0.0, length - fout):.3f}:d={fout:.3f}"] if fout > 0 else [])
    return ",".join(parts)


def cut_and_join(src: Path, segs: list[list[float]], out: Path, has_video: bool, work: Path,
                 progress: Callable[[float], None] | None = None, cancelled: Callable[[], bool] | None = None,
                 sound: dict[str, Any] | None = None) -> Path:
    """Each section re-encoded on its own (exact cuts, matching streams), then joined without re-encoding.
    sound: { fadeIn, fadeOut, crossfade (seconds), crf, bitrate } for a caller that sets them (none: the cut as it
    always was)."""
    f = _need_ffmpeg()
    crf, bitrate = str((sound or {}).get("crf") or 20), str((sound or {}).get("bitrate") or "192k")
    tmp = Path(tempfile.mkdtemp(prefix="voicecut_", dir=str(work)))
    try:
        parts = []
        total = sum(e - s for s, e in segs) or 1.0
        done = 0.0
        for i, (s, e) in enumerate(segs):
            if cancelled and cancelled():
                raise Cancelled()
            part = tmp / f"part{i:04d}{'.mp4' if has_video else '.m4a'}"
            cmd = [f, "-v", "error", "-nostdin", "-y", "-ss", f"{s:.3f}", "-i", str(src), "-t", f"{e - s:.3f}"]
            cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-pix_fmt", "yuv420p"] if has_video else ["-vn"]
            fades = part_fades(i, len(segs), e - s, sound)
            cmd += ["-af", fades] if fades else []
            cmd += ["-c:a", "aac", "-b:a", bitrate, "-ar", "48000", str(part)]
            _run(cmd)
            parts.append(part)
            done += e - s
            if progress:
                progress(min(0.98, done / total))
        lst = tmp / "list.txt"
        lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
        joined = tmp / f"joined{out.suffix}"
        _run([f, "-v", "error", "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", "-movflags", "+faststart", str(joined)])
        if cancelled and cancelled():
            raise Cancelled()
        shutil.move(str(joined), str(out))
        return out
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
