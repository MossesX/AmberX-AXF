"""Voice Clean's transcript: faster-whisper over the cleaned voice, one line per thing said, with its time.

The script Claude ran by hand on Dec 19 2026 (transcribe.py in the working folder), with its numbers as arguments:
the 'small' model on the CPU (int8), beam 5, the VAD filter on. A line is `[mm:ss.ss - mm:ss.ss] text`, and a line
whisper was not sure of (its avg_logprob under -1.0) ends with `[unclear]`.

It runs in Voice Clean's own Python (the venv in the plugin's data folder, where faster-whisper and soundfile are),
never in the console's: server/voiceclean.py starts it as a program. The audio is handed to whisper as samples read
with soundfile (16 kHz mono, made by ffmpeg), so whisper's own decoder is not used.

    python transcribe.py --audio v16.wav --out transcript.txt [--model small] [--compute int8] [--beam 5]
                         [--no-vad] [--unclear -1.0] [--models <folder the model is kept in>] [--fetch-only]
                         [--language en] [--translate] [--prompt "names and words to expect"] [--words-out words.tsv]

Captions asks for more (server/captions.py): the language instead of guessing it, a translation to English, words
and names to expect, and --words-out, a second file with every word's own time, one line per thing said
(`S <start> <end> <avg_logprob> <text>`) followed by its words (`W <start> <end> <word>`), tab separated.

While it works it prints `progress <seconds done> <seconds in all>` lines, which the server reads for its bar.
"""
from __future__ import annotations

import argparse
import sys

RATE = 16000
DEFAULTS = {"model": "small", "device": "cpu", "compute": "int8", "beam": 5, "vad": True, "unclear": -1.0}


def stamp(seconds: float) -> str:
    """mm:ss.ss (minutes keep counting past 59)."""
    return f"{int(seconds // 60):02d}:{seconds % 60:05.2f}"


def line(start: float, end: float, text: str, avg_logprob: float, unclear: float = DEFAULTS["unclear"]) -> str:
    """One line of the transcript; `[unclear]` at its end when whisper was not sure of it."""
    flag = "  [unclear]" if avg_logprob < unclear else ""
    return f"[{stamp(start)} - {stamp(end)}] {text.strip()}{flag}"


def header(language: str, probability: float) -> str:
    return f"language: {language} ({probability:.2f})\n\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Transcribe a 16 kHz mono recording with timestamps and [unclear] marks.")
    ap.add_argument("--audio")
    ap.add_argument("--out")
    ap.add_argument("--model", default=DEFAULTS["model"])
    ap.add_argument("--device", default=DEFAULTS["device"])
    ap.add_argument("--compute", default=DEFAULTS["compute"])
    ap.add_argument("--beam", type=int, default=DEFAULTS["beam"])
    ap.add_argument("--no-vad", action="store_true")
    ap.add_argument("--unclear", type=float, default=DEFAULTS["unclear"])
    ap.add_argument("--models", default=None, help="the folder the whisper model is kept in")
    ap.add_argument("--fetch-only", action="store_true", help="get the model and stop")
    ap.add_argument("--language", default=None, help="the language spoken (none: whisper works it out)")
    ap.add_argument("--translate", action="store_true", help="write it down in English, whatever was spoken")
    ap.add_argument("--prompt", default=None, help="words and names to expect")
    ap.add_argument("--words-out", default=None, help="also write every word with its own time to this file")
    a = ap.parse_args(argv)

    from faster_whisper import WhisperModel
    m = WhisperModel(a.model, device=a.device, compute_type=a.compute, download_root=a.models)
    if a.fetch_only:
        return 0
    if not a.audio or not a.out:
        ap.error("--audio and --out are needed")

    from soundfile import read as read_audio
    audio, rate = read_audio(a.audio, dtype="float32")
    if getattr(audio, "ndim", 1) > 1:
        audio = audio.mean(axis=1)
    if rate != RATE:
        print(f"the recording must be {RATE} Hz, this one is {rate} Hz", file=sys.stderr)
        return 2
    total = len(audio) / RATE
    more = {}
    if a.language:
        more["language"] = a.language
    if a.translate:
        more["task"] = "translate"
    if a.prompt:
        more["initial_prompt"] = a.prompt
    if a.words_out:
        more["word_timestamps"] = True
    segs, info = m.transcribe(audio, beam_size=a.beam, vad_filter=not a.no_vad, **more)
    words = open(a.words_out, "w", encoding="utf-8") if a.words_out else None
    try:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(header(info.language, info.language_probability))
            for s in segs:
                f.write(line(s.start, s.end, s.text, s.avg_logprob, a.unclear) + "\n")
                if words:
                    words.write(f"S\t{s.start:.3f}\t{s.end:.3f}\t{s.avg_logprob:.3f}\t{' '.join(s.text.split())}\n")
                    for w in s.words or []:
                        if w.word.strip():
                            words.write(f"W\t{w.start:.3f}\t{w.end:.3f}\t{w.word.strip()}\n")
                print(f"progress {s.end:.2f} {total:.2f}", flush=True)
    finally:
        if words:
            words.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
