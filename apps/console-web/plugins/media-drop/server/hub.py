"""Media Drop as an axHub service: POST mcp on the plugin's router (so /api/plugins/media-drop/mcp).

axHub routes to it the way it routes to its other downstream services: it forwards the MCP call with the console
token as a bearer and lists the tools under the service's prefix (media.files_list, media.voice_cut_cut, …), so any
Claude session that reaches axHub can list the files, read a file's facts, fetch a file, run Voice Cut and run any
tool of the Tools tab (tools_list names them, with the files each takes and its settings; tool_run starts one: Voice
Clean, server/voiceclean.py, is run that way, voice_clean_status / voice_clean_setup see to what it needs, and
voice_clean_presets / voice_clean_preset_save / voice_clean_preset_delete keep its settings under a name; Captions,
server/captions.py, is run that way too: tool captions). Nothing is
kept in axHub: every call is answered here, by the same code the page and the console commands use. The service is
described in hub-service.json; install.mjs registers it and uninstall.mjs removes it (outside.mjs).

Streamable HTTP with JSON answers (MCP 2025-06-18): initialize, notifications/initialized, ping, tools/list,
tools/call. Like every route of the plugin it needs the console login and answers 404 while the plugin is off.

A file reaches a session in one of two ways: its `path` (every file row carries it; a session on the same machine
reads the file there, whatever its size), or file_fetch, which hands the bytes over in pieces (text as text, anything
else as base64; `next` is the offset of the piece after, null at the end).
"""
from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from . import captions
from . import voiceclean as vclean
from . import voicecut as vc
from .store import StoreError
from .tools import ToolError

PROTOCOL = "2025-06-18"
SERVICE_FILE = Path(__file__).resolve().parent.parent / "hub-service.json"

FETCH_DEFAULT = 256 * 1024       # bytes of a file one file_fetch call hands over when it does not say
FETCH_MAX = 1024 * 1024          # and the most it may ask for
HASH_CHUNK = 1024 * 1024

S = {"type": "string"}
N = {"type": "number"}
B = {"type": "boolean"}
I = {"type": "integer", "minimum": 0}


def _obj(props: dict | None = None, required: list[str] | None = None) -> dict:
    return {"type": "object", "properties": props or {}, "required": required or [], "additionalProperties": False}


_CLIP = {"folder": S, "name": S}
_RUN = {**_CLIP, "buffer": N, "mergeGap": N, "threshold": N, "minHit": N}
_NUMBERS = ("buffer and mergeGap are seconds (10 each when left out), threshold is 0.05 to 0.95 "
            "(lower finds quieter voices).")
_RO = {"readOnlyHint": True}

TOOLS: list[dict] = [
    {"name": "media_status", "annotations": _RO, "inputSchema": _obj(),
     "description": "Media Drop: its version, which parts are built, how many files and bytes are stored and the folder they are in on disk."},
    {"name": "folders_list", "annotations": _RO, "inputSchema": _obj(),
     "description": "Every folder of Media Drop with its file count, size and newest change."},
    {"name": "files_list", "annotations": _RO, "inputSchema": _obj({"folder": S, "deep": B}),
     "description": "The uploaded files: folder, name, size, type, when it changed and the path to read it at. folder: only that folder (none = every file); deep: the folders under it too."},
    {"name": "file_info", "annotations": _RO, "inputSchema": _obj({**_CLIP, "hash": B}, ["folder", "name"]),
     "description": "One file's facts: size, type, when it changed, the path to read it at and, for a clip or a recording, its length in seconds and whether it has video. hash: also its SHA-256 (reads the whole file)."},
    {"name": "file_fetch", "annotations": _RO,
     "inputSchema": _obj({**_CLIP, "offset": I, "length": {"type": "integer", "minimum": 1, "maximum": FETCH_MAX},
                          "encoding": {"type": "string", "enum": ["auto", "text", "base64"]}}, ["folder", "name"]),
     "description": f"The bytes of a file, a piece at a time: from offset (0 when left out), length bytes ({FETCH_DEFAULT} when left out, at most {FETCH_MAX}). Text comes back as text, anything else as base64 (encoding says which). next is the offset of the following piece, null when the file ends. For a big file on the same machine, read its path instead."},
    {"name": "voice_cut_status", "annotations": _RO, "inputSchema": _obj(),
     "description": "Whether Voice Cut can run (ffmpeg, the voice model), what is missing, and its defaults and limits."},
    {"name": "voice_cut_setup", "inputSchema": _obj(),
     "description": "Fetch what Voice Cut is missing (the voice model, ffmpeg) into Media Drop's data folder. Changes nothing when both are there."},
    {"name": "voice_cut_scan", "inputSchema": _obj(_RUN, ["folder", "name"]),
     "description": f"Voice Cut, step 1: listen to a clip for voice. Answers a job; read it with voice_cut_job until its phase is done, then its plan lists the sections. Nothing is changed. {_NUMBERS}"},
    {"name": "voice_cut_plan", "annotations": _RO, "inputSchema": _obj(_RUN, ["folder", "name"]),
     "description": f"The sections Voice Cut would keep with these numbers, at once. The clip must have been listened to first (voice_cut_scan). {_NUMBERS}"},
    {"name": "voice_cut_cut", "inputSchema": _obj(_RUN, ["folder", "name"]),
     "description": f"Voice Cut: cut a clip down to the parts where someone speaks and join them into one new file next to it (<name>_cut). The clip itself is kept. Listens first when it has not yet. Answers a job; read it with voice_cut_job until its phase is done, then file is the joined file. {_NUMBERS}"},
    {"name": "voice_cut_job", "annotations": _RO, "inputSchema": _obj({"id": S}, ["id"]),
     "description": "Where a Voice Cut job stands: phase (queued, scanning, cutting, done, error, cancelled), progress 0 to 1, the sections found and, when done, the joined file with its path."},
    {"name": "voice_cut_jobs", "annotations": _RO, "inputSchema": _obj(),
     "description": "Every Voice Cut job since the console started, newest first."},
    {"name": "voice_cut_stop", "inputSchema": _obj({"id": S}, ["id"]),
     "description": "Stop a Voice Cut job that is waiting or running. Nothing is saved; the clip is untouched."},
    {"name": "voice_clean_status", "annotations": _RO, "inputSchema": _obj(),
     "description": "Whether Voice Clean can run (ffmpeg, its own Python with demucs and faster-whisper, the models), what is missing, where its setup stands and the numbers it runs with. Voice Clean itself is run with tool_run, tool voice-clean."},
    {"name": "voice_clean_setup", "inputSchema": _obj(),
     "description": "Fetch what Voice Clean is missing into Media Drop's data folder (ffmpeg, a Python of its own with torch, demucs and faster-whisper, the models: about 2 GB, a few minutes). Starts in the background and answers the status; read voice_clean_status until setup.running is false. Changes nothing when all is there. A first run of the tool does the same by itself."},
    {"name": "voice_clean_presets", "annotations": _RO, "inputSchema": _obj(),
     "description": "Voice Clean's saved presets (name, settings, when saved), with every setting a preset holds (key, kind, default, limits) and the defaults. Run with one: tool_run, tool voice-clean, settings { preset: name }; every setting left out takes the preset's value."},
    {"name": "voice_clean_preset_save", "inputSchema": _obj({"name": S, "settings": {"type": "object"}}, ["name"]),
     "description": "Keep Voice Clean settings under a name as a preset: settings is { key: value } with the keys of voice_clean_presets (music removal, voice detection, cleanup, voice level, the range, what a run makes: musicRemoval, denoise, lowCut, highCut, boost, loudness, cutGaps, threshold, buffer, mergeGap, transcribe, model and the rest it lists); left-out ones are their defaults. A name that is taken is replaced."},
    {"name": "voice_clean_preset_delete", "inputSchema": _obj({"name": S}, ["name"]),
     "description": "Delete one of Voice Clean's presets by its name."},
    {"name": "tools_list", "annotations": _RO, "inputSchema": _obj(_CLIP),
     "description": "The tools that work on uploaded files (Voice Cut, Voice Clean, Captions, and any tool another plugin added): each with its id, name, the files it takes (accepts), its settings (key, kind, default, limits) and what it outputs. folder and name: only the tools that take that file."},
    {"name": "tool_run", "inputSchema": _obj({"tool": S, **_CLIP, "settings": {"type": "object"}}, ["tool", "folder", "name"]),
     "description": "Run a tool on a file: tool is its id from tools_list, settings is { key: value } (left-out ones take their defaults). Answers a job; read it with tool_job until its phase is done, then files are the files it made (each with its path), text and data what it found. The file itself is kept."},
    {"name": "tool_job", "annotations": _RO, "inputSchema": _obj({"id": S}, ["id"]),
     "description": "Where a tool job stands: phase (queued, running, done, error, cancelled), progress 0 to 1, a message and, when done, what it made."},
    {"name": "tool_jobs", "annotations": _RO, "inputSchema": _obj(),
     "description": "Every tool job since the console started, newest first."},
    {"name": "tool_stop", "inputSchema": _obj({"id": S}, ["id"]),
     "description": "Stop a tool job that is waiting or running."},
]
NAMES = [t["name"] for t in TOOLS]


def service() -> dict[str, Any]:
    """The service as axHub is told about it (hub-service.json)."""
    return json.loads(SERVICE_FILE.read_text(encoding="utf-8"))


def _decode(data: bytes, at_end: bool) -> tuple[str, int] | None:
    """data as UTF-8 text and how many bytes that used. A piece that stops inside a character gives it to the next piece."""
    if b"\x00" in data:
        return None
    for drop in range(0, 1 if at_end else 4):
        try:
            return data[:len(data) - drop].decode("utf-8"), len(data) - drop
        except UnicodeDecodeError:
            continue
    return None


class Tools:
    """One method per tool. api is the plugin's server module: the tools run what its routes run."""

    def __init__(self, api: Any) -> None:
        self.api = api

    def media_status(self) -> dict:
        m = json.loads(self.api._MANIFEST.read_text(encoding="utf-8"))
        return {"name": m["name"], "version": m["version"], "parts": dict(self.api.PARTS), "storage": self.api.store().totals()}

    def folders_list(self) -> dict:
        return {"folders": self.api.store().list_folders()}

    def files_list(self, folder: str = "", deep: bool = False) -> dict:
        return {"folder": folder.strip("/"), "files": self.api.store().list_files(folder, deep=bool(deep))}

    def file_info(self, folder: str, name: str, hash: bool = False) -> dict:  # noqa: A002 - the tool's argument name
        p, row = self.api.store().get_file(folder, name)
        out: dict[str, Any] = dict(row)
        if row["type"].split("/")[0] in ("video", "audio"):
            try:
                self.api._vc_tools()  # points Voice Cut at the ffmpeg in the data folder when the machine has none
                dur, video = vc.probe(p)
                out.update(duration=round(dur, 3), video=video)
            except Exception as e:  # noqa: BLE001 - the facts of the file still answer when it cannot be probed
                out["probe"] = f"not read: {e}"
        if hash:
            h = hashlib.sha256()
            with p.open("rb") as fh:
                while chunk := fh.read(HASH_CHUNK):
                    h.update(chunk)
            out["sha256"] = h.hexdigest()
        return {"file": out}

    def file_fetch(self, folder: str, name: str, offset: int = 0, length: int = FETCH_DEFAULT, encoding: str = "auto") -> dict:
        p, row = self.api.store().get_file(folder, name)
        size = row["size"]
        if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0 or offset > size:
            raise HTTPException(400, f"offset must be a whole number from 0 to the file's size ({size}).")
        if not isinstance(length, int) or isinstance(length, bool) or not 1 <= length <= FETCH_MAX:
            raise HTTPException(400, f"length must be a whole number from 1 to {FETCH_MAX}.")
        if encoding not in ("auto", "text", "base64"):
            raise HTTPException(400, "encoding is auto, text or base64.")
        with p.open("rb") as fh:
            fh.seek(offset)
            data = fh.read(length)
        text = None if encoding == "base64" else _decode(data, offset + len(data) >= size)
        if text is None and encoding == "text":
            raise HTTPException(415, "This piece is not text: fetch it with encoding base64.")
        if text is not None and (text[1] or not data):
            body, used, enc = text[0], text[1], "text"
        else:
            body, used, enc = base64.b64encode(data).decode("ascii"), len(data), "base64"
        end = offset + used
        return {"folder": row["folder"], "name": row["name"], "type": row["type"], "size": size, "path": row["path"],
                "offset": offset, "length": used, "next": end if end < size else None, "encoding": enc, "data": body}

    def voice_cut_status(self) -> dict:
        return self.api._vc_tools()

    def voice_cut_setup(self) -> dict:
        return self.api._setup()

    def voice_cut_scan(self, **b: Any) -> dict:
        return self.api._start("scan", b)

    def voice_cut_plan(self, **b: Any) -> dict:
        p, _ = self.api._clip(b)
        opts = self.api._vc_options(b)
        hit = self.api._cached(p)
        if hit is None:
            raise HTTPException(409, "Listen to the clip first (voice_cut_scan).")
        probs, dur, video = hit
        return {**vc.plan(probs, dur, opts), "video": video}

    def voice_cut_cut(self, **b: Any) -> dict:
        return self.api._start("cut", b)

    def voice_cut_job(self, id: str) -> dict:  # noqa: A002
        with self.api._vc_guard:
            return self.api._job_view(self.api._job(id))

    def voice_cut_jobs(self) -> dict:
        with self.api._vc_guard:
            return {"jobs": [self.api._job_view(j) for j in reversed(self.api._jobs.values())]}

    def voice_cut_stop(self, id: str) -> dict:  # noqa: A002
        with self.api._vc_guard:
            j = self.api._job(id)
            ev = self.api._cancel.get(id)
        if ev:
            ev.set()
        return {"id": id, "phase": j["phase"], "stopping": j["phase"] in self.api.LIVE}

    def voice_clean_status(self) -> dict:
        return vclean.status(self.api.data_dir())

    def voice_clean_setup(self) -> dict:
        return vclean.begin_setup(self.api)

    def voice_clean_presets(self) -> dict:
        return vclean.presets_view(self.api)

    def voice_clean_preset_save(self, name: str, settings: dict | None = None) -> dict:
        return vclean.keep_preset(self.api, name, settings)

    def voice_clean_preset_delete(self, name: str) -> dict:
        return vclean.drop_preset(self.api, name)

    def tools_list(self, folder: str = "", name: str = "") -> dict:
        return self.api.tools_api.list(folder, name)

    def tool_run(self, tool: str, folder: str, name: str, settings: dict | None = None) -> dict:
        return self.api.tools_api.run(tool, folder, name, settings)

    def tool_job(self, id: str) -> dict:  # noqa: A002
        return self.api.tools_api.job(id)

    def tool_jobs(self) -> dict:
        return self.api.tools_api.all_jobs()

    def tool_stop(self, id: str) -> dict:  # noqa: A002
        return self.api.tools_api.stop(id)


def call(api: Any, name: str, args: dict[str, Any]) -> tuple[Any, bool]:
    """Run one tool: (what it answers, whether that is a refusal). A refusal is said in plain words, never raised."""
    tool = next((t for t in TOOLS if t["name"] == name), None)
    if tool is None:
        raise KeyError(name)
    schema = tool["inputSchema"]
    unknown = sorted(set(args) - set(schema["properties"]))
    missing = [k for k in schema["required"] if args.get(k) in (None, "")]
    if unknown or missing:
        said = [f"unknown argument(s): {', '.join(unknown)}"] if unknown else []
        said += [f"missing: {', '.join(missing)}"] if missing else []
        return {"error": "; ".join(said), "status": 400}, True
    fn: Callable[..., Any] = getattr(Tools(api), name)
    try:
        out = fn(**args)
    except StoreError as e:
        return {"error": e.message, "status": e.status, **e.extra}, True
    except HTTPException as e:
        d = e.detail
        return {"error": d.get("message", str(d)) if isinstance(d, dict) else str(d), "status": e.status_code}, True
    except vc.VoiceCutError as e:
        return {"error": str(e), "status": 400}, True
    except vclean.VoiceCleanError as e:
        return {"error": str(e), "status": e.status}, True
    except ToolError as e:
        return {"error": e.message, "status": e.status}, True
    return {k: v for k, v in out.items() if k != "ok"}, False


def _rpc_error(mid: Any, code: int, message: str, status: int = 200) -> JSONResponse:
    return JSONResponse({"jsonrpc": "2.0", "id": mid, "error": {"code": code, "message": message}}, status_code=status)


def mount(router: APIRouter, api: Any) -> None:
    """Add the service's routes to the plugin's router. This is the last thing the plugin's server does when it loads
    (its registry of tools is there by now), so Voice Clean joins here (its tool and its routes), and Captions after it
    (its tool)."""
    vclean.mount(router, api)
    captions.mount(router, api)

    @router.get("/hub")
    async def hub_service() -> dict:
        """The axHub service: what axHub is told about it, its tools, and whether it is registered here."""
        svc = service()
        there = api.cx.ROOT / svc["registeredAt"]
        return {"ok": True, "service": {k: svc[k] for k in ("id", "name", "prefix", "url", "transport", "confirm")},
                "registered": there.is_file(), "registeredAt": svc["registeredAt"],
                "tools": [{"name": t["name"], "description": t["description"], "readOnly": bool(t.get("annotations", {}).get("readOnlyHint"))} for t in TOOLS]}

    @router.post("/mcp")
    async def mcp(request: Request) -> Any:
        """The axHub service's MCP endpoint (JSON-RPC): initialize, tools/list, tools/call."""
        try:
            msg = json.loads(await request.body() or b"{}")
        except ValueError:
            return _rpc_error(None, -32700, "parse error", 400)
        if not isinstance(msg, dict):
            return _rpc_error(None, -32600, "one JSON-RPC message per request", 400)
        mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
        if mid is None:
            return Response(status_code=202)  # a notification
        if method == "initialize":
            m = json.loads(api._MANIFEST.read_text(encoding="utf-8"))
            result: dict[str, Any] = {
                "protocolVersion": PROTOCOL, "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "media-drop", "version": m["version"]},
                "instructions": "Media Drop: the files Brett uploaded for Claude. files_list finds them, file_info gives one file's facts, "
                                "file_fetch hands over its bytes (or read its path on the same machine), and voice_cut_cut cuts a clip down "
                                "to the parts where someone speaks (a job: poll voice_cut_job until its phase is done). tools_list names every "
                                "tool that works on a file and tool_run runs one (a job: poll tool_job). The tool voice-clean takes the voice out of "
                                "a clip's music and noise, cleans it and writes down what was said; its settings (music removal, voice detection, cleanup, "
                                "voice level, a range of the clip, which files it makes and how they are named, the transcript; tools_list has every "
                                "one with its limits) can be kept as presets (voice_clean_presets) and a run names one with settings { preset: name }. "
                                "The tool captions writes down what is said in a video: a transcript, captions files (.srt, .vtt, .ass) and a copy with "
                                "the captions burned in (settings: transcription, timing, the look of the burned-in captions, the files it makes; "
                                "cleanFirst runs Voice Clean first, with cleanPreset, and captions its video; preset names one of its own presets)."}
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": TOOLS}
        elif method == "tools/call":
            name, args = params.get("name"), params.get("arguments") or {}
            if name not in NAMES:
                return _rpc_error(mid, -32602, f"unknown tool {name}")
            if not isinstance(args, dict):
                return _rpc_error(mid, -32602, "arguments must be an object")
            out, refused = await run_in_threadpool(call, api, name, args)
            result = {"content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False, default=str)}], "isError": refused}
        else:
            return _rpc_error(mid, -32601, f"unknown method {method}")
        return JSONResponse({"jsonrpc": "2.0", "id": mid, "result": result})
