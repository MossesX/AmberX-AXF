"""Captions: write down what is said in a video, as a transcript, a captions file and a copy with the captions on it.

A tool of Media Drop (media-tool@1) made of two steps of the voice clean-up Claude ran by hand on Dec 19 2026, as they
are in server/voiceclean.py and server/transcribe.py, with nothing of its own in between:

  1. ffmpeg -i clip -vn -ac 1 -ar 16000 v16.wav
  2. transcribe.py: faster-whisper 'medium', cpu int8, beam 5, VAD filter; `[mm:ss.ss - mm:ss.ss] text`, with
     `[unclear]` on a line whisper was not sure of
  3. the transcript's lines as captions (.srt): a long line becomes several, each at most two lines on screen
  4. ffmpeg -i clip -vf "subtitles=captions.ass:fontsdir=…"      (the same captions with their look: font, size, position)
         -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart captioned.mp4

What it makes lands next to the clip, and the clip is kept:
  <name>_transcript.txt     what was said, with times
  <name>_captions.srt       the captions file (any player and editor reads it)
  <name>_captioned.mp4      a copy of the video with the captions burned in               (a video, and when asked)

It runs on its own, on any video (or a recording: then there is no burned-in copy), and chained after Voice Clean:
with `cleanFirst` on, Voice Clean runs on the clip first (its defaults, or the preset named in `cleanPreset`; its
files land too) and the captions are made from, and burned onto, the video with the clean voice. Running it on a
file Voice Clean made does the same by hand.

Its settings (the tool's: the Configure Captions dialog, the commands and the axHub service). settings_spec()
declares every one with its limits; in short:
  transcription  model (whisper's size), language (or auto), translate (to English), words (names and words to expect),
                 unclearBelow + unclearMark (how sure whisper must be, and what happens to a line it was not sure of),
                 profanity (swear words masked), speakers (a dash where the speaker likely changes)
  timing         wordTiming (every word's own time), lineChars, lines, minDuration, maxDuration, gap, offset
  look           font, bold, size, color, outline + outlineColor, shadow, box + boxOpacity, position, margin, align,
                 karaoke + karaokeColor (each word lights up as it is said)
  output         burn (the copy with the captions burned in), srt, vtt, ass, transcript, namePattern, videoQuality
  Voice Clean    cleanFirst (run Voice Clean first and caption its video), cleanPreset (the preset that run uses)
  preset         start from a saved preset; savePreset: keep this run's settings under a name

Presets are kept like Voice Clean's (its code, server/voiceclean.py Book: one document, captions/presets.json in the
plugin's data folder, through the console's data layer), and the dialog's picture is made by the run's own code:
  GET    captions/presets            the presets, the settings and their defaults
  POST   captions/presets            keep settings under a name        { name, settings? }
  DELETE captions/presets            drop a preset                     name
  POST   captions/presets/rename     give a preset another name        { name, to }
  POST   captions/presets/default    make a preset the default         { name }   (no name: no default)
  POST   captions/preview            a frame of the clip with a caption drawn on it the way a run would (a PNG)
                                     { folder, name, settings?, at?, text? }

What it needs is Voice Clean's (ffmpeg and its own Python with faster-whisper, in the plugin's data folder; fetched
the first time by Voice Clean's setup), the whisper model (fetched by its first run) and a font: the console's
machine has none, so DejaVu Sans is fetched once into data/captions/fonts the way ffmpeg is (out of a wheel, here
matplotlib's, never installed). Everything is in the plugin's data folder, so removing the plugin removes it.
"""
from __future__ import annotations

import collections
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any, Callable

from fastapi import Request

from . import voiceclean as vclean
from . import voicecut as vc

TOOL_ID = "captions"

# Every number of a run, in one place. The whisper ones are Voice Clean's, but for the model: medium.
CAPTIONS: dict[str, Any] = {
    "whisperModel": "medium",
    "lineChars": 42, "lines": 2,                       # a caption is at most two lines of 42 letters
    "font": "DejaVu Sans", "marginV": 20,              # libass, on its 384x288 canvas
    "videoCodec": "libx264", "preset": "veryfast", "crf": 20, "pixFmt": "yuv420p",
    "size": "medium", "position": "bottom", "burn": True,
}
# libass sizes are on a 384x288 canvas whatever the video's size: 16 is ffmpeg's own.
SIZES: dict[str, tuple[str, int]] = {"small": ("Small", 12), "medium": ("Medium", 16), "large": ("Large", 22), "xlarge": ("Extra large", 28)}
# ASS alignment, numbered like a keypad: 2 bottom centre, 5 middle, 8 top (one less is left, one more is right).
POSITIONS: dict[str, tuple[str, int]] = {"bottom": ("Bottom", 2), "middle": ("Middle", 5), "top": ("Top", 8)}
ALIGNS: dict[str, tuple[str, int]] = {"left": ("Left", -1), "center": ("Centre", 0), "right": ("Right", 1)}
# The colours a caption can have: value: (label, red green blue).
COLORS: dict[str, tuple[str, str]] = {"white": ("White", "ffffff"), "yellow": ("Yellow", "ffe600"), "cyan": ("Cyan", "00e5ff"), "green": ("Green", "39ff14"),
                                      "orange": ("Orange", "ff9500"), "pink": ("Pink", "ff4fa3"), "red": ("Red", "ff3b30"), "black": ("Black", "000000")}
FONTS: dict[str, tuple[str, str, tuple[str, str]]] = {   # value: (label, the font's name, its files: plain and bold)
    "sans": ("Sans", "DejaVu Sans", ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf")),
    "serif": ("Serif", "DejaVu Serif", ("DejaVuSerif.ttf", "DejaVuSerif-Bold.ttf")),
    "mono": ("Typewriter", "DejaVu Sans Mono", ("DejaVuSansMono.ttf", "DejaVuSansMono-Bold.ttf")),
}
LANGUAGES: dict[str, str] = {"auto": "Work it out", "en": "English", "es": "Spanish", "fr": "French", "de": "German", "it": "Italian", "pt": "Portuguese",
                             "nl": "Dutch", "pl": "Polish", "ru": "Russian", "uk": "Ukrainian", "tr": "Turkish", "ar": "Arabic", "hi": "Hindi",
                             "zh": "Chinese", "ja": "Japanese", "ko": "Korean"}
UNCLEAR: dict[str, str] = {"transcript": "Mark it in the transcript", "captions": "Mark it in the captions too, with (?)",
                           "drop": "Leave the line out of the captions", "none": "Don't mark it"}
SWEARS = ("fuck", "shit", "bitch", "asshole", "bastard", "cunt")   # masked when the profanity filter is on, with what is built on them
SPEAKER_PAUSE = 1.0     # seconds of silence after which the next caption likely is another speaker
SAMPLE = "This is how your captions will look"

FONT_WHEEL = "matplotlib"
FONT_FILES = tuple(f for _, _, files in FONTS.values() for f in files)
FONT_ENDINGS = (".ttf", ".otf", ".ttc")
PREVIEW_WIDTH = 960

_LINE = re.compile(r"^\[(\d+):(\d{2}(?:\.\d+)?) - (\d+):(\d{2}(?:\.\d+)?)\] (.*?)(\s+\[unclear\])?\s*$")
_OUT_TIME = re.compile(r"^out_time_(?:us|ms)=(\d+)$")
_KEY_VALUE = re.compile(r"^[a-z_0-9]+=.*$")
_SWEAR = re.compile(r"\b(?:\w*(?:" + "|".join(SWEARS) + r")\w*)\b", re.IGNORECASE)

CaptionsError = vclean.VoiceCleanError


def home(data: Path) -> Path:
    return Path(data) / "captions"


# ── the captions themselves ─────────────────────────────────────────────────────────────────────────────────────────

def parse_transcript(text: str, unclear: bool = False) -> list[tuple]:
    """The lines of a transcript as transcribe.py writes them: [(start, end, text)], in seconds. The language line,
    empty lines and the [unclear] mark are left out. unclear: each line also says whether it carried the mark."""
    out = []
    for raw in text.splitlines():
        m = _LINE.match(raw.strip())
        if not m:
            continue
        start, end = int(m.group(1)) * 60 + float(m.group(2)), int(m.group(3)) * 60 + float(m.group(4))
        said = " ".join(m.group(5).split())
        if said and end > start:
            out.append((start, end, said, bool(m.group(6))) if unclear else (start, end, said))
    return out


def parse_words(text: str) -> dict[tuple[float, float], list[tuple[float, float, str]]]:
    """transcribe.py's --words-out file: the words of every thing said, by its (start, end) rounded like the transcript's."""
    out: dict[tuple[float, float], list[tuple[float, float, str]]] = {}
    at: list[tuple[float, float, str]] | None = None
    for raw in text.splitlines():
        cells = raw.split("\t")
        try:
            if cells[0] == "S" and len(cells) >= 5:
                at = out.setdefault((round(float(cells[1]), 2), round(float(cells[2]), 2)), [])
            elif cells[0] == "W" and len(cells) >= 4 and at is not None and float(cells[2]) >= float(cells[1]):
                at.append((float(cells[1]), float(cells[2]), cells[3]))
        except ValueError:
            continue
    return out


def wrap(text: str, width: int = CAPTIONS["lineChars"]) -> list[str]:
    """The words of a text as lines of at most `width` letters (a word longer than that keeps a line to itself)."""
    lines: list[str] = []
    for word in text.split():
        if lines and len(lines[-1]) + 1 + len(word) <= width:
            lines[-1] += " " + word
        else:
            lines.append(word)
    return lines


def cues(lines: list[tuple], width: int = CAPTIONS["lineChars"], rows: int = CAPTIONS["lines"]) -> list[tuple[float, float, str]]:
    """Captions from transcript lines: one that fits on `rows` lines is a caption as it is; a longer one becomes
    several, each with the share of the line's time that its letters are of the line."""
    out: list[tuple[float, float, str]] = []
    for start, end, said, *_ in lines:
        wrapped = wrap(said, width)
        parts = ["\n".join(wrapped[i:i + rows]) for i in range(0, len(wrapped), rows)]
        total = sum(len(p) for p in parts) or 1
        at = start
        for i, part in enumerate(parts):
            until = end if i == len(parts) - 1 else at + (end - start) * len(part) / total
            out.append((at, until, part))
            at = until
    return out


def word_cues(words: list[tuple[float, float, str]], width: int, rows: int) -> list[tuple]:
    """Captions from words that each carry their own time: filled word by word up to `rows` lines of `width` letters;
    a caption starts when its first word does and ends when its last one does. Each keeps its words (for karaoke)."""
    out: list[tuple] = []
    lines: list[str] = []
    held: list[tuple[float, float, str]] = []

    def close() -> None:
        if held:
            out.append((held[0][0], max(held[-1][1], held[0][0] + 0.05), "\n".join(lines), list(held)))
    for w in words:
        if lines and len(lines[-1]) + 1 + len(w[2]) <= width:
            lines[-1] += " " + w[2]
        elif len(lines) < rows:
            lines.append(w[2])
        else:
            close()
            lines, held = [w[2]], []
        held.append(w)
    close()
    return out


def mask(text: str) -> str:
    """Swear words with all but their first letter starred out."""
    return _SWEAR.sub(lambda m: m.group(0)[0] + "*" * (len(m.group(0)) - 1), text)


def build(lines: list[tuple], o: dict[str, Any], words: dict[tuple[float, float], list[tuple[float, float, str]]] | None = None) -> list[tuple]:
    """The captions of a run: transcript lines (start, end, text, unclear?) made into captions with the run's timing
    settings. Each is (start, end, text) or, when its words carry their own times, (start, end, text, words)."""
    width, rows = int(o["lineChars"]), int(o["lines"])
    out: list[tuple] = []
    last_end = None
    for line in lines:
        start, end, said = line[0], line[1], line[2]
        unsure = len(line) > 3 and bool(line[3])
        if unsure and o["unclearMark"] == "drop":
            continue
        if o["profanity"]:
            said = mask(said)
        own = (words or {}).get((round(start, 2), round(end, 2))) if o["wordTiming"] else None
        if own and o["profanity"]:
            own = [(a, b, mask(w)) for a, b, w in own]
        made = word_cues(own, width, rows) if own else cues([(start, end, said)], width, rows)
        if made and o["speakers"] and last_end is not None and start - last_end >= SPEAKER_PAUSE:
            made[0] = (made[0][0], made[0][1], "- " + made[0][2], *made[0][3:])
        if made and unsure and o["unclearMark"] == "captions":
            made[-1] = (made[-1][0], made[-1][1], made[-1][2] + " (?)", *made[-1][3:])
        out += made
        last_end = end
    # timing: moved by the offset, none longer than the longest, none shorter than the shortest where there is room,
    # and a gap before the next one
    off, low, high, gap = float(o["offset"]), float(o["minDuration"]), float(o["maxDuration"]), float(o["gap"])
    timed: list[tuple] = []
    for i, c in enumerate(out):
        a, b = c[0] + off, c[1] + off
        if b <= 0:
            continue
        a = max(0.0, a)
        nxt = out[i + 1][0] + off if i + 1 < len(out) else None
        if low > 0 and b - a < low:
            b = a + low
        if high > 0 and b - a > high:
            b = a + high
        if nxt is not None and b > nxt - gap:
            b = max(a + 0.05, nxt - gap)
        shifted = [(max(0.0, x + off), max(0.0, y + off), w) for x, y, w in c[3]] if len(c) > 3 else None
        timed.append((round(a, 3), round(b, 3), c[2], shifted) if shifted else (round(a, 3), round(b, 3), c[2]))
    return timed


def srt_time(seconds: float) -> str:
    ms = max(0, int(round(seconds * 1000)))
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def srt(captions: list[tuple]) -> str:
    """A captions file (.srt): numbered captions, each with its times and its one or two lines."""
    return "".join(f"{n}\n{srt_time(c[0])} --> {srt_time(c[1])}\n{c[2]}\n\n" for n, c in enumerate(captions, 1))


def vtt(captions: list[tuple]) -> str:
    """A captions file for the web (.vtt): the same captions, the way a browser's <track> reads them."""
    return "WEBVTT\n\n" + "".join(f"{srt_time(c[0]).replace(',', '.')} --> {srt_time(c[1]).replace(',', '.')}\n{c[2]}\n\n" for c in captions)


KIND_WORDS = {"transcript": ("transcript", ".txt"), "captions": ("captions", ".srt"), "vtt": ("captions", ".vtt"), "ass": ("captions", ".ass"), "video": ("captioned", ".mp4")}


def output_names(name: str, pattern: str = vclean.PIPELINE["namePattern"], preset: str = "") -> dict[str, str]:
    """What a run on `name` calls its files (before a number is added to a name that is taken): the pattern with the
    clip's name, the kind of file (transcript, captions, captioned), the preset and the date."""
    stem = name.rsplit(".", 1)[0] if "." in name.strip(".") else name
    said = {"name": stem, "preset": re.sub(r"[^\w .()-]+", "", preset).strip(), "date": time.strftime("%Y-%m-%d")}
    out = {}
    for kind, (word, ending) in KIND_WORDS.items():
        made = re.sub(r"\{([a-z]+)\}", lambda m: word if m.group(1) == "kind" else said.get(m.group(1), ""), pattern)
        out[kind] = (re.sub(r"\s+", " ", made).strip(" ._") or f"{stem}_{word}") + ending
    return out


# ── burning them in ─────────────────────────────────────────────────────────────────────────────────────────────────

def _filter_value(value: Any) -> str:
    """A value as ffmpeg takes it inside a filter graph: escaped once for the filter's options, once for the graph."""
    once = re.sub(r"([\\':])", r"\\\1", str(value))
    return re.sub(r"([\\'\[\],;])", r"\\\1", once)


def ass_color(name: str, opacity: float = 100) -> str:
    """A colour as ASS writes it: &H, how see-through it is (left out when it is not), then blue green red."""
    rgb = COLORS[name][1]
    alpha = round(255 * (1 - max(0.0, min(100.0, float(opacity))) / 100))
    return f"&H{(alpha << 24) | int(rgb[4:6] + rgb[2:4] + rgb[0:2], 16):x}"


def style(size: str = CAPTIONS["size"], position: str = CAPTIONS["position"], look: dict[str, Any] | None = None) -> str:
    """The look of the burned-in captions, as an ASS style line. With no look given it is the one ffmpeg gives an
    .srt (white, a thin black outline), with the font, the size and the position of this run; a look (the run's
    settings) says the font, bold, the colours, the outline, the shadow, the box behind the words, the margin and
    the side. With karaoke on, the words wait in the caption's colour and turn the karaoke colour as they are said."""
    k = look or {}
    font = FONTS[k.get("font", "sans")][1] if look else CAPTIONS["font"]
    text = ass_color(k.get("color", "white"))
    sung = ass_color(k["karaokeColor"]) if k.get("karaoke") else text
    box = bool(k.get("box"))
    back = ass_color("black", k.get("boxOpacity", 60)) if box else "&H0"
    align = POSITIONS[position][1] + ALIGNS[k.get("align", "center")][1]
    return (f"Style: Default,{font},{SIZES[size][1]},{sung},{text},{ass_color(k.get('outlineColor', 'black'))},{back},{-1 if k.get('bold') else 0},0,0,0,100,100,0,0,"
            f"{4 if box else 1},{float(k.get('outline', 1)):g},{float(k.get('shadow', 0)):g},{align},10,10,{float(k.get('margin', CAPTIONS['marginV'])):g},1")


def ass_time(seconds: float) -> str:
    cs = max(0, int(round(seconds * 100)))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


_PLAIN = str.maketrans({"{": "(", "}": ")", "\\": "/"})   # in ASS these start a styling tag


def _sung(c: tuple) -> str:
    """One caption's text with a karaoke tag in front of every word: how long that word is sung, in hundredths of a
    second. Words with their own times use them; without, the caption's time is shared by the words' lengths."""
    a, b, text = c[0], c[1], c[2]
    rows = [row.split() for row in text.split("\n")]
    flat = [w for row in rows for w in row]
    own = c[3] if len(c) > 3 and c[3] and len(c[3]) == len(flat) else None
    total = sum(len(w) for w in flat) or 1
    out, i, at = [], 0, a
    for row in rows:
        cells = []
        for w in row:
            until = (own[i + 1][0] if i + 1 < len(flat) else b) if own else at + (b - a) * len(w) / total
            cells.append(f"{{\\k{max(1, int(round((until - at) * 100)))}}}{w.translate(_PLAIN)}")
            at, i = until, i + 1
        out.append(" ".join(cells))
    return "\\N".join(out)


def ass(captions: list[tuple], size: str = CAPTIONS["size"], position: str = CAPTIONS["position"], look: dict[str, Any] | None = None) -> str:
    """The captions with their look, as ffmpeg's subtitles filter draws them (.ass). The look is written here and not
    handed to the filter as force_style: libass versions read a forced Alignment in two different numberings."""
    head = ("[Script Info]\nScriptType: v4.00+\nPlayResX: 384\nPlayResY: 288\nScaledBorderAndShadow: yes\n\n"
            "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
            "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
            f"{style(size, position, look)}\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
    karaoke = bool(look and look.get("karaoke"))
    return head + "".join(f"Dialogue: 0,{ass_time(c[0])},{ass_time(c[1])},Default,,0,0,0,,"
                          f"{_sung(c) if karaoke else c[2].translate(_PLAIN).replace(chr(10), chr(92) + 'N')}\n" for c in captions)


def burn_filter(captions_file: Path, fonts: Path) -> str:
    """Step 4's video filter."""
    return f"subtitles=filename={_filter_value(captions_file)}:fontsdir={_filter_value(fonts)}"


def burn_command(src: Path, captions_file: Path, fonts: Path, out: Path, crf: int = CAPTIONS["crf"]) -> list[Any]:
    """Step 4's ffmpeg arguments (after the program's name): the picture is made again with the captions on it, the
    sound is the clip's (as AAC, which every mp4 takes)."""
    return ["-i", src, "-vf", burn_filter(captions_file, fonts), "-map", "0:v:0", "-map", "0:a?",
            "-c:v", CAPTIONS["videoCodec"], "-preset", CAPTIONS["preset"], "-crf", str(crf), "-pix_fmt", CAPTIONS["pixFmt"],
            "-c:a", "aac", "-b:a", vclean.PIPELINE["audioBitrate"], "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", out]


def fonts_dir(data: Path) -> Path:
    return home(data) / "fonts"


def has_font(data: Path, family: str | None = None) -> bool:
    """True when a font is in the data folder (family: that one, plain and bold)."""
    d = fonts_dir(data)
    if family:
        return all((d / f).is_file() for f in FONTS[family][2])
    return d.is_dir() and any(p.suffix.lower() in FONT_ENDINGS for p in d.iterdir())


def fetch_font(dest: Path, python: str = sys.executable) -> list[str]:
    """`pip download --no-deps matplotlib`, then copy the DejaVu fonts it carries into `dest` (the way Voice Cut gets
    ffmpeg: out of a wheel, nothing installed). Answers the font files it got."""
    dest.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="font-", dir=str(dest.parent)))
    try:
        r = subprocess.run([python, "-m", "pip", "download", "--no-deps", "--only-binary", ":all:", "--disable-pip-version-check", "-q",
                            FONT_WHEEL, "-d", str(tmp)], capture_output=True, timeout=900)
        if r.returncode != 0:
            raise CaptionsError(f"pip download {FONT_WHEEL} (for the captions' font) failed: {(r.stderr or b'').decode(errors='replace')[-500:]}")
        got = []
        for wheel in tmp.glob("*.whl"):
            with zipfile.ZipFile(wheel) as z:
                for inside in z.namelist():
                    name = inside.rsplit("/", 1)[-1]
                    if name in FONT_FILES:
                        part = dest / f".{name}.part"
                        with z.open(inside) as src, open(part, "wb") as dst:
                            shutil.copyfileobj(src, dst)
                        part.replace(dest / name)
                        got.append(name)
        if FONT_FILES[0] not in got:
            raise CaptionsError(f"the {FONT_WHEEL} wheel carries no {FONT_FILES[0]}")
        return sorted(got)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def status(data: Path) -> dict[str, Any]:
    """What Captions has and what it still needs, in plain words. Asking writes nothing."""
    vc.use_tools_dir(Path(data) / "tools")
    need = []
    if not vc.ffmpeg():
        need.append("ffmpeg")
    if not vclean.python(data):
        need.append(f"Voice Clean's voice tools (faster-whisper, {vclean.SIZE_NOTE})")
    if not has_font(data):
        need.append("a font for the burned-in captions")
    return {"ready": not need, "need": need, "font": has_font(data), "fonts": str(fonts_dir(data)), "captions": CAPTIONS}


# ── the settings of a run ───────────────────────────────────────────────────────────────────────────────────────────

def settings_spec() -> list[dict[str, Any]]:
    """Every setting of a run (media-tool@1 settings). The Configure Captions dialog groups them by key
    (web/captions.ts SECTIONS); the order here is the order inside a group."""
    num, pick, flag = vclean._num, vclean._pick, vclean._flag
    return [
        # transcription
        pick("model", "Transcript model size", CAPTIONS["whisperModel"], vclean.WHISPER_MODELS, "A bigger model hears more and takes longer; one that is not here yet is fetched the first time it is used."),
        pick("language", "Language spoken", "auto", LANGUAGES, "The language of the clip. Work it out lets whisper listen to the start and decide."),
        flag("translate", "Translate to English", False, "Write the captions in English, whatever language is spoken."),
        {"key": "words", "label": "Custom words and names", "kind": "text", "default": "",
         "description": "Names, places and unusual words to expect, with commas between, so they are spelled right (Cranston, AmberX, Coolify)."},
        num("unclearBelow", "Unclear-word threshold", vclean.PIPELINE["unclearBelow"], -3, 0, 0.1, "", "How sure whisper must be of a line. Closer to 0 marks more lines as unclear; -3 marks almost none."),
        pick("unclearMark", "A line it was not sure of", "transcript", UNCLEAR, "What happens to a line under the threshold: [unclear] after it in the transcript, (?) after it in the captions too, left out of the captions, or nothing."),
        flag("profanity", "Profanity filter", False, "Swear words keep their first letter and the rest is starred out, in the transcript and the captions."),
        flag("speakers", "Speaker labels", False, "Start a caption with a dash where the speaker likely changes (after a pause of a second or more). It marks the change; it does not tell the voices apart or name them."),
        # timing
        flag("wordTiming", "Word-level timing", False, "Time every word on its own, so a caption shows exactly while its words are said (and karaoke follows each word). Takes a little longer."),
        num("lineChars", "Most letters on a line", CAPTIONS["lineChars"], 16, 80, 1, "", "A line of a caption is at most this long."),
        num("lines", "Lines in a caption", CAPTIONS["lines"], 1, 3, 1, "", "A caption is at most this many lines."),
        num("minDuration", "Shortest caption", 0, 0, 5, 0.1, " s", "A caption stays at least this long where there is room before the next one. 0 leaves it as it was said."),
        num("maxDuration", "Longest caption", 0, 0, 20, 0.5, " s", "A caption is taken off after this long. 0 leaves it up as long as it was said."),
        num("gap", "Gap between captions", 0, 0, 2, 0.05, " s", "The time with nothing on screen between one caption and the next."),
        num("offset", "Timing offset", 0, -10, 10, 0.05, " s", "Every caption this much later (or earlier, below 0), for a clip whose sound runs ahead of or behind its picture."),
        # look
        pick("font", "Font", "sans", FONTS, "The font of the burned-in captions."),
        flag("bold", "Bold", False, "Draw the captions in the font's bold cut."),
        {"key": "size", "label": "Caption size", "kind": "choice", "default": CAPTIONS["size"], "options": [{"value": k, "label": v[0]} for k, v in SIZES.items()],
         "description": "How big the burned-in captions are. Medium reads well on a phone; the sizes follow the video's height."},
        pick("color", "Color", "white", COLORS, "The colour of the words."),
        num("outline", "Outline", 1, 0, 4, 0.5, "", "How thick the line around the letters is. 0 draws none."),
        pick("outlineColor", "Outline color", "black", COLORS, "The colour of the line around the letters."),
        num("shadow", "Shadow", 0, 0, 4, 0.5, "", "How far the shadow falls behind the letters. 0 draws none."),
        flag("box", "Background box", False, "A dark box behind the words, so they read on any picture."),
        num("boxOpacity", "Background box opacity", 60, 0, 100, 5, " %", "How solid the box is. 100 hides the picture behind it. Only read when the box is on."),
        {"key": "position", "label": "Caption position", "kind": "choice", "default": CAPTIONS["position"], "options": [{"value": k, "label": v[0]} for k, v in POSITIONS.items()],
         "description": "Where the burned-in captions sit on the picture."},
        num("margin", "Margin", CAPTIONS["marginV"], 0, 100, 1, "", "How far the captions sit from the edge of the picture they are nearest to (on a picture 288 high)."),
        pick("align", "Alignment", "center", ALIGNS, "Which side the lines of a caption are set against."),
        flag("karaoke", "Word-by-word highlight", False, "Each word turns the highlight colour as it is said. Sharper with Word-level timing on."),
        pick("karaokeColor", "Highlight color", "yellow", COLORS, "The colour a word turns once it is said. Only read when the highlight is on."),
        # output
        {"key": "burn", "label": "Make a copy with the captions burned in", "kind": "toggle", "default": CAPTIONS["burn"],
         "description": "On: a copy of the video with the captions on the picture, for places that show no captions file. Off: only the files below."},
        flag("srt", "SRT captions file", True, "The captions file every player and editor reads."),
        flag("vtt", "VTT captions file", False, "The captions file a web page's video reads."),
        flag("ass", "ASS captions file", False, "The captions with their look (font, colours, position, karaoke), for a player or an editor that draws them itself."),
        flag("transcript", "Plain transcript", True, "What was said, each line with its time, as a text file."),
        {"key": "namePattern", "label": "File name pattern", "kind": "text", "default": vclean.PIPELINE["namePattern"],
         "description": "How the new files are named: {name} is the clip's name, {kind} the kind of file (transcript, captions, captioned), {preset} the preset and {date} today."},
        pick("videoQuality", "Video quality", vclean.PIPELINE["videoQuality"], vclean.VIDEO_QUALITY, "How the picture of the burned-in copy is written."),
        # Voice Clean first
        {"key": "cleanFirst", "label": "Run Voice Clean first", "kind": "toggle", "default": False,
         "description": "Take the voice out of the music and noise first (Voice Clean), then caption the video with the clean voice. Voice Clean's files land too."},
        {"key": "cleanPreset", "label": "Voice Clean preset", "kind": "text", "default": "",
         "description": "The name of the Voice Clean preset that run uses. Empty: Voice Clean's defaults. Only read when Run Voice Clean first is on."},
    ]


def defaults() -> dict[str, Any]:
    return {s["key"]: s["default"] for s in settings_spec()}


def clean_values(given: Any, base: dict[str, Any] | None = None) -> dict[str, Any]:
    """Captions' settings, checked."""
    try:
        out = vclean.check_values(settings_spec(), given, base, "Captions")
    except CaptionsError as e:
        raise CaptionsError(str(e).replace("Captions has no setting", "Captions has no option"), e.status) from None
    out["namePattern"] = vclean.name_pattern(out["namePattern"])
    return out


def options(given: dict[str, Any] | None = None) -> dict[str, Any]:
    """The choices of one run, each checked: what was given on top of the defaults (a left-out or None one is its default)."""
    return clean_values({k: v for k, v in (given or {}).items() if v is not None})


BOOK = vclean.Book("Captions", "captions", clean_values)


# ── one run ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def run(src: Path, out_dir: Path, data: Path, opts: dict[str, Any] | None = None,
        free_name: Callable[[str], str] | None = None,
        progress: Callable[[float, str], None] = lambda fraction, message: None,
        cancelled: Callable[[], bool] | None = None, named: str | None = None, preset: str = "") -> dict[str, Any]:
    """Captions for one clip. `named`: the file its outputs are named after (the clip Voice Clean ran on, when `src`
    is the video Voice Clean made of it). Answers {"files": [names in out_dir], "made": {kind: name}, "transcript":
    text, "cues": how many captions, "duration", "video", "notes": [...]}. Nothing is left in out_dir when it fails or
    is stopped: the files are made in a work folder and moved in at the end."""
    src, out_dir, data = Path(src), Path(out_dir), Path(data)
    o = options(opts)
    if not (o["burn"] or o["srt"] or o["vtt"] or o["ass"] or o["transcript"]):
        raise CaptionsError("Every output is switched off: there is nothing to make.", 400)
    vc.use_tools_dir(data / "tools")
    ff, py = vc.ffmpeg(), vclean.python(data)
    if not ff or not py:
        raise CaptionsError(f"Captions needs {', '.join(n for n in status(data)['need'] if 'font' not in n)}: run Voice Clean's setup first.")
    env = vclean._env(data)
    P = vclean.PIPELINE
    try:
        dur, video = vc.probe(src)
    except vc.VoiceCutError as e:
        raise CaptionsError(str(e)) from None
    work_root = home(data) / "work"
    work_root.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="run-", dir=str(work_root)))
    quiet = [ff, "-v", "error", "-nostdin", "-y"]
    notes: list[str] = []
    burning = bool(o["burn"] and video)
    share = 0.6 if burning else 0.97   # how much of the bar the transcript takes
    try:
        # 1 + 2. what was said: Voice Clean's transcript step, with this run's model, language and words
        progress(0.01, "Taking the sound out of the clip")
        v16 = work / "v16.wav"
        vclean._spawn([*quiet, "-i", src, "-vn", "-ac", "1", "-ar", "16000", v16], cancelled=cancelled, what="ffmpeg (the clip's sound)")
        text = work / "transcript.txt"
        timed = work / "words.tsv"
        said = f"Writing down what was said (the first run fetches the {o['model']} model)"
        progress(0.02, said)

        def heard(line: str) -> None:
            m = vclean._PROGRESS.match(line)
            if m and float(m.group(2)) > 0:
                progress(0.02 + (share - 0.02) * min(1.0, float(m.group(1)) / float(m.group(2))), "Writing down what was said")
        more = [*(["--language", o["language"]] if o["language"] != "auto" else []), *(["--translate"] if o["translate"] else []),
                *(["--prompt", o["words"]] if o["words"] else []), *(["--words-out", timed] if o["wordTiming"] else [])]
        unsure = -99.0 if o["unclearMark"] == "none" else o["unclearBelow"]
        vclean._spawn([py, Path(__file__).with_name("transcribe.py"), "--audio", v16, "--out", text, "--model", o["model"], "--device", P["whisperDevice"],
                       "--compute", P["whisperCompute"], "--beam", str(P["beam"]), "--unclear", f"{unsure:g}", "--models", vclean._whisper_dir(data),
                       *([] if P["vad"] else ["--no-vad"]), *more], env=env, on_line=heard, cancelled=cancelled, what="whisper")
        transcript = text.read_text(encoding="utf-8")
        if o["profanity"]:
            transcript = mask(transcript)
            text.write_text(transcript, encoding="utf-8")
        made: dict[str, Path] = {"transcript": text} if o["transcript"] else {}

        # 3. the captions, and the files of them that were asked for
        words = parse_words(timed.read_text(encoding="utf-8")) if o["wordTiming"] and timed.is_file() else None
        if o["wordTiming"] and not words:
            notes.append("The words came without their own times, so each caption shares its line's time.")
        captions = build(parse_transcript(transcript, unclear=True), o, words)
        look = work / "captions.ass"
        if captions:
            look.write_text(ass(captions, o["size"], o["position"], o), encoding="utf-8")
            for kind, wanted, body in (("captions", o["srt"], srt), ("vtt", o["vtt"], vtt)):
                if wanted:
                    made[kind] = work / f"captions{KIND_WORDS[kind][1]}"
                    made[kind].write_text(body(captions), encoding="utf-8")
        else:
            notes.append("Nothing was said, so there are no captions.")

        # 4. the copy with the captions burned in
        if o["burn"] and not video:
            notes.append("A recording has no picture, so there is no burned-in copy.")
        if burning and captions:
            progress(share, "Burning the captions into a copy of the video")
            if not has_font(data, o["font"]):
                fetch_font(fonts_dir(data), py)
            burned = work / "captioned.mp4"
            errors: collections.deque[str] = collections.deque(maxlen=8)

            def drawn(line: str) -> None:
                m = _OUT_TIME.match(line)
                if m and dur > 0:
                    progress(share + (0.99 - share) * min(1.0, int(m.group(1)) / 1e6 / dur), "Burning the captions into a copy of the video")
                elif not _KEY_VALUE.match(line):
                    errors.append(line)
            try:
                vclean._spawn([*quiet, *burn_command(src, look, fonts_dir(data), burned, vclean.VIDEO_QUALITY[o["videoQuality"]][1])], on_line=drawn, cancelled=cancelled,
                              what="ffmpeg (burning the captions in)")
            except CaptionsError as e:
                raise CaptionsError(f"ffmpeg (burning the captions in) failed: {' | '.join(errors)[-1500:]}" if errors else str(e)) from None
            made["video"] = burned
        if captions and o["ass"]:
            made["ass"] = look

        if cancelled and cancelled():
            raise vclean.Cancelled()
        names = output_names(named or src.name, o["namePattern"], preset)
        landed: dict[str, str] = {}
        for kind in ("transcript", "captions", "vtt", "ass", "video"):
            if kind in made:
                name = free_name(names[kind]) if free_name else names[kind]
                shutil.move(str(made[kind]), str(out_dir / name))
                landed[kind] = name
        return {"files": list(landed.values()), "made": landed, "transcript": transcript, "cues": len(captions),
                "duration": round(dur, 3), "video": video, "notes": notes}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def preview(src: Path, data: Path, settings: Any = None, at: Any = None, text: Any = None) -> bytes:
    """A frame of the clip with a caption drawn on it the way a run with these settings would draw it: the same .ass
    (style, wrapping, karaoke) through the same ffmpeg filter and the same font. A PNG, at most 960 wide. at: the
    second of the clip the frame is taken from (none: a tenth of the way in); text: the caption (none: a sample).
    A recording has no picture: the caption is drawn on black. With karaoke on, half the words are lit."""
    src, data = Path(src), Path(data)
    o = clean_values(settings)
    vc.use_tools_dir(data / "tools")
    ff = vc.ffmpeg()
    if not ff:
        raise CaptionsError("The preview needs ffmpeg: use Get what's missing first.", 503)
    try:
        dur, video = vc.probe(src)
    except vc.VoiceCutError as e:
        raise CaptionsError(str(e)) from None
    try:
        when = max(0.0, float(dur * 0.1 if at in (None, "") else at))
    except (TypeError, ValueError):
        raise CaptionsError("at is a number of seconds.", 400) from None
    when = min(when, max(0.0, dur - 0.2)) if dur > 0 else when
    said = " ".join(str(text or "").split())[:300] or SAMPLE
    if not has_font(data, o["font"]):
        fetch_font(fonts_dir(data), vclean.python(data) or sys.executable)
    shown = build([(0.0, 10.0, said)], {**o, "wordTiming": False, "speakers": False, "offset": 0, "minDuration": 0, "maxDuration": 0, "gap": 0})[:1]
    work_root = home(data) / "work"
    work_root.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="preview-", dir=str(work_root)))
    try:
        look = work / "preview.ass"
        look.write_text(ass(shown, o["size"], o["position"], o), encoding="utf-8")
        source = ["-ss", f"{when:.3f}", "-i", str(src)] if video else ["-f", "lavfi", "-i", "color=c=black:s=1280x720:r=5"]
        # the frame is given the time 5 s, the middle of the caption, so karaoke shows half the words lit
        graph = f"scale='min({PREVIEW_WIDTH},iw)':-2,setpts=PTS-STARTPTS+5/TB,{burn_filter(look, fonts_dir(data))}"
        r = subprocess.run([ff, "-v", "error", "-nostdin", *source, "-frames:v", "1", "-vf", graph, "-an", "-f", "image2pipe", "-c:v", "png", "-"],
                           capture_output=True, timeout=120)
        if r.returncode != 0 or not r.stdout:
            raise CaptionsError(f"ffmpeg could not draw the preview: {r.stderr.decode(errors='replace')[-500:] or 'no picture came out'}")
        return r.stdout
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ── Captions as a tool of Media Drop (media-tool@1) ─────────────────────────────────────────────────────────────────

def tool(api: Any) -> dict[str, Any]:
    """Captions as a tool: api is the plugin's server module (its data folder, its log). Its Preset choice lists the
    presets saved right now and its settings start from the default one, so the tool is registered again whenever
    they change (refresh_tool)."""
    from .tools import ToolCancelled, ToolError

    def run_tool(ctx: Any) -> dict[str, Any]:
        data = api.data_dir()
        s = ctx.settings
        try:
            o = clean_values({k: v for k, v in s.items() if k not in ("preset", "savePreset")})
            named = str(s.get("preset") or vclean.CUSTOM)
            if named != vclean.CUSTOM:
                preset = vclean.find_preset(data, named, BOOK)
                if not preset:
                    raise CaptionsError(f"There is no preset {named}.", 404)
                o = vclean.with_preset(o, preset["settings"], defaults())
            keep = str(s.get("savePreset") or "").strip()
            if keep:
                kept = vclean.save_preset(data, keep, o, BOOK)
                refresh_tool(api)
                api.cx.log(api.FOLDER, f"captions: preset {kept['name']} saved")
            chained = bool(o["cleanFirst"])
            clean_values_ = None
            if chained:
                clean_values_ = vclean.defaults()
                wanted = str(o["cleanPreset"] or "").strip()
                if wanted:
                    preset = vclean.find_preset(data, wanted)
                    if not preset:
                        raise CaptionsError(f"There is no Voice Clean preset {wanted}.", 404)
                    clean_values_ = vclean.with_preset(clean_values_, preset["settings"])
                clean_values_["transcribe"] = False   # Captions writes the transcript itself
        except CaptionsError as e:
            raise ToolError(str(e), e.status) from None
        while not vclean._one.acquire(timeout=0.5):   # whisper takes every core, like Voice Clean
            ctx.progress(0.0, "Waiting for another Voice Clean or Captions to finish")
            if ctx.cancelled():
                raise ToolCancelled()
        try:
            if not vclean.status(data)["ready"]:
                ctx.progress(0.0, f"Getting what Captions needs (first time only: {vclean.SIZE_NOTE})")
                got = vclean.setup(data, lambda step, message: ctx.progress(0.0, f"{message} (first time only)"), ctx.cancelled, models=chained)
                if got:
                    api.cx.log(api.FOLDER, f"captions: got {' and '.join(got)}")
            src, cleaned, first = ctx.path, None, 0.0
            if chained:
                first = 0.55
                cleaned = vclean.run(ctx.path, ctx.out_dir, data, vclean.run_options(clean_values_), free_name=ctx.free_name,
                                     progress=lambda f, m: ctx.progress(first * f, f"Voice Clean: {m}"), cancelled=ctx.cancelled)
                # what Voice Clean made of the clip: the version without the silent parts when its preset cuts them
                kind = next(k for k in ("cut", "video", "voice") if k in cleaned["made"])
                src = ctx.out_dir / cleaned["made"][kind]
            out = run(src, ctx.out_dir, data, o, free_name=ctx.free_name, progress=lambda f, m: ctx.progress(first + (1 - first) * f, m),
                      cancelled=ctx.cancelled, named=ctx.name, preset=keep or ("" if named == vclean.CUSTOM else named))
        except vclean.Cancelled:
            raise ToolCancelled() from None
        except CaptionsError as e:
            raise ToolError(str(e)) from None
        finally:
            vclean._one.release()
        files = [*(cleaned["files"] if cleaned else []), *out["files"]]
        said = f"Saved {', '.join(files)}" + "".join(f" {n}" for n in out["notes"])
        return {"files": files, "text": out["transcript"], "message": said,
                "data": {"made": out["made"], "captions": out["cues"], "duration": out["duration"], "video": out["video"], "settings": o, "preset": named,
                         **({"savedPreset": kept["name"]} if keep else {}),
                         **({"voiceClean": {"made": cleaned["made"], "settings": clean_values_, "captioned": src.name}} if cleaned else {})}}

    return {
        "id": TOOL_ID, "name": "Captions", "icon": "type", "order": 30,
        "description": "Writes down what is said in a video and makes captions of it: a transcript with times, a captions file (.srt) and a copy of the video "
                       "with the captions burned in. Runs on its own, or after Voice Clean in one go.",
        "accepts": ["video/*", "audio/*", ".mkv", ".mov", ".m4v", ".opus"],
        "settings": vclean.preset_settings(settings_spec(), vclean.presets(api.data_dir(), BOOK), "Captions"),
        "outputs": {"kind": "files", "description": "Next to the clip: <name>_transcript.txt (what was said, with times), <name>_captions.srt (the captions file) and, "
                                                    "for a video with the burned-in copy on, <name>_captioned.mp4. The clip is kept."},
        "run": run_tool,
    }


def refresh_tool(api: Any) -> None:
    """Register the tool again, so its Preset choice lists the presets as they are now."""
    api.TOOLS.register(tool(api), api.FOLDER)


def mount(router: Any, api: Any) -> None:
    """Put Captions into the plugin: its tool in the registry (the Tools tab, Run tool, the commands and the axHub
    service all list it from there), its preset routes and the dialog's preview. It is run like every tool (tools/run)."""
    from fastapi import HTTPException
    from fastapi.responses import Response
    from starlette.concurrency import run_in_threadpool

    refresh_tool(api)
    api.PARTS["captions"] = True

    async def call(fn: Callable[..., Any], *args: Any) -> Any:
        try:
            return await run_in_threadpool(fn, *args)
        except CaptionsError as e:
            raise HTTPException(e.status, str(e)) from None
        except Exception as e:  # noqa: BLE001 - the store's refusals carry their own status and words
            if hasattr(e, "status") and hasattr(e, "message"):
                raise HTTPException(e.status, e.message) from None
            raise

    @router.get("/captions/presets")
    async def captions_presets() -> dict:
        """Captions' saved presets, with every setting a preset holds and its default."""
        return {"ok": True, **await call(vclean.presets_view, api, BOOK, settings_spec)}

    @router.post("/captions/presets")
    async def captions_preset_save(request: Request) -> dict:
        """Keep Captions settings under a name as a preset (a name that is taken is replaced)."""
        b = await api._body(request)
        return {"ok": True, **await call(vclean.keep_preset, api, b.get("name"), b.get("settings"), BOOK, refresh_tool)}

    @router.delete("/captions/presets")
    async def captions_preset_delete(name: str = "") -> dict:
        """Delete one of Captions' presets."""
        return {"ok": True, **await call(vclean.drop_preset, api, name, BOOK, refresh_tool)}

    @router.post("/captions/presets/rename")
    async def captions_preset_rename(request: Request) -> dict:
        """Give one of Captions' presets another name."""
        b = await api._body(request)
        return {"ok": True, **await call(vclean.move_preset, api, b.get("name"), b.get("to"), BOOK, refresh_tool)}

    @router.post("/captions/presets/default")
    async def captions_preset_default(request: Request) -> dict:
        """Make a preset the one Captions' settings start from (no name: none)."""
        b = await api._body(request)
        return {"ok": True, **await call(vclean.first_preset, api, b.get("name"), BOOK, refresh_tool)}

    @router.post("/captions/preview")
    async def captions_preview(request: Request) -> Any:
        """A frame of the clip with a caption drawn on it the way a run with these settings would (a PNG)."""
        b = await api._body(request)
        png = await call(lambda: preview(api.store().get_file(b.get("folder"), b.get("name"))[0], api.data_dir(), b.get("settings"), b.get("at"), b.get("text")))
        return Response(png, media_type="image/png", headers={"cache-control": "private, no-store"})
