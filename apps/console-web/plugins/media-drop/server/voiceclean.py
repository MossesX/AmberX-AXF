"""Voice Clean: take the voice out of a clip's music and noise, clean and boost it, and say what was said.

The pipeline Claude ran by hand on Dec 19 2026, kept as a tool of Media Drop (Brett: "can we use the code that you're
using to do this and just save it? Then make it in there as a tool."). The steps and their numbers are the ones of
that run (PIPELINE below holds every number). Every one that matters to the ear is a setting of the tool, adjustable
before a run (SETTINGS below) and kept under a name as a preset:

  1. ffmpeg -i in.mp4 -vn -ac 2 -ar 44100 audio.wav
  2. python -m demucs --two-stems=vocals -n htdemucs -o sep audio.wav            (the voice apart from the music, CPU)
  3. ffmpeg -i sep/htdemucs/audio/vocals.wav
         -af "highpass=f=80,lowpass=f=8000,afftdn=nf=-25,dynaudnorm=f=150:g=15,volume=2" voice_clean.wav
  4. ffmpeg -i in.mp4 -i voice_clean.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 192k -shortest video_voice_only.mp4
  5. transcribe.py: faster-whisper 'small', cpu int8, beam 5, VAD filter; `[mm:ss.ss - mm:ss.ss] text`, with
     `[unclear]` on a line whisper was not sure of (avg_logprob under -1.0)                              (optional)
  6. the parts with no voice cut out: Voice Cut (server/voicecut.py: Silero VAD, threshold / buffer / merge gap)
     listens to voice_clean.wav and cuts the voice-only video (or the voice itself, for a recording)     (optional)

What it makes lands next to the clip, and the clip is kept:
  <name>_voice.wav          the clean voice
  <name>_voice_only.mp4     the video with only the clean voice as its sound (a clip with video)
  <name>_voice_cut.mp4      the same with the silent parts cut out (.m4a for a recording)                (when asked)
  <name>_transcript.txt     what was said, with times                                                    (when asked)

What it needs it gets for itself, the first time, into the plugin's data folder (so removing the plugin removes it):
ffmpeg the way Voice Cut gets it (a static build, data/tools), and its own Python, a venv at data/voiceclean/venv
with torch and torchaudio 2.5.1 (CPU wheels), demucs 4.0.1, faster-whisper and soundfile. Nothing is ever installed
into the console's Python: demucs and whisper run as programs of that venv. The demucs and whisper models are kept in
data/voiceclean/models. install.mjs starts the same setup on the console (`python voiceclean.py setup --data <dir>`),
and a first run that finds something missing gets it before it starts.

Its settings (the tool's: the Configure Voice Cut dialog, the commands and the axHub service; left alone, a run is the
Dec 19 one). settings_spec() declares every one with its limits; in short:
  music removal    separator (the demucs model), musicRemoval (0 to 100 %), passes (1 to 3), keepMusic + keepMusicAmount
                   (a little of the music left under the speech)
  voice detection  threshold, minSpeech, minSilence, buffer (before, and after too unless bufferSplit says otherwise:
                   then bufferAfter), mergeGap, fadeIn, fadeOut, crossfade; sections: the kept parts given by hand
                   ("12.5-40,55-80", seconds of the clip), used instead of listening
  cleanup          gate + gateThreshold + gateRelease, denoise (afftdn's nr; 0 = off), dereverb, deEss, hum (50 / 60 Hz),
                   lowCut / highCut (the speech band, Hz)
  voice level      boost, compressor, loudness (even = dynaudnorm, the Dec 19 way; off; quiet -23, podcast -16, loud -14
                   LUFS; target = loudnessTarget), limiter + limiterCeiling
  range            rangeStart / rangeEnd, seconds (0 and 0: the whole clip)
  output           cutGaps (also a version without the parts with no voice), outVoice, outVideo, keepVideo, audioFormat,
                   audioQuality, videoQuality, namePattern ({name} {kind} {preset} {date}), transcribe + model
  preset           start from a saved preset: every setting left at its default takes the preset's value
  savePreset       a name: this run's settings are kept under it as a preset

Presets are one small document, voiceclean/presets.json in the plugin's data folder, written through the console's
data layer (data-store@1), so removing the plugin removes them. One of them can be the default: the tool's settings
then start from it (Reset to default goes back to it, and a run that says nothing runs it).
  GET    voiceclean/presets          the presets, the settings and their defaults
  POST   voiceclean/presets          keep settings under a name        { name, settings? }
  DELETE voiceclean/presets          drop a preset                     name
  POST   voiceclean/presets/rename   give a preset another name        { name, to }
  POST   voiceclean/presets/default  make a preset the default         { name }   (no name: no default)

What the Configure Voice Cut dialog shows before a run (nothing is saved next to the clip by any of these):
  POST   voiceclean/wave             the clip's loudness over time     { folder, name, bins? }
  POST   voiceclean/plan             the parts a run would keep        { folder, name, settings? }   (after voicecut/scan)
  POST   voiceclean/preview          job: 30 seconds of the result     { folder, name, settings?, start? }
  GET    voiceclean/preview/{id}     where that job stands
  GET    voiceclean/preview/{id}/audio   the 30 seconds, to play
  DELETE voiceclean/preview/{id}     stop it

By hand, with any Python 3 (the standard library is all this file needs):
    python voiceclean.py status --data <data folder>
    python voiceclean.py setup  --data <data folder>
    python voiceclean.py run <clip> --data <data folder> [--out <folder>] [--no-transcript] [--cut-gaps]
                             [--preset <name>] [--set key=value ...]

  AXF_VOICECLEAN_PYTHON   a Python that already has demucs and faster-whisper (used instead of the venv)
"""
from __future__ import annotations

import collections
import fcntl
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable

try:
    from . import voicecut as vc
except ImportError:  # run as a program (install.mjs, by hand): voicecut.py sits next to this file
    import importlib
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    vc = importlib.import_module("voicecut")

try:
    from fastapi import Request
except ImportError:  # by hand, with a Python that has no console in it: the routes are never mounted there
    Request = Any  # type: ignore[assignment,misc]

# Every number of the Dec 19 run, in one place.
PIPELINE: dict[str, Any] = {
    "sampleRate": 44100, "channels": 2,                              # step 1
    "separator": "htdemucs", "stem": "vocals",                       # step 2
    "musicRemoval": 100,                                             #         % of the music taken out (100 = the voice alone)
    "highpass": 80, "lowpass": 8000, "denoise": -25,                 # step 3: Hz, Hz, dB (afftdn noise floor)
    "denoiseAmount": 12,                                             #         dB taken off (afftdn nr; 12 is ffmpeg's own, so the run's)
    "loudness": "even",                                              #         even = dynaudnorm (the run's), off, or a loudnorm target
    "normFrame": 150, "normGauss": 15, "volume": 2,                  #         dynaudnorm frame (ms) and window, boost
    "audioBitrate": "192k",                                          # step 4
    "whisperModel": "small", "whisperDevice": "cpu", "whisperCompute": "int8",   # step 5
    "beam": 5, "vad": True, "unclearBelow": -1.0,
    "transcribe": True, "cutGaps": False,                            # what a run makes besides the clean voice
    "cut": dict(vc.DEFAULTS),                                        # step 6: Voice Cut's own numbers
    # What the dialog adds. Left alone, each of these changes nothing of the Dec 19 run.
    "passes": 1, "musicBed": 0,                                      # demucs runs, % of the music left under the speech
    "minSilence": 0.0, "bufferAfter": None,                          # s; None = the buffer after is the one before
    "fadeIn": 0.0, "fadeOut": 0.0, "crossfade": 0.0,                 # s, on the kept parts
    "gate": None, "gateRelease": 250,                                # dB (None = no gate), ms
    "dereverb": 0, "deess": 0, "hum": "off", "compressor": "off",    # %, %, mains hum, how hard the voice is squeezed
    "loudnessTarget": -16.0, "limiter": None,                        # LUFS (loudness = target), dB ceiling (None = none)
    "rangeStart": 0.0, "rangeEnd": 0.0,                              # s of the clip; 0 and 0 = all of it
    "outVoice": True, "outVideo": True, "keepVideo": True,           # which files a run makes
    "audioFormat": "wav", "videoQuality": "medium", "namePattern": "{name}_{kind}",
    "sections": "",                                                  # the kept parts by hand: "12.5-40,55-80"
}

# What a run may be given besides the Dec 19 numbers, and how far each goes.
LOUDNESS: dict[str, tuple[str, float | None]] = {   # value: (label, loudnorm target in LUFS or None)
    "even": ("Evened out", None), "off": ("Left as it is", None),
    "quiet": ("Quiet (-23 LUFS)", -23.0), "podcast": ("Podcast (-16 LUFS)", -16.0), "loud": ("Loud (-14 LUFS)", -14.0),
    "target": ("A target of my own", None),
}
SEPARATORS: dict[str, str] = {"htdemucs": "Standard (htdemucs)", "htdemucs_ft": "Fine-tuned (htdemucs_ft, four times slower)", "mdx_extra": "MDX (mdx_extra)"}
COMPRESSORS: dict[str, tuple[str, str | None]] = {   # value: (label, acompressor's options)
    "off": ("Off", None), "light": ("Light", "threshold=-18dB:ratio=2:attack=20:release=250:makeup=1"),
    "medium": ("Medium", "threshold=-20dB:ratio=4:attack=10:release=200:makeup=2"),
    "heavy": ("Heavy", "threshold=-24dB:ratio=8:attack=5:release=150:makeup=3"),
}
HUMS: dict[str, str] = {"off": "Off", "50": "50 Hz (Europe)", "60": "60 Hz (America)"}
AUDIO_FORMATS: dict[str, tuple[str, list[str]]] = {   # ending: (label, ffmpeg's codec arguments; {b} is the bitrate)
    "wav": ("WAV (nothing lost)", []), "flac": ("FLAC (nothing lost, smaller)", ["-c:a", "flac"]),
    "mp3": ("MP3", ["-c:a", "libmp3lame", "-b:a", "{b}"]), "m4a": ("M4A (AAC)", ["-c:a", "aac", "-b:a", "{b}"]),
}
BITRATES = ("128k", "192k", "256k", "320k")
VIDEO_QUALITY: dict[str, tuple[str, int]] = {"high": ("High (bigger file)", 18), "medium": ("Medium", 20), "small": ("Small file", 26)}   # x264 crf
NAME_TOKENS = ("name", "kind", "preset", "date")
KIND_WORDS = {"voice": "voice", "video": "voice_only", "cut": "voice_cut", "transcript": "transcript"}
PREVIEW_SECONDS = 30.0
WHISPER_MODELS: dict[str, str] = {"tiny": "Tiny (fastest)", "base": "Base", "small": "Small", "medium": "Medium",
                                  "large-v3": "Large (slowest, most exact)"}
RANGES: dict[str, tuple[float, float]] = {
    "musicRemoval": (0, 100), "highpass": (20, 500), "lowpass": (2000, 16000), "denoiseAmount": (0, 40), "volume": (0.5, 6),
    "passes": (1, 3), "musicBed": (0, 100), "minSilence": (0, 10), "bufferAfter": (0, 300), "fadeIn": (0, 5), "fadeOut": (0, 5),
    "crossfade": (0, 5), "gate": (-80, -20), "gateRelease": (10, 2000), "dereverb": (0, 100), "deess": (0, 100),
    "loudnessTarget": (-30, -8), "limiter": (-6, 0), "rangeStart": (0, 86400), "rangeEnd": (0, 86400),
}
OPTIONAL = ("bufferAfter", "gate", "limiter")   # None = off
CHOICES: dict[str, tuple[str, ...]] = {"loudness": tuple(LOUDNESS), "whisperModel": tuple(WHISPER_MODELS), "separator": tuple(SEPARATORS),
                                       "hum": tuple(HUMS), "compressor": tuple(COMPRESSORS), "audioFormat": tuple(AUDIO_FORMATS),
                                       "audioBitrate": BITRATES, "videoQuality": tuple(VIDEO_QUALITY)}
FLAGS = ("transcribe", "cutGaps", "vad", "outVoice", "outVideo", "keepVideo")
AFFTDN_NR = 12.0   # ffmpeg's own noise reduction, which the Dec 19 command left unsaid

# The venv: what the Dec 19 run installed. torch and torchaudio come from PyTorch's CPU index, the rest from PyPI.
TORCH = ("torch==2.5.1", "torchaudio==2.5.1")
TORCH_INDEX = "https://download.pytorch.org/whl/cpu"
PACKAGES = ("demucs==4.0.1", "faster-whisper==1.2.1", "soundfile==0.14.0")
IMPORTS = "import torch, torchaudio, demucs, faster_whisper, soundfile"
MARKER = ".axf-voiceclean"
SIZE_NOTE = "about 2 GB, a few minutes"

_PCT = re.compile(r"(\d{1,3})%\|")
_PROGRESS = re.compile(r"^progress ([0-9.]+) ([0-9.]+)$")


class VoiceCleanError(Exception):
    """A plain-words failure. status: what a route answers with (400 a bad setting or name, 404 no such preset)."""

    def __init__(self, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.status = status


Cancelled = vc.Cancelled


# ── where things are ────────────────────────────────────────────────────────────────────────────────────────────────

def home(data: Path) -> Path:
    return Path(data) / "voiceclean"


def _stamp() -> str:
    return "\n".join((*TORCH, *PACKAGES))


def python(data: Path) -> str | None:
    """Voice Clean's Python: AXF_VOICECLEAN_PYTHON, else the venv in the data folder once its setup finished."""
    env = os.environ.get("AXF_VOICECLEAN_PYTHON")
    if env:
        return env if Path(env).is_file() else None
    venv = home(data) / "venv"
    py = venv / "bin" / "python"
    try:
        done = (venv / MARKER).read_text(encoding="utf-8").strip() == _stamp()
    except OSError:
        done = False
    return str(py) if done and py.is_file() else None


def _env(data: Path) -> dict[str, str]:
    """The surroundings of a venv program: its models in the data folder, the plugin's ffmpeg findable, nothing of the
    console's Python leaking in."""
    models = home(data) / "models"
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV")}
    env.update(TORCH_HOME=str(models / "torch"), HF_HOME=str(models / "huggingface"), PYTHONNOUSERSITE="1", PYTHONUNBUFFERED="1",
               PATH=f"{Path(data) / 'tools'}{os.pathsep}{env.get('PATH', '')}")
    return env


def _whisper_dir(data: Path) -> Path:
    return home(data) / "models" / "whisper"


def _models_marker(data: Path) -> Path:
    return home(data) / "models" / MARKER


def _models_stamp(p: dict[str, Any] = PIPELINE) -> str:
    return f"{p['separator']}\n{p['whisperModel']}"


def status(data: Path) -> dict[str, Any]:
    """What Voice Clean has and what it still needs, in plain words."""
    vc.use_tools_dir(Path(data) / "tools")
    py, ff = python(data), vc.ffmpeg()
    need = []
    if not ff:
        need.append("ffmpeg")
    if not py:
        need.append(f"its voice tools (demucs and faster-whisper, {SIZE_NOTE})")
    try:
        models = _models_marker(data).read_text(encoding="utf-8").strip() == _models_stamp()
    except OSError:
        models = False
    with _setup_guard:
        setup_now = dict(_setup)
    return {"ready": not need, "need": need, "canGet": bool(need), "ffmpeg": ff, "python": py, "models": models,
            "home": str(home(data)), "packages": [*TORCH, *PACKAGES], "pipeline": PIPELINE, "setup": setup_now}


# ── running programs ────────────────────────────────────────────────────────────────────────────────────────────────

def _spawn(cmd: list[str], *, env: dict[str, str] | None = None, on_line: Callable[[str], None] | None = None,
           cancelled: Callable[[], bool] | None = None, what: str = "") -> None:
    """Run a program to its end, reading what it prints line by line (a progress bar's \\r counts as a line end).
    Stops it, and everything it started, when cancelled() turns true. A failure says the program's last lines."""
    proc = subprocess.Popen([str(c) for c in cmd], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            env=env, start_new_session=True)
    assert proc.stdout is not None
    fd = proc.stdout.fileno()
    tail: collections.deque[str] = collections.deque(maxlen=12)
    buf = b""
    try:
        while True:
            if cancelled and cancelled():
                raise Cancelled()
            ready, _, _ = select.select([fd], [], [], 0.25)
            if not ready:
                continue
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            *lines, buf = re.split(rb"[\r\n]", buf + chunk)
            for raw in lines:
                text = raw.decode(errors="replace").strip()
                if not text:
                    continue
                if not _PCT.search(text) and not _PROGRESS.match(text):
                    tail.append(text)
                if on_line:
                    on_line(text)
        rc = proc.wait()
    finally:
        if proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                proc.kill()
            proc.wait()
        proc.stdout.close()
    if buf.strip():
        tail.append(buf.decode(errors="replace").strip())
    if rc != 0:
        raise VoiceCleanError(f"{what or Path(str(cmd[0])).name} failed: {' | '.join(tail)[-1500:] or f'exit code {rc}'}")


# ── setup: ffmpeg, the venv, the models ─────────────────────────────────────────────────────────────────────────────

_setup: dict[str, Any] = {"running": False, "step": "", "message": "", "error": "", "got": [], "finished": 0}
_setup_guard = threading.Lock()


def setup(data: Path, say: Callable[[str, str], None] = lambda step, message: None,
          cancelled: Callable[[], bool] | None = None, models: bool = True) -> list[str]:
    """Get what Voice Clean is missing into the data folder: ffmpeg, the venv with its packages, the models.
    Answers what it got (nothing when all was there). One setup at a time, across programs (a lock file)."""
    data = Path(data)
    h = home(data)
    h.mkdir(parents=True, exist_ok=True)
    vc.use_tools_dir(data / "tools")
    got: list[str] = []
    with open(h / ".setup.lock", "w") as lock:  # noqa: PTH123 - held open for the lock
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                say("waiting", "Another setup is running: waiting for it")
                if cancelled and cancelled():
                    raise Cancelled()
                time.sleep(1.0)
        if not python(data):
            if os.environ.get("AXF_VOICECLEAN_PYTHON"):
                raise VoiceCleanError(f"AXF_VOICECLEAN_PYTHON names {os.environ['AXF_VOICECLEAN_PYTHON']}, which is not there")
            venv = h / "venv"
            shutil.rmtree(venv, ignore_errors=True)  # one that never finished
            py = venv / "bin" / "python"
            pip = [py, "-m", "pip", "install", "--disable-pip-version-check", "--no-cache-dir", "--progress-bar", "off"]
            env = _env(data)
            say("venv", "Making Voice Clean's own Python")
            _spawn([sys.executable, "-m", "venv", venv], cancelled=cancelled, what="python -m venv")
            say("torch", "Getting torch and torchaudio (CPU)")
            _spawn([*pip, *TORCH, "--index-url", TORCH_INDEX], env=env, cancelled=cancelled, what="pip install torch")
            say("packages", "Getting demucs and faster-whisper")
            _spawn([*pip, *PACKAGES], env=env, cancelled=cancelled, what="pip install demucs faster-whisper")
            _spawn([py, "-c", IMPORTS], env=env, cancelled=cancelled, what="the check of the voice tools")
            (venv / MARKER).write_text(_stamp() + "\n", encoding="utf-8")
            got.append("the voice tools")
        if not vc.ffmpeg():
            # Voice Cut's way (the static build in the imageio-ffmpeg wheel), downloaded with Voice Clean's own pip:
            # the Python running this may have none.
            say("ffmpeg", "Getting ffmpeg")
            own = python(data)
            try:
                vc.fetch_ffmpeg(data / "tools", run=lambda cmd, **kw: subprocess.run([own, *cmd[1:]], **kw))
            except vc.VoiceCutError as e:
                raise VoiceCleanError(str(e)) from None
            got.append("ffmpeg")
        if models and not _models_marker(data).is_file():
            py, env = python(data), _env(data)
            say("models", "Getting the demucs and whisper models")
            _spawn([py, "-c", f"from demucs.pretrained import get_model; get_model({PIPELINE['separator']!r})"],
                   env=env, cancelled=cancelled, what="the demucs model download")
            _spawn([py, Path(__file__).with_name("transcribe.py"), "--fetch-only", "--model", PIPELINE["whisperModel"],
                    "--device", PIPELINE["whisperDevice"], "--compute", PIPELINE["whisperCompute"], "--models", _whisper_dir(data)],
                   env=env, cancelled=cancelled, what="the whisper model download")
            _models_marker(data).write_text(_models_stamp() + "\n", encoding="utf-8")
            got.append("the models")
    return got


def start_setup(data: Path, log: Callable[[str], None] = lambda text: None) -> dict[str, Any]:
    """Start the setup in the background (it takes minutes); status() says where it stands. One at a time."""
    with _setup_guard:
        if _setup["running"]:
            return dict(_setup)
        _setup.update(running=True, step="starting", message="Starting", error="", got=[], finished=0)

    def say(step: str, message: str) -> None:
        with _setup_guard:
            _setup.update(step=step, message=message)

    def work() -> None:
        try:
            got = setup(data, say)
            with _setup_guard:
                _setup.update(running=False, step="done", got=got, finished=int(time.time()),
                              message=f"Got {' and '.join(got)}" if got else "Everything was already here")
            if got:
                log(f"voice clean: got {' and '.join(got)}")
        except Exception as e:  # noqa: BLE001 - the status says what broke
            said = str(e) if isinstance(e, VoiceCleanError) else f"{type(e).__name__}: {e}"
            with _setup_guard:
                _setup.update(running=False, step="error", message=said, error=said, finished=int(time.time()))
            log(f"voice clean: setup failed: {said}")

    threading.Thread(target=work, name="voiceclean-setup", daemon=True).start()
    with _setup_guard:
        return dict(_setup)


# ── the pipeline ────────────────────────────────────────────────────────────────────────────────────────────────────

def parse_sections(raw: Any) -> list[list[float]]:
    """The kept parts given by hand, "12.5-40,55-80" (seconds of the clip), as [[start, end], ...] in order. '' = none."""
    out: list[list[float]] = []
    for piece in re.split(r"[,;\s]+", str(raw or "").strip()):
        if not piece:
            continue
        m = re.fullmatch(r"(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)", piece)
        if not m or float(m.group(2)) <= float(m.group(1)):
            raise VoiceCleanError(f'The kept parts are written start-end in seconds, with commas between: "12.5-40,55-80". "{piece}" is not one.', 400)
        out.append([float(m.group(1)), float(m.group(2))])
    return [[round(a, 3), round(b, 3)] for a, b in vc.merge(sorted(out), 0.0)]


def name_pattern(raw: Any) -> str:
    """A file name pattern, checked: plain text with {name} {kind} {preset} {date}; {kind} is added when it is not
    there (the files of one run must differ)."""
    pattern = re.sub(r"\s+", " ", str(raw or "")).strip() or PIPELINE["namePattern"]
    unknown = [t for t in re.findall(r"\{([^{}]*)\}", pattern) if t not in NAME_TOKENS]
    if unknown or re.search(r"[/\\:*?\"<>|\x00-\x1f]", pattern) or "{" in re.sub(r"\{[a-z]+\}", "", pattern) or len(pattern) > 80 or pattern.startswith("."):
        raise VoiceCleanError("The file name pattern is plain text with {name}, {kind}, {preset} and {date}, at most 80 letters, "
                              + (f"not {{{unknown[0]}}}." if unknown else "with no slash, colon or other sign a file name can't hold."), 400)
    return pattern if "{kind}" in pattern else f"{pattern}_{{kind}}"


def options(given: dict[str, Any] | None = None) -> dict[str, Any]:
    """The numbers of one run: PIPELINE with what the caller gave on top (cut: Voice Cut's numbers, checked by it)."""
    given = dict(given or {})
    unknown = sorted(set(given) - set(PIPELINE))
    if unknown:
        raise VoiceCleanError(f"Voice Clean has no option {', '.join(unknown)}.")
    out = {**PIPELINE, **{k: v for k, v in given.items() if v is not None and k != "cut"}}
    for k, (lo, hi) in RANGES.items():
        v = out[k]
        if v is None and k in OPTIONAL:
            continue
        if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or not lo <= v <= hi:
            raise VoiceCleanError(f"{k} must be a number between {lo:g} and {hi:g}")
    for k, allowed in CHOICES.items():
        if out[k] not in allowed:
            raise VoiceCleanError(f"{k} is one of: {', '.join(allowed)}")
    for k in FLAGS:
        if not isinstance(out[k], bool):
            raise VoiceCleanError(f"{k} is true or false")
    if out["rangeEnd"] and out["rangeEnd"] <= out["rangeStart"]:
        raise VoiceCleanError("The range ends after it starts (an end of 0 means the end of the clip).", 400)
    out["passes"] = int(out["passes"])
    out["namePattern"] = name_pattern(out["namePattern"])
    out["sections"] = ",".join(f"{a:g}-{b:g}" for a, b in parse_sections(out["sections"]))
    try:
        out["cut"] = vc.clean_options({**PIPELINE["cut"], **(given.get("cut") or {})})
    except vc.VoiceCutError as e:
        raise VoiceCleanError(str(e)) from None
    return out


def lufs(o: dict[str, Any]) -> float | None:
    """The loudness a run brings the voice to (loudnorm), or None when it does not."""
    return float(o["loudnessTarget"]) if o["loudness"] == "target" else LOUDNESS[o["loudness"]][1]


def cut_options(o: dict[str, Any]) -> dict[str, Any]:
    """Voice Cut's numbers for a run: its own four, with the pause that is not one and the buffer after."""
    return {**o["cut"], "minSilence": o["minSilence"], "bufferAfter": o["bufferAfter"]}


def voice_filter(o: dict[str, Any] = PIPELINE) -> str:
    """Step 3's ffmpeg filter: hum, rumble and hiss off, the noise floor down, the gaps gated, the room's tail and the
    sharp s sounds tamed, squeezed, the level evened out (or brought to a loudness), then louder and held under a
    ceiling. Each part is there only when its setting asks for it: with the Dec 19 numbers it is that run's filter,
    letter for letter."""
    parts = []
    if o["hum"] != "off":
        parts += [f"bandreject=f={int(o['hum']) * k}:width_type=q:w=20" for k in (1, 2, 3)]   # the hum and its first overtones
    parts += [f"highpass=f={o['highpass']:g}", f"lowpass=f={o['lowpass']:g}"]
    if o["denoiseAmount"] > 0:
        nr = "" if o["denoiseAmount"] == AFFTDN_NR else f"nr={o['denoiseAmount']:g}:"
        parts.append(f"afftdn={nr}nf={o['denoise']:g}")
    if o["gate"] is not None:
        parts.append(f"agate=threshold={o['gate']:g}dB:ratio=4:attack=10:release={o['gateRelease']:g}")
    if o["dereverb"] > 0:   # a downward expander: what is quiet (the room ringing on between words) is pushed further down
        k = o["dereverb"] / 100
        parts.append(f"compand=attacks=0.01:decays=0.25:points=-90/-{90 + 60 * k:g}|-50/-{50 + 25 * k:g}|-25/-25|0/0")
    if o["deess"] > 0:
        parts.append(f"deesser=i={o['deess'] / 100:g}")
    if COMPRESSORS[o["compressor"]][1]:
        parts.append(f"acompressor={COMPRESSORS[o['compressor']][1]}")
    target = lufs(o)
    if o["loudness"] == "even":
        parts.append(f"dynaudnorm=f={o['normFrame']:g}:g={o['normGauss']:g}")
    elif target is not None:
        parts.append(f"loudnorm=I={target:g}:TP=-1.5:LRA=11")
    parts.append(f"volume={o['volume']:g}")
    if o["limiter"] is not None:
        parts.append(f"alimiter=limit={10 ** (o['limiter'] / 20):.3f}:level=disabled")
    return ",".join(parts)


def clean_command(o: dict[str, Any], vocals: Path, rest: Path, out: Path) -> list[Any]:
    """Step 3's ffmpeg arguments (after the program's name). With all the music out it is the Dec 19 command; with
    less (or with a little music kept under the speech), that share of everything else demucs set aside is mixed back
    under the voice first. loudnorm works at 192 kHz, so a run that uses it says the rate the file is written at."""
    back = min(1.0, (1 - o["musicRemoval"] / 100) + o["musicBed"] / 100)
    rate = ["-ar", str(o["sampleRate"])] if lufs(o) is not None else []
    if back <= 0:
        return ["-i", vocals, "-af", voice_filter(o), *rate, out]
    graph = f"[1:a]volume={back:g}[rest];[0:a][rest]amix=inputs=2:duration=first:normalize=0,{voice_filter(o)}"
    return ["-i", vocals, "-i", rest, "-filter_complex", graph, *rate, out]


def output_names(name: str, has_video: bool, pattern: str = PIPELINE["namePattern"], audio: str = PIPELINE["audioFormat"],
                 preset: str = "") -> dict[str, str]:
    """What a run on `name` calls its files (before a number is added to a name that is taken): the pattern with the
    clip's name, the kind of file (voice, voice_only, voice_cut, transcript), the preset and the date."""
    stem = name.rsplit(".", 1)[0] if "." in name.strip(".") else name
    endings = {"voice": f".{audio}", "video": ".mp4", "cut": ".mp4" if has_video else ".m4a", "transcript": ".txt"}
    said = {"name": stem, "preset": re.sub(r"[^\w .()-]+", "", preset).strip(), "date": time.strftime("%Y-%m-%d")}
    out = {}
    for kind, word in KIND_WORDS.items():
        made = re.sub(r"\{([a-z]+)\}", lambda m: word if m.group(1) == "kind" else said.get(m.group(1), ""), pattern)
        out[kind] = (re.sub(r"\s+", " ", made).strip(" ._") or f"{stem}_{word}") + endings[kind]
    return out


def span_of(o: dict[str, Any], dur: float) -> tuple[float, float, bool]:
    """(start, end, whether that is less than the whole clip) of a run, in seconds of the clip."""
    start = min(o["rangeStart"], dur) if dur > 0 else o["rangeStart"]
    end = o["rangeEnd"] if o["rangeEnd"] > start else dur
    end = min(end, dur) if dur > 0 else end
    return start, end, start > 0 or (end > 0 and (dur <= 0 or end < dur - 0.001))


def within(segs: list[list[float]], start: float, end: float) -> list[list[float]]:
    """Sections of the clip as sections of its range: cut to it and counted from its start."""
    out = [[round(max(a, start) - start, 3), round(min(b, end) - start, 3)] for a, b in segs]
    return [s for s in out if s[1] > s[0]]


def run(src: Path, out_dir: Path, data: Path, opts: dict[str, Any] | None = None,
        free_name: Callable[[str], str] | None = None,
        progress: Callable[[float, str], None] = lambda fraction, message: None,
        cancelled: Callable[[], bool] | None = None, preset: str = "") -> dict[str, Any]:
    """The whole pipeline on one clip. Answers {"files": [names in out_dir], "made": {kind: name}, "transcript": text or
    None, "plan": Voice Cut's plan or None, "duration", "video", "notes": [...]}. Nothing is left in out_dir when it fails
    or is stopped: the files are made in a work folder and moved in at the end."""
    src, out_dir, data = Path(src), Path(out_dir), Path(data)
    o = options(opts)
    vc.use_tools_dir(data / "tools")
    ff, py = vc.ffmpeg(), python(data)
    if not ff or not py:
        raise VoiceCleanError(f"Voice Clean needs {', '.join(status(data)['need'])}: run its setup first.")
    env = _env(data)
    try:
        dur, video = vc.probe(src)
    except vc.VoiceCutError as e:
        raise VoiceCleanError(str(e)) from None
    start, end, ranged = span_of(o, dur)
    if ranged and end - start < 0.1:
        raise VoiceCleanError("The range holds nothing of the clip.", 400)
    span = ["-ss", f"{start:.3f}", "-t", f"{end - start:.3f}"] if ranged else []
    length = end - start if ranged else dur
    bitrate, crf = o["audioBitrate"], VIDEO_QUALITY[o["videoQuality"]][1]
    cut_video = video and o["keepVideo"]
    want_video = video and (o["outVideo"] or (o["cutGaps"] and cut_video))
    if not (o["outVoice"] or (video and o["outVideo"]) or o["cutGaps"] or o["transcribe"]):
        raise VoiceCleanError("Every output is switched off: there is nothing to make.", 400)
    work_root = home(data) / "work"
    work_root.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="run-", dir=str(work_root)))
    quiet = [ff, "-v", "error", "-nostdin", "-y"]
    notes: list[str] = []
    try:
        # 1. the clip's sound as a wav
        progress(0.01, "Taking the sound out of the clip")
        audio = work / "audio.wav"
        _spawn([*quiet, *span, "-i", src, "-vn", "-ac", str(o["channels"]), "-ar", str(o["sampleRate"]), audio], cancelled=cancelled, what="ffmpeg (the clip's sound)")

        # 2. the voice apart from the music (again on what came out, for every pass after the first)
        said = "Splitting the voice from the music"
        progress(0.03, said)
        vocals, rest, heard_in = audio, None, audio
        for n in range(o["passes"]):
            a, b = 0.03 + 0.57 * n / o["passes"], 0.03 + 0.57 * (n + 1) / o["passes"]
            label = said if o["passes"] == 1 else f"{said} (pass {n + 1} of {o['passes']})"

            def split(text: str, a: float = a, b: float = b, label: str = label) -> None:
                m = _PCT.search(text)
                if m:
                    progress(a + (b - a) * min(100, int(m.group(1))) / 100, label)
            sep = work / ("sep" if n == 0 else f"sep{n + 1}")
            _spawn([py, "-m", "demucs", f"--two-stems={o['stem']}", "-n", o["separator"], "-o", sep, heard_in],
                   env=env, on_line=split, cancelled=cancelled, what="demucs")
            vocals = sep / o["separator"] / heard_in.stem / f"{o['stem']}.wav"
            if not vocals.is_file():
                raise VoiceCleanError("demucs made no voice track")
            if n == 0:
                rest = vocals.with_name(f"no_{o['stem']}.wav")
            heard_in = vocals

        # 3. clean and boost
        progress(0.61, "Cleaning and boosting the voice")
        clean = work / "voice_clean.wav"
        if (o["musicRemoval"] < 100 or o["musicBed"] > 0) and not (rest and rest.is_file()):
            raise VoiceCleanError("demucs made no track of the music to mix back in")
        _spawn([*quiet, *clean_command(o, vocals, rest, clean)], cancelled=cancelled, what="ffmpeg (cleaning the voice)")
        made: dict[str, Path] = {}
        if o["outVoice"]:
            made["voice"] = clean
            if o["audioFormat"] != "wav":
                made["voice"] = work / f"voice.{o['audioFormat']}"
                _spawn([*quiet, "-i", clean, *[a.replace("{b}", bitrate) for a in AUDIO_FORMATS[o["audioFormat"]][1]], made["voice"]],
                       cancelled=cancelled, what="ffmpeg (the voice in its format)")

        # 4. the video with only the clean voice (the whole clip keeps its picture as it is; a range of it is made again)
        voice_only = None
        if want_video:
            progress(0.64, "Putting the clean voice on the video")
            voice_only = work / "video_voice_only.mp4"
            picture = ["-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf), "-pix_fmt", "yuv420p"] if ranged else ["-c:v", "copy"]
            _spawn([*quiet, *span, "-i", src, "-i", clean, "-map", "0:v", "-map", "1:a", *picture, "-c:a", "aac", "-b:a", bitrate, "-shortest", voice_only],
                   cancelled=cancelled, what="ffmpeg (the voice-only video)")
            if o["outVideo"]:
                made["video"] = voice_only

        # 6. the parts with no voice cut out (Voice Cut, listening to the clean voice; or the parts given by hand)
        plan = None
        if o["cutGaps"]:
            progress(0.68, "Finding the parts with no voice")
            try:
                by_hand = parse_sections(o["sections"])
                if by_hand:
                    segs = within(by_hand, start, end if end > start else float("inf"))
                    kept = sum(b - a for a, b in segs)
                    plan = {"duration": round(length, 3), "hits": segs, "segments": segs, "kept": round(kept, 3),
                            "cut": round(max(0.0, length - kept), 3), "options": cut_options(o), "byHand": True}
                else:
                    if vc.libs_missing():
                        raise vc.VoiceCutError(f"cutting the silent parts needs the python package(s) {', '.join(vc.libs_missing())}")
                    models_dir = data / "models"
                    model = vc.find_model(models_dir) or ("data folder", vc.fetch_model(models_dir))
                    probs = vc.voice_probs(clean, model[1], length, progress=lambda f: progress(0.68 + 0.04 * f, "Finding the parts with no voice"), cancelled=cancelled)
                    plan = vc.plan(probs, length if length > 0 else len(probs) * vc.STEP, cut_options(o))
                if plan["segments"]:
                    cut = work / f"voice_cut{'.mp4' if cut_video else '.m4a'}"
                    vc.cut_and_join(voice_only if cut_video else clean, plan["segments"], cut, cut_video, work,
                                    progress=lambda f: progress(0.72 + 0.08 * f, f"Cutting out the silent parts ({len(plan['segments'])} section(s) kept)"), cancelled=cancelled,
                                    sound={"fadeIn": o["fadeIn"], "fadeOut": o["fadeOut"], "crossfade": o["crossfade"], "crf": crf, "bitrate": bitrate})
                    made["cut"] = cut
                else:
                    notes.append("No voice was found, so nothing was cut.")
            except vc.VoiceCutError as e:
                raise VoiceCleanError(str(e)) from None

        # 5. what was said
        transcript = None
        if o["transcribe"]:
            progress(0.8, "Writing down what was said")
            v16 = work / "v16.wav"
            _spawn([*quiet, "-i", clean, "-ac", "1", "-ar", "16000", v16], cancelled=cancelled, what="ffmpeg (the voice for whisper)")
            text = work / "transcript.txt"

            def heard(line: str) -> None:
                m = _PROGRESS.match(line)
                if m and float(m.group(2)) > 0:
                    progress(0.8 + 0.19 * min(1.0, float(m.group(1)) / float(m.group(2))), "Writing down what was said")
            _spawn([py, Path(__file__).with_name("transcribe.py"), "--audio", v16, "--out", text, "--model", o["whisperModel"], "--device", o["whisperDevice"],
                    "--compute", o["whisperCompute"], "--beam", str(o["beam"]), "--unclear", str(o["unclearBelow"]), "--models", _whisper_dir(data),
                    *([] if o["vad"] else ["--no-vad"])], env=env, on_line=heard, cancelled=cancelled, what="whisper")
            transcript = text.read_text(encoding="utf-8")
            made["transcript"] = text

        if cancelled and cancelled():
            raise Cancelled()
        names = output_names(src.name, cut_video, o["namePattern"], o["audioFormat"], preset)
        landed: dict[str, str] = {}
        for kind in ("voice", "video", "cut", "transcript"):
            if kind in made:
                name = free_name(names[kind]) if free_name else names[kind]
                shutil.move(str(made[kind]), str(out_dir / name))
                landed[kind] = name
        return {"files": list(landed.values()), "made": landed, "transcript": transcript, "plan": plan,
                "duration": round(dur, 3), "video": video, "range": [round(start, 3), round(end, 3)] if ranged else None, "notes": notes}
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ── the settings of a run, and presets of them ──────────────────────────────────────────────────────────────────────

CUSTOM = "custom"          # the preset choice that means: the settings as they stand
PRESETS_FILE = "presets.json"
PRESETS_MAX = 50
NAME_MAX = 40
TEXT_MAX = 400
_presets_guard = threading.Lock()


def _num(key: str, label: str, default: float, lo: float, hi: float, step: float, unit: str, description: str) -> dict[str, Any]:
    return {"key": key, "label": label, "kind": "number", "default": default, "min": lo, "max": hi, "step": step, "unit": unit, "description": description}


def _pick(key: str, label: str, default: str, options: dict[str, Any], description: str) -> dict[str, Any]:
    return {"key": key, "label": label, "kind": "choice", "default": default, "description": description,
            "options": [{"value": k, "label": v[0] if isinstance(v, tuple) else v} for k, v in options.items()]}


def _flag(key: str, label: str, default: bool, description: str) -> dict[str, Any]:
    return {"key": key, "label": label, "kind": "toggle", "default": default, "description": description}


def settings_spec() -> list[dict[str, Any]]:
    """Every setting of a run (media-tool@1 settings), each starting at the Dec 19 number. The Configure Voice Cut
    dialog groups them by key (web/voiceclean.ts SECTIONS); the order here is the order inside a group."""
    p, cut, lim, r = PIPELINE, PIPELINE["cut"], vc.LIMITS, RANGES
    return [
        # music removal
        _pick("separator", "Music removal model", p["separator"], SEPARATORS,
              "The model that tells the voice from the music. Standard is the fastest; one that is not here yet is fetched the first time it is used."),
        {"key": "musicRemoval", "label": "Music removal strength", "kind": "number", "default": p["musicRemoval"], "min": r["musicRemoval"][0], "max": r["musicRemoval"][1], "step": 5, "unit": " %",
         "description": "How much of the music and background is taken out. 100 leaves the voice alone; lower lets some of the rest back in under it."},
        _num("passes", "Passes", p["passes"], *r["passes"], 1, "", "How many times the voice is split from the music. A second pass takes out more of what the first left, and takes as long again."),
        _flag("keepMusic", "Keep a little music under the speech", False, "Mix some of the music back in, quietly, so the voice does not sit in dead silence."),
        _num("keepMusicAmount", "How much music is kept", 15, 0, 100, 5, " %", "How loud the music under the speech is, as a share of what it was. Only read when the switch above is on."),
        # voice detection
        {"key": "threshold", "label": "Voice sensitivity (threshold)", "kind": "number", "default": cut["threshold"], "min": lim["threshold"][0], "max": lim["threshold"][1], "step": 0.05,
         "description": "How sure it must be that a sound is a voice. Lower finds quieter voices, and more noise."},
        _num("minSpeech", "Shortest speech", cut["minHit"], *lim["minHit"], 0.1, " s", "A voice heard for less than this is not counted (a cough, a click)."),
        _num("minSilence", "Shortest silence", p["minSilence"], *r["minSilence"], 0.1, " s", "A pause shorter than this is not a pause: the speech on both sides stays one part."),
        {"key": "buffer", "label": "Buffer around speech", "kind": "number", "default": cut["buffer"], "min": lim["buffer"][0], "max": lim["buffer"][1], "step": 1, "unit": " s",
         "description": "Seconds kept before and after every part where a voice is heard."},
        _flag("bufferSplit", "A different buffer after speech", False, "On: the buffer above is kept before speech only, and the one below after it."),
        _num("bufferAfter", "Buffer after speech", cut["buffer"], *r["bufferAfter"], 1, " s", "Seconds kept after every part where a voice is heard. Only read when the switch above is on."),
        {"key": "mergeGap", "label": "Merge gap", "kind": "number", "default": cut["mergeGap"], "min": lim["mergeGap"][0], "max": lim["mergeGap"][1], "step": 1, "unit": " s",
         "description": "Voice parts closer together than this many seconds become one."},
        _num("fadeIn", "Fade in", p["fadeIn"], *r["fadeIn"], 0.05, " s", "Every kept part starts by fading up over this long. 0 starts it at once."),
        _num("fadeOut", "Fade out", p["fadeOut"], *r["fadeOut"], 0.05, " s", "Every kept part ends by fading down over this long."),
        _num("crossfade", "Crossfade between joined parts", p["crossfade"], *r["crossfade"], 0.05, " s", "Where two kept parts are joined, the sound dips out of one and into the next over this long, so the join does not click."),
        {"key": "sections", "label": "Kept parts, by hand", "kind": "text", "default": "",
         "description": "The parts to keep, written start-end in seconds with commas between (12.5-40,55-80). Empty: the run listens for the voice itself. The waveform in the dialog writes this when a part is switched off or moved."},
        # cleanup
        _flag("gate", "Noise gate", False, "Close the sound between words: anything quieter than the threshold below is turned down."),
        _num("gateThreshold", "Noise gate threshold", -45, *r["gate"], 1, " dB", "How quiet a sound must be for the gate to close on it. Only read when the gate is on."),
        _num("gateRelease", "Noise gate release", p["gateRelease"], *r["gateRelease"], 10, " ms", "How slowly the gate closes after a word, so word endings are not chopped."),
        {"key": "denoise", "label": "Noise reduction", "kind": "number", "default": p["denoiseAmount"], "min": r["denoiseAmount"][0], "max": r["denoiseAmount"][1], "step": 1, "unit": " dB",
         "description": "How much steady noise (hiss, hum) is taken off the voice. 0 leaves it as it is; high numbers can make a voice sound thin."},
        _num("dereverb", "De-reverb", p["dereverb"], *r["dereverb"], 5, " %", "Pushes down the room's ringing between words. It turns the quiet tail down; it does not remove echo under the words themselves."),
        _num("deEss", "De-esser", p["deess"], *r["deess"], 5, " %", "Softens sharp s and sh sounds."),
        _pick("hum", "Hum removal", p["hum"], HUMS, "Takes out mains hum and its first overtones: 50 Hz in Europe, 60 Hz in America."),
        {"key": "lowCut", "label": "Speech band: low cut", "kind": "number", "default": p["highpass"], "min": r["highpass"][0], "max": r["highpass"][1], "step": 10, "unit": " Hz",
         "description": "Everything below this is cut (rumble, wind, handling noise)."},
        {"key": "highCut", "label": "Speech band: high cut", "kind": "number", "default": p["lowpass"], "min": r["lowpass"][0], "max": r["lowpass"][1], "step": 500, "unit": " Hz",
         "description": "Everything above this is cut (hiss). Lower sounds like a phone line, higher keeps more air."},
        # voice level
        {"key": "boost", "label": "Voice boost", "kind": "number", "default": p["volume"], "min": r["volume"][0], "max": r["volume"][1], "step": 0.25, "unit": " x",
         "description": "How many times louder the clean voice is made at the end. 1 leaves it as it is."},
        _pick("compressor", "Compressor", p["compressor"], COMPRESSORS, "Squeezes loud and quiet words closer together. Heavy sounds like radio."),
        {"key": "loudness", "label": "Loudness", "kind": "choice", "default": p["loudness"], "options": [{"value": k, "label": v[0]} for k, v in LOUDNESS.items()],
         "description": "Evened out lifts the quiet parts to the loud ones. The others bring the whole voice to one loudness; Left as it is does neither."},
        _num("loudnessTarget", "Loudness target", p["loudnessTarget"], *r["loudnessTarget"], 1, " LUFS", "The loudness the voice is brought to when Loudness is A target of my own. -16 is a podcast, -14 is loud, -23 is broadcast."),
        _flag("limiter", "Limiter", False, "Hold the loudest peaks under the ceiling below, so a boost never clips."),
        _num("limiterCeiling", "Limiter ceiling", -1, *r["limiter"], 0.5, " dB", "The loudest a peak may be. Only read when the limiter is on."),
        # range
        _num("rangeStart", "Start at", p["rangeStart"], *r["rangeStart"], 1, " s", "Where in the clip the run starts, in seconds. 0 is the beginning."),
        _num("rangeEnd", "End at", p["rangeEnd"], *r["rangeEnd"], 1, " s", "Where the run stops, in seconds. 0 is the end of the clip."),
        # output
        {"key": "cutGaps", "label": "Remove the parts with no voice", "kind": "toggle", "default": p["cutGaps"],
         "description": "Also make a version with the silent parts cut out (Voice Cut, listening to the clean voice), with the voice detection settings."},
        _flag("outVoice", "Voice-only audio", p["outVoice"], "Make the clean voice as a sound file."),
        _flag("outVideo", "Voice-only video", p["outVideo"], "Make the video with only the clean voice as its sound (a clip with a picture)."),
        _flag("keepVideo", "Keep the original video picture", p["keepVideo"], "On: the version without the silent parts keeps the clip's picture. Off: it is sound only."),
        _pick("audioFormat", "Audio format", p["audioFormat"], AUDIO_FORMATS, "The format of the voice-only audio."),
        _pick("audioQuality", "Audio quality", p["audioBitrate"], {b: f"{b[:-1]} kbit/s" for b in BITRATES}, "The bitrate of MP3 and M4A audio and of the sound in the videos. WAV and FLAC lose nothing whatever this says."),
        _pick("videoQuality", "Video quality", p["videoQuality"], VIDEO_QUALITY, "How the picture is written when it has to be made again (a range, or the version without the silent parts)."),
        {"key": "namePattern", "label": "File name pattern", "kind": "text", "default": p["namePattern"],
         "description": "How the new files are named: {name} is the clip's name, {kind} the kind of file (voice, voice_only, voice_cut, transcript), {preset} the preset and {date} today."},
        {"key": "transcribe", "label": "Write a transcript", "kind": "toggle", "default": p["transcribe"],
         "description": "Write down what was said, each line with its time; a line it was not sure of ends with [unclear]."},
        {"key": "model", "label": "Transcript model size", "kind": "choice", "default": p["whisperModel"], "options": [{"value": k, "label": v} for k, v in WHISPER_MODELS.items()],
         "description": "A bigger model hears more and takes longer; one that is not here yet is fetched the first time it is used."},
    ]


def defaults() -> dict[str, Any]:
    return {s["key"]: s["default"] for s in settings_spec()}


def check_values(spec: list[dict[str, Any]], given: Any, base: dict[str, Any] | None = None, what: str = "Voice Clean") -> dict[str, Any]:
    """Settings checked against a list of declared settings: `base` (their defaults when none) with what was given on
    top. A number or a switch may come as text (a command line, a field). Says what is wrong in plain words."""
    if given in (None, ""):
        given = {}
    if not isinstance(given, dict):
        raise VoiceCleanError("settings must be an object: { key: value }.", 400)
    by_key = {s["key"]: s for s in spec}
    unknown = sorted(set(given) - set(by_key))
    if unknown:
        raise VoiceCleanError(f"{what} has no setting {', '.join(unknown)}. It has: {', '.join(by_key)}.", 400)
    out = dict(base) if base is not None else {s["key"]: s["default"] for s in spec}
    for key, v in given.items():
        s = by_key[key]
        if s["kind"] == "text":
            if v is None:
                continue
            text = str(v).strip()
            if len(text) > TEXT_MAX or any(ord(ch) < 32 for ch in text):
                raise VoiceCleanError(f"{s['label']} is plain text, at most {TEXT_MAX} letters.", 400)
            out[key] = text
            continue
        if v is None or v == "":
            continue
        if s["kind"] == "number":
            try:
                n = float(v)
            except (TypeError, ValueError):
                n = float("nan")
            if isinstance(v, bool) or n != n or not s["min"] <= n <= s["max"]:
                raise VoiceCleanError(f"{s['label']} is a number from {s['min']:g} to {s['max']:g}.", 400)
            out[key] = n
        elif s["kind"] == "choice":
            if str(v) not in [o["value"] for o in s["options"]]:
                raise VoiceCleanError(f"{s['label']} is one of: {', '.join(o['value'] for o in s['options'])}.", 400)
            out[key] = str(v)
        else:
            if isinstance(v, str) and v.strip().lower() in ("true", "false", "on", "off", "yes", "no", "1", "0"):
                v = v.strip().lower() in ("true", "on", "yes", "1")
            if not isinstance(v, bool):
                raise VoiceCleanError(f"{s['label']} is on or off.", 400)
            out[key] = v
    return out


def clean_values(given: Any, base: dict[str, Any] | None = None) -> dict[str, Any]:
    """Voice Clean's settings, checked (check_values), with its two texts read the way a run reads them."""
    out = check_values(settings_spec(), given, base)
    out["namePattern"] = name_pattern(out["namePattern"])
    out["sections"] = ",".join(f"{a:g}-{b:g}" for a, b in parse_sections(out["sections"]))
    if out["rangeEnd"] and out["rangeEnd"] <= out["rangeStart"]:
        raise VoiceCleanError("End at comes after Start at (0 means the end of the clip).", 400)
    return out


def run_options(values: dict[str, Any]) -> dict[str, Any]:
    """A run's settings as the pipeline's numbers (what run() takes)."""
    v = values
    return {"musicRemoval": v["musicRemoval"], "denoiseAmount": v["denoise"], "highpass": v["lowCut"], "lowpass": v["highCut"],
            "volume": v["boost"], "loudness": v["loudness"], "cutGaps": v["cutGaps"], "transcribe": v["transcribe"],
            "whisperModel": v["model"], "cut": {"threshold": v["threshold"], "buffer": v["buffer"], "mergeGap": v["mergeGap"], "minHit": v["minSpeech"]},
            "separator": v["separator"], "passes": v["passes"], "musicBed": v["keepMusicAmount"] if v["keepMusic"] else 0,
            "minSilence": v["minSilence"], "bufferAfter": v["bufferAfter"] if v["bufferSplit"] else None,
            "fadeIn": v["fadeIn"], "fadeOut": v["fadeOut"], "crossfade": v["crossfade"], "sections": v["sections"],
            "gate": v["gateThreshold"] if v["gate"] else None, "gateRelease": v["gateRelease"], "dereverb": v["dereverb"], "deess": v["deEss"],
            "hum": v["hum"], "compressor": v["compressor"], "loudnessTarget": v["loudnessTarget"], "limiter": v["limiterCeiling"] if v["limiter"] else None,
            "rangeStart": v["rangeStart"], "rangeEnd": v["rangeEnd"], "outVoice": v["outVoice"], "outVideo": v["outVideo"], "keepVideo": v["keepVideo"],
            "audioFormat": v["audioFormat"], "audioBitrate": v["audioQuality"], "videoQuality": v["videoQuality"], "namePattern": v["namePattern"]}


def with_preset(values: dict[str, Any], preset: dict[str, Any], base: dict[str, Any] | None = None) -> dict[str, Any]:
    """A run that names a preset: every setting still at its default takes the preset's value, the rest stay as given."""
    d = base if base is not None else defaults()
    return {k: (preset.get(k, v) if v == d[k] else v) for k, v in values.items()}


def preset_name(raw: Any) -> str:
    name = re.sub(r"\s+", " ", str(raw if raw is not None else "")).strip()
    if not name:
        raise VoiceCleanError("Give the preset a name.", 400)
    if len(name) > NAME_MAX or any(ord(ch) < 32 for ch in name):
        raise VoiceCleanError(f"A preset's name is plain text, at most {NAME_MAX} letters.", 400)
    if name.lower() == CUSTOM:
        raise VoiceCleanError(f'"{name}" means the settings as they stand: pick another name.', 400)
    return name


class Book:
    """Whose presets: Voice Clean's (VOICE), or another tool of this plugin that keeps its own the same way (Captions).
    what: the tool's name in a sentence; folder: its folder in the plugin's data folder; clean: its settings, checked;
    per_run: settings that belong to one file, never kept in a preset."""

    def __init__(self, what: str, folder: str, clean: Callable[..., dict[str, Any]], per_run: tuple[str, ...] = ()) -> None:
        self.what, self.folder, self.clean, self.per_run = what, folder, clean, per_run


VOICE = Book("Voice Clean", "voiceclean", clean_values, ("sections",))


def _presets_path(data: Path, book: Book = VOICE) -> Path:
    return Path(data) / book.folder / PRESETS_FILE


def _presets_doc(data: Path, book: Book = VOICE) -> dict[str, Any]:
    path = _presets_path(data, book)
    try:
        import data_store  # the console's data layer (data-store@1)
        doc = data_store.read_json(path, {})
    except ImportError:  # by hand, outside the console: the document as it is on disk
        import json
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            doc = {}
    return doc if isinstance(doc, dict) else {}


def presets(data: Path, book: Book = VOICE) -> list[dict[str, Any]]:
    """The saved presets, by name: [{"name", "settings", "saved", "default"}]. One whose numbers no longer fit is left
    out. default: true on the one the tool's settings start from (at most one)."""
    doc = _presets_doc(data, book)
    first = str(doc.get("default") or "").lower()
    out = []
    for row in doc.get("presets") or []:
        try:
            name = preset_name(row.get("name"))
            out.append({"name": name, "settings": book.clean(row.get("settings")), "saved": int(row.get("saved") or 0), "default": name.lower() == first})
        except (VoiceCleanError, AttributeError, TypeError, ValueError):
            continue
    return sorted(out, key=lambda r: r["name"].lower())


def find_preset(data: Path, name: Any, book: Book = VOICE) -> dict[str, Any] | None:
    want = str(name or "").strip().lower()
    return next((r for r in presets(data, book) if r["name"].lower() == want), None)


def default_preset(data: Path, book: Book = VOICE) -> dict[str, Any] | None:
    return next((r for r in presets(data, book) if r["default"]), None)


def _write_presets(data: Path, rows: list[dict[str, Any]], book: Book = VOICE) -> None:
    try:
        import data_store
    except ImportError:
        raise VoiceCleanError("Presets are saved through the console (its data layer is not here).", 503) from None
    first = next((r["name"] for r in rows if r.get("default")), "")
    data_store.write_json(_presets_path(data, book), {"presets": [{k: v for k, v in r.items() if k != "default"} for r in rows], "default": first})


def save_preset(data: Path, name: Any, settings: Any = None, book: Book = VOICE) -> dict[str, Any]:
    """Keep settings under a name (left-out ones are their defaults). The same name, however it is cased, is replaced
    (and stays the default when it was)."""
    kept = book.clean(settings)
    for k in book.per_run:
        kept[k] = ""
    row = {"name": preset_name(name), "settings": kept, "saved": int(time.time()), "default": False}
    with _presets_guard:
        was = presets(data, book)
        row["default"] = any(r["default"] and r["name"].lower() == row["name"].lower() for r in was)
        rows = [r for r in was if r["name"].lower() != row["name"].lower()]
        if len(rows) >= PRESETS_MAX:
            raise VoiceCleanError(f"There are {PRESETS_MAX} presets already: delete one first.", 409)
        _write_presets(data, sorted([*rows, row], key=lambda r: r["name"].lower()), book)
    return row


def _named(rows: list[dict[str, Any]], name: Any, to_do: str) -> dict[str, Any]:
    hit = next((r for r in rows if r["name"].lower() == str(name or "").strip().lower()), None)
    if not hit:
        raise VoiceCleanError(f"There is no preset {name}." if name else f"Name the preset to {to_do}.", 404 if name else 400)
    return hit


def delete_preset(data: Path, name: Any, book: Book = VOICE) -> dict[str, Any]:
    with _presets_guard:
        rows = presets(data, book)
        hit = _named(rows, name, "delete")
        _write_presets(data, [r for r in rows if r is not hit], book)
    return hit


def rename_preset(data: Path, name: Any, to: Any, book: Book = VOICE) -> dict[str, Any]:
    """Give a preset another name. A name another preset has is refused (delete that one first)."""
    new = preset_name(to)
    with _presets_guard:
        rows = presets(data, book)
        hit = _named(rows, name, "rename")
        if any(r is not hit and r["name"].lower() == new.lower() for r in rows):
            raise VoiceCleanError(f"There is a preset {new} already.", 409)
        hit["name"] = new
        _write_presets(data, sorted(rows, key=lambda r: r["name"].lower()), book)
    return hit


def set_default_preset(data: Path, name: Any, book: Book = VOICE) -> dict[str, Any] | None:
    """Make a preset the one the tool's settings start from. No name: no default (the tool's own numbers again)."""
    with _presets_guard:
        rows = presets(data, book)
        hit = _named(rows, name, "make the default") if str(name or "").strip() else None
        for r in rows:
            r["default"] = r is hit
        _write_presets(data, rows, book)
    return hit


def preset_settings(spec: list[dict[str, Any]], saved: list[dict[str, Any]], what: str) -> list[dict[str, Any]]:
    """A tool's settings as it declares them when it keeps presets: a Preset choice in front, every setting starting
    at the default preset's value when there is one, and Save as preset at the end."""
    first = next((r for r in saved if r["default"]), None)
    start = first["settings"] if first else {}
    return [
        {"key": "preset", "label": "Preset", "kind": "choice", "default": first["name"] if first else CUSTOM,
         "options": [{"value": CUSTOM, "label": "Custom (the settings below)"}, *({"value": r["name"], "label": r["name"]} for r in saved)],
         "description": "Settings saved under a name. Picking one sets everything below to it; a run that names one takes its value for every setting left at its default."},
        *({**s, "default": start.get(s["key"], s["default"])} for s in spec),
        {"key": "savePreset", "label": "Save as preset", "kind": "text", "default": "",
         "description": f"A name: the settings above are kept under it as a preset when {what} runs (a name that is taken is replaced)."},
    ]


# ── what the dialog shows before a run: the clip's loudness over time, the parts a run would keep, 30 s of the result ─

WAVE_RATE = 4000
WAVES_KEPT = 8
_waves: "collections.OrderedDict[tuple, dict[str, Any]]" = collections.OrderedDict()
_waves_guard = threading.Lock()


def wave(src: Path, data: Path, bins: Any = 400) -> dict[str, Any]:
    """How loud the clip is over time: `bins` numbers from 0 to 1 (the loudest moment is 1), with its length. Kept in
    memory for the last few clips, so the dialog opens at once the second time."""
    import array
    src = Path(src)
    try:
        bins = max(50, min(2000, int(bins or 400)))
    except (TypeError, ValueError):
        raise VoiceCleanError("bins is a whole number from 50 to 2000.", 400) from None
    st = src.stat()
    key = (str(src), st.st_size, st.st_mtime_ns, bins)
    with _waves_guard:
        if key in _waves:
            _waves.move_to_end(key)
            return _waves[key]
    vc.use_tools_dir(Path(data) / "tools")
    ff = vc.ffmpeg()
    if not ff:
        raise VoiceCleanError("The waveform needs ffmpeg: use Get what's missing first.", 503)
    try:
        dur, video = vc.probe(src)
    except vc.VoiceCutError as e:
        raise VoiceCleanError(str(e)) from None
    r = subprocess.run([ff, "-v", "error", "-nostdin", "-i", str(src), "-vn", "-ac", "1", "-ar", str(WAVE_RATE), "-f", "s16le", "-"], capture_output=True)
    if r.returncode != 0 or len(r.stdout) < 2:
        raise VoiceCleanError(f"ffmpeg could not read the clip's sound: {r.stderr.decode(errors='replace')[-500:] or 'it has none'}")
    samples = array.array("h")
    samples.frombytes(r.stdout[:len(r.stdout) - len(r.stdout) % 2])
    if sys.byteorder == "big":
        samples.byteswap()
    n = len(samples)
    step = max(1, n // bins)
    peaks = [max(max(part), -min(part)) for part in (samples[i:i + step] for i in range(0, n, step))][:bins]
    top = max(peaks) or 1
    out = {"peaks": [round(v / top, 3) for v in peaks], "duration": round(dur if dur > 0 else n / WAVE_RATE, 3), "video": video}
    with _waves_guard:
        _waves[key] = out
        while len(_waves) > WAVES_KEPT:
            _waves.popitem(last=False)
    return out


def planned(api: Any, folder: Any, name: Any, settings: Any = None) -> dict[str, Any]:
    """The parts a run with these settings would keep, from what Voice Cut heard of the clip (voicecut/scan first):
    the plan, cut to the run's range. Answers at once, so the dialog follows every setting as it moves."""
    p, _ = api.store().get_file(folder, name)
    o = options(run_options(clean_values(settings)))
    hit = api._cached(p)
    if hit is None:
        raise VoiceCleanError("Listen to the clip first (Find voice).", 409)
    probs, dur, video = hit
    pl = vc.plan(probs, dur, cut_options(o))
    start, end, ranged = span_of(o, dur)
    segs = [[round(a + start, 3), round(b + start, 3)] for a, b in within(pl["segments"], start, end)] if ranged else pl["segments"]
    kept = sum(b - a for a, b in segs)
    return {**pl, "segments": segs, "kept": round(kept, 3), "cut": round(max(0.0, (end - start if ranged else dur) - kept), 3),
            "video": video, "range": [round(start, 3), round(end, 3)]}


PREVIEWS_KEPT = 3
_previews: "collections.OrderedDict[str, dict[str, Any]]" = collections.OrderedDict()
_previews_stop: dict[str, threading.Event] = {}
_previews_guard = threading.Lock()


def _preview_dir(data: Path) -> Path:
    return home(data) / "preview"


def preview_view(pid: str) -> dict[str, Any]:
    with _previews_guard:
        j = _previews.get(pid)
        if not j:
            raise VoiceCleanError("No such preview. Previews are forgotten when the console restarts.", 404)
        return {k: v for k, v in j.items() if not k.startswith("_")}


def preview_file(pid: str) -> Path:
    with _previews_guard:
        j = _previews.get(pid)
    if not j or j["phase"] != "done" or not j.get("_file") or not Path(j["_file"]).is_file():
        raise VoiceCleanError("That preview is not there (any more). Make it again.", 404)
    return Path(j["_file"])


def stop_preview(pid: str) -> dict[str, Any]:
    j = preview_view(pid)
    ev = _previews_stop.get(pid)
    live = j["phase"] in ("queued", "running")
    if ev and live:
        ev.set()
    return {"id": pid, "phase": j["phase"], "stopping": live}


def start_preview(api: Any, folder: Any, name: Any, settings: Any = None, start: Any = None) -> dict[str, Any]:
    """Start 30 seconds of the result (a job): the same run as the tool's, with these settings, on 30 seconds of the
    clip from `start` (none: where the run's range starts), making only the sound: the version without the silent
    parts when that is on, else the clean voice. Nothing lands next to the clip; the sound is kept for playing until
    a few newer previews replace it."""
    import uuid
    data = api.data_dir()
    path, row = api.store().get_file(folder, name)
    values = clean_values(settings)
    try:
        at = float(values["rangeStart"] if start in (None, "") else start)
    except (TypeError, ValueError):
        raise VoiceCleanError("start is a number of seconds.", 400) from None
    if at < 0:
        raise VoiceCleanError("start is a number of seconds from 0.", 400)
    end = at + PREVIEW_SECONDS
    if values["rangeEnd"] and values["rangeEnd"] > at:
        end = min(end, values["rangeEnd"])
    opts = run_options({**values, "rangeStart": at, "rangeEnd": end, "transcribe": False, "outVideo": False, "keepVideo": False,
                        "outVoice": True, "audioFormat": "m4a", "namePattern": PIPELINE["namePattern"]})
    options(opts)   # a setting that is wrong is refused now, not in the job
    pid = uuid.uuid4().hex[:12]
    j: dict[str, Any] = {"id": pid, "folder": row["folder"], "name": row["name"], "phase": "queued", "progress": 0.0, "message": "Waiting its turn",
                         "start": round(at, 3), "seconds": round(end - at, 3), "started": int(time.time())}
    stop = threading.Event()
    with _previews_guard:
        _previews[pid] = j
        _previews_stop[pid] = stop
        while len(_previews) > PREVIEWS_KEPT:
            old, oj = next(iter(_previews.items()))
            if oj["phase"] in ("queued", "running"):
                break
            _previews.popitem(last=False)
            _previews_stop.pop(old, None)
            shutil.rmtree(_preview_dir(data) / old, ignore_errors=True)

    def say(**kw: Any) -> None:
        with _previews_guard:
            j.update(kw)

    def work() -> None:
        out = _preview_dir(data) / pid
        try:
            while not _one.acquire(timeout=0.5):
                say(message="Waiting for another Voice Clean to finish")
                if stop.is_set():
                    raise Cancelled()
            try:
                if not status(data)["ready"]:
                    setup(data, lambda step, message: say(message=f"{message} (first time only)"), stop.is_set)
                out.mkdir(parents=True, exist_ok=True)
                say(phase="running", message="Starting")
                res = run(path, out, data, opts, progress=lambda f, m: say(progress=round(f, 4), message=m), cancelled=stop.is_set)
            finally:
                _one.release()
            kind = "cut" if "cut" in res["made"] else "voice"
            file = out / res["made"][kind]
            for other in out.iterdir():
                if other != file:
                    other.unlink()
            dur, _ = vc.probe(file)
            say(phase="done", progress=1.0, _file=str(file), kind=kind, duration=round(dur, 3), plan=res["plan"],
                message=("30 seconds of the result, with the silent parts out" if kind == "cut" else "30 seconds of the clean voice") + "".join(f" {n}" for n in res["notes"]))
        except Cancelled:
            shutil.rmtree(out, ignore_errors=True)
            say(phase="cancelled", message="Stopped")
        except Exception as e:  # noqa: BLE001 - the job says what broke
            shutil.rmtree(out, ignore_errors=True)
            said = str(e) if isinstance(e, (VoiceCleanError, vc.VoiceCutError)) else f"{type(e).__name__}: {e}"
            say(phase="error", message=said, error=said)

    threading.Thread(target=work, name=f"voiceclean-preview-{pid}", daemon=True).start()
    return preview_view(pid)


# ── Voice Clean as a tool of Media Drop (media-tool@1), its routes and its place in the plugin ──────────────────────

_one = threading.Lock()   # one Voice Clean at a time: demucs takes every core


def tool(api: Any) -> dict[str, Any]:
    """Voice Clean as a tool: api is the plugin's server module (its data folder, its log). Its Preset choice lists
    the presets saved right now and its settings start from the default one, so the tool is registered again
    whenever they change (refresh_tool)."""
    from .tools import ToolCancelled, ToolError

    def run_tool(ctx: Any) -> dict[str, Any]:
        data = api.data_dir()
        try:
            values = clean_values({k: v for k, v in ctx.settings.items() if k not in ("preset", "savePreset")})
            named = str(ctx.settings.get("preset") or CUSTOM)
            if named != CUSTOM:
                preset = find_preset(data, named)
                if not preset:
                    raise VoiceCleanError(f"There is no preset {named}.", 404)
                values = with_preset(values, preset["settings"])
            keep = str(ctx.settings.get("savePreset") or "").strip()
            if keep:
                kept = save_preset(data, keep, values)
                refresh_tool(api)
                api.cx.log(api.FOLDER, f"voice clean: preset {kept['name']} saved")
            opts = run_options(values)
            options(opts)
        except VoiceCleanError as e:
            raise ToolError(str(e), e.status if e.status < 500 else 400) from None
        while not _one.acquire(timeout=0.5):
            ctx.progress(0.0, "Waiting for another Voice Clean to finish")
            if ctx.cancelled():
                raise ToolCancelled()
        try:
            if not status(data)["ready"]:
                ctx.progress(0.0, f"Getting what Voice Clean needs (first time only: {SIZE_NOTE})")
                got = setup(data, lambda step, message: ctx.progress(0.0, f"{message} (first time only)"), ctx.cancelled)
                if got:
                    api.cx.log(api.FOLDER, f"voice clean: got {' and '.join(got)}")
            out = run(ctx.path, ctx.out_dir, data, opts, free_name=ctx.free_name, progress=ctx.progress, cancelled=ctx.cancelled,
                      preset=keep or ("" if named == CUSTOM else named))
        except Cancelled:
            raise ToolCancelled() from None
        except VoiceCleanError as e:
            raise ToolError(str(e)) from None
        finally:
            _one.release()
        said = f"Saved {', '.join(out['files'])}" + "".join(f" {n}" for n in out["notes"])
        return {"files": out["files"], "text": out["transcript"], "message": said,
                "data": {"made": out["made"], "plan": out["plan"], "duration": out["duration"], "video": out["video"], "range": out["range"],
                         "settings": values, "preset": named, **({"savedPreset": kept["name"]} if keep else {})}}

    return {
        "id": "voice-clean", "name": "Voice Clean", "icon": "mic", "order": 20,
        "description": "Takes the voice out of a clip's music and noise, cleans and boosts it, and can write down what was said: "
                       "the clean voice, the video with only that voice, and on request a version without the silent parts and a transcript with times.",
        "accepts": ["video/*", "audio/*", ".mkv", ".mov", ".m4v", ".opus"],
        "settings": preset_settings(settings_spec(), presets(api.data_dir()), "the tool"),
        "outputs": {"kind": "files", "description": "Next to the clip: <name>_voice.wav (the clean voice), <name>_voice_only.mp4 (the video with only that voice), "
                                                    "and when asked <name>_voice_cut (without the silent parts) and <name>_transcript.txt. The clip is kept."},
        "run": run_tool,
    }


def refresh_tool(api: Any) -> None:
    """Register the tool again, so its Preset choice lists the presets as they are now."""
    api.TOOLS.register(tool(api), api.FOLDER)


def presets_view(api: Any, book: Book = VOICE, spec: Callable[[], list[dict[str, Any]]] = settings_spec) -> dict[str, Any]:
    """The presets, with the settings a preset holds and their defaults (the routes and the axHub service run this)."""
    rows = presets(api.data_dir(), book)
    return {"presets": rows, "settings": spec(), "defaults": {s["key"]: s["default"] for s in spec()}, "custom": CUSTOM,
            "default": next((r["name"] for r in rows if r["default"]), "")}


def keep_preset(api: Any, name: Any, settings: Any = None, book: Book = VOICE, refresh: Callable[[Any], None] = refresh_tool) -> dict[str, Any]:
    row = save_preset(api.data_dir(), name, settings, book)
    refresh(api)
    api.cx.log(api.FOLDER, f"{book.what.lower()}: preset {row['name']} saved")
    return {"preset": row, "presets": presets(api.data_dir(), book)}


def drop_preset(api: Any, name: Any, book: Book = VOICE, refresh: Callable[[Any], None] = refresh_tool) -> dict[str, Any]:
    row = delete_preset(api.data_dir(), name, book)
    refresh(api)
    api.cx.log(api.FOLDER, f"{book.what.lower()}: preset {row['name']} deleted")
    return {"deleted": row["name"], "presets": presets(api.data_dir(), book)}


def move_preset(api: Any, name: Any, to: Any, book: Book = VOICE, refresh: Callable[[Any], None] = refresh_tool) -> dict[str, Any]:
    was = str(name or "").strip()
    row = rename_preset(api.data_dir(), name, to, book)
    refresh(api)
    api.cx.log(api.FOLDER, f"{book.what.lower()}: preset {was} renamed {row['name']}")
    return {"preset": row, "presets": presets(api.data_dir(), book)}


def first_preset(api: Any, name: Any, book: Book = VOICE, refresh: Callable[[Any], None] = refresh_tool) -> dict[str, Any]:
    row = set_default_preset(api.data_dir(), name, book)
    refresh(api)
    api.cx.log(api.FOLDER, f"{book.what.lower()}: " + (f"preset {row['name']} is the default" if row else "no preset is the default"))
    return {"default": row["name"] if row else "", "presets": presets(api.data_dir(), book)}


def mount(router: Any, api: Any) -> None:
    """Put Voice Clean into the plugin: its tool in the registry (the Tools tab, Run tool, the commands and the axHub
    service all list it from there) and its routes."""
    from fastapi import HTTPException
    from fastapi.responses import FileResponse
    from starlette.concurrency import run_in_threadpool

    refresh_tool(api)
    api.PARTS["voiceClean"] = True

    async def call(fn: Callable[..., Any], *args: Any) -> dict[str, Any]:
        try:
            return {"ok": True, **await run_in_threadpool(fn, *args)}
        except VoiceCleanError as e:
            raise HTTPException(e.status, str(e)) from None
        except vc.VoiceCutError as e:
            raise HTTPException(400, str(e)) from None
        except Exception as e:  # noqa: BLE001 - the store's refusals carry their own status and words
            if hasattr(e, "status") and hasattr(e, "message"):
                raise HTTPException(e.status, e.message) from None
            raise

    @router.get("/voiceclean/status")
    async def voiceclean_status() -> dict:
        """Whether Voice Clean can run here, what it still needs, where its setup stands, and the numbers it runs with."""
        return await call(status, api.data_dir())

    @router.post("/voiceclean/setup")
    async def voiceclean_setup() -> dict:
        """Get what Voice Clean is missing (ffmpeg, its own Python with demucs and faster-whisper, the models) into the data folder."""
        return await call(begin_setup, api)

    @router.get("/voiceclean/presets")
    async def voiceclean_presets() -> dict:
        """Voice Clean's saved presets, with every setting a preset holds and its default."""
        return await call(presets_view, api)

    @router.post("/voiceclean/presets")
    async def voiceclean_preset_save(request: Request) -> dict:
        """Keep Voice Clean settings under a name as a preset (a name that is taken is replaced)."""
        b = await api._body(request)
        return await call(keep_preset, api, b.get("name"), b.get("settings"))

    @router.delete("/voiceclean/presets")
    async def voiceclean_preset_delete(name: str = "") -> dict:
        """Delete one of Voice Clean's presets."""
        return await call(drop_preset, api, name)

    @router.post("/voiceclean/presets/rename")
    async def voiceclean_preset_rename(request: Request) -> dict:
        """Give one of Voice Clean's presets another name."""
        b = await api._body(request)
        return await call(move_preset, api, b.get("name"), b.get("to"))

    @router.post("/voiceclean/presets/default")
    async def voiceclean_preset_default(request: Request) -> dict:
        """Make a preset the one Voice Clean's settings start from (no name: none)."""
        b = await api._body(request)
        return await call(first_preset, api, b.get("name"))

    @router.post("/voiceclean/wave")
    async def voiceclean_wave(request: Request) -> dict:
        """How loud a clip is over time (the waveform of the Configure Voice Cut dialog)."""
        b = await api._body(request)
        return await call(lambda: wave(api.store().get_file(b.get("folder"), b.get("name"))[0], api.data_dir(), b.get("bins")))

    @router.post("/voiceclean/plan")
    async def voiceclean_plan(request: Request) -> dict:
        """The parts a run with these settings would keep. The clip must have been listened to (voicecut/scan) first."""
        b = await api._body(request)
        return await call(planned, api, b.get("folder"), b.get("name"), b.get("settings"))

    @router.post("/voiceclean/preview")
    async def voiceclean_preview(request: Request) -> dict:
        """Start 30 seconds of the result with these settings (a job). Nothing lands next to the clip."""
        b = await api._body(request)
        return await call(start_preview, api, b.get("folder"), b.get("name"), b.get("settings"), b.get("start"))

    @router.get("/voiceclean/preview/{pid}")
    async def voiceclean_preview_job(pid: str) -> dict:
        """Where a preview stands: phase, progress, and how long the sound is when it is done."""
        return await call(preview_view, pid)

    @router.get("/voiceclean/preview/{pid}/audio")
    async def voiceclean_preview_audio(pid: str) -> Any:
        """The 30 seconds of a finished preview, to play."""
        try:
            file = await run_in_threadpool(preview_file, pid)
        except VoiceCleanError as e:
            raise HTTPException(e.status, str(e)) from None
        return FileResponse(file, media_type="audio/mp4", headers={"cache-control": "private, no-store"})

    @router.delete("/voiceclean/preview/{pid}")
    async def voiceclean_preview_stop(pid: str) -> dict:
        """Stop a preview that is waiting or running."""
        return await call(stop_preview, pid)


def begin_setup(api: Any) -> dict[str, Any]:
    """Start the setup for the plugin's data folder and answer the status (the routes and the axHub service run this)."""
    data = api.data_dir()
    start_setup(data, lambda text: api.cx.log(api.FOLDER, text))
    return status(data)


# ── by hand ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def main(argv: list[str] | None = None) -> int:
    import argparse
    import json
    ap = argparse.ArgumentParser(description="Voice Clean: the voice of a clip without its music, cleaned, boosted and written down.")
    ap.add_argument("command", choices=["status", "setup", "run"])
    ap.add_argument("clip", nargs="?")
    ap.add_argument("--data", required=True, help="Media Drop's data folder (its tools and models are kept there)")
    ap.add_argument("--out", help="where the files go (default: next to the clip)")
    ap.add_argument("--no-transcript", action="store_true")
    ap.add_argument("--cut-gaps", action="store_true")
    ap.add_argument("--preset", help="a saved preset to start from")
    ap.add_argument("--set", action="append", default=[], metavar="key=value", help="a setting of this run (musicRemoval, denoise, lowCut, highCut, boost, loudness, threshold, buffer, mergeGap, model, ...)")
    a = ap.parse_args(argv)
    data = Path(a.data)
    try:
        if a.command == "status":
            print(json.dumps(status(data), indent=2))
            return 0
        if a.command == "setup":
            got = setup(data, lambda step, message: print(message, flush=True))
            print(f"Got {' and '.join(got)}." if got else "Everything was already here.")
            return 0
        if not a.clip:
            ap.error("run needs a clip")
        given = dict(pair.split("=", 1) if "=" in pair else (pair, "") for pair in a.set)
        if a.no_transcript:
            given["transcribe"] = False
        if a.cut_gaps:
            given["cutGaps"] = True
        values = clean_values(given)
        if a.preset:
            preset = find_preset(data, a.preset)
            if not preset:
                raise VoiceCleanError(f"There is no preset {a.preset}.")
            values = with_preset(values, preset["settings"])
        if not status(data)["ready"]:
            setup(data, lambda step, message: print(message, flush=True))
        src = Path(a.clip).resolve()
        out_dir = Path(a.out).resolve() if a.out else src.parent
        out_dir.mkdir(parents=True, exist_ok=True)

        def free(name: str) -> str:
            p, n, cand = Path(name), 1, name
            while (out_dir / cand).exists():
                n += 1
                cand = f"{p.stem} ({n}){p.suffix}"
            return cand
        last = [""]

        def show(fraction: float, message: str) -> None:
            if message != last[0]:
                last[0] = message
                print(message, flush=True)
        out = run(src, out_dir, data, run_options(values), free_name=free, progress=show, preset=a.preset or "")
        for name in out["files"]:
            print(out_dir / name)
        return 0
    except (VoiceCleanError, vc.VoiceCutError) as e:
        print(f"voice clean: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
