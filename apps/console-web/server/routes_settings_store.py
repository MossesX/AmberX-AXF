"""REST for the settings store (settings-store@1, framework/spec/SETTINGS-STORE.md): /api/settings-store/…

The transport half of settings_store.py: it builds the actor from the request (a caller never states its own) and
calls the store. Behind the console token, like every other console route.

    GET    /api/settings-store                 list: { items: [settings-view@1…], plugins: [folder…] }   ?plugin= &rule=
    GET    /api/settings-store/registry        the registered definitions: { settings: […] }             ?plugin=
    GET    /api/settings-store/key/{key}       one settings-view@1
    PUT    /api/settings-store/key/{key}       { value }   save one key (last save wins)
    DELETE /api/settings-store/key/{key}       back on the default
    POST   /api/settings-store/set             { key, value }, or { values: { key: value… } } for a whole form
    POST   /api/settings-store/register        { plugin, settings: [definition…] }   replace a plugin's registration

Who is writing (`actor_of_request`):
    owner     a browser signed in to axHub as an admin, on the console's own origin (the wall's signed headers; main.py's
              auth leaves that caller on `request.state.axf_user`). Only this actor changes an owner-only key.
    session   everything else that passed the token check: Claude sessions, headless builds, MCP, the CLI, voice.
              It saves keys that are not owner-only and never writes the registry.
The console itself registers plugins as the service `svc:console` (the boot sweep) and plugins register themselves
through the capability `axf.settings-store@1`; neither goes through HTTP.

Refusals answer `settings-error@1` `{ ok: false, code, message, key? }`: 400 for a malformed key, value or
definition, 404 for a key no plugin registered, 403 for owner_only / owner_only_lowered / not_service.

`mount(app, auth, plugins_dir, folder=…)` is the one call the console makes at boot: routes, error frame, the
capability and the boot sweep.
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

import settings_store as ss

STATUS = {"unknown_key": 404, "owner_only": 403, "owner_only_lowered": 403, "not_service": 403}
PREFIX = "/api/settings-store"


def actor_of_request(request: Any) -> dict[str, Any]:
    """The actor behind a console request. Fails closed: only an admin's own signed-in browser session is the owner."""
    state = getattr(request, "state", None)
    c = getattr(state, "axf_user", None)
    if c is not None and getattr(c, "admin", False) is True and getattr(c, "via", "") == "session":
        return {"kind": "owner", "name": str(getattr(c, "name", "") or "owner")[:80], "via": "console"}
    headers = getattr(request, "headers", None) or {}
    by = re.sub(r"[^A-Za-z0-9 ._:@/-]", "", str(headers.get("x-axf-by") or "").strip())[:80]
    return {"kind": "session", "name": by or "console-token", "via": "token"}


def error_response(_request: Any, e: Exception) -> JSONResponse:
    frame = e.frame() if isinstance(e, ss.SettingsStoreError) else {"ok": False, "code": "error", "message": str(e)}
    return JSONResponse(frame, status_code=STATUS.get(frame["code"], 400))


async def _body(request: Request) -> dict[str, Any]:
    try:
        b = await request.json()
    except ValueError:
        b = None
    return b if isinstance(b, dict) else {}


def router_for(auth: Callable[..., Any] | None, target: Callable[[], ss.SettingsStore] = ss.store,
               actor: Callable[[Any], dict[str, Any]] = actor_of_request, prefix: str = PREFIX) -> APIRouter:
    """The routes under `prefix`. `actor` turns a request into the store's actor (tests pass their own)."""
    r = APIRouter(prefix=prefix, dependencies=[Depends(auth)] if auth else [])

    def guarded(fn: Callable[[], Any]) -> Any:
        try:
            return fn()
        except ss.SettingsStoreError as e:
            return error_response(None, e)

    @r.get("" if prefix else "/")
    def list_settings(plugin: str | None = None, rule: str | None = None) -> Any:
        s = target()
        return guarded(lambda: {"$axf": "settings-list@1", "ok": True, "items": s.all(plugin=plugin or None, rule=rule or None), "plugins": s.plugins()})

    @r.get("/registry")
    def registry(plugin: str | None = None) -> Any:
        return guarded(lambda: {"ok": True, **ss.registry_doc(), "settings": target().registry(plugin or None)})

    @r.get("/key/{key}")
    def get_setting(key: str) -> Any:
        return guarded(lambda: target().get(key))

    @r.put("/key/{key}")
    async def put_setting(key: str, request: Request) -> Any:
        body = await _body(request)
        if "value" not in body:
            return error_response(None, ss.SettingsStoreError("invalid_value", f"{key}: send {{ value }}", key=key))
        return guarded(lambda: target().set(key, body["value"], actor=actor(request)))

    @r.delete("/key/{key}")
    def reset_setting(key: str, request: Request) -> Any:
        return guarded(lambda: target().reset(key, actor=actor(request)))

    @r.post("/set")
    async def set_settings(request: Request) -> Any:
        """One key (`{ key, value }` → its view), or a form (`{ values }` → every key's own answer: one refused key
        does not undo the others, each key is its own record)."""
        body = await _body(request)
        s, a = target(), actor(request)
        if isinstance(body.get("values"), dict):
            items, refused = [], []
            for k, v in body["values"].items():
                try:
                    items.append(s.set(k, v, actor=a))
                except ss.SettingsStoreError as e:
                    refused.append({**e.frame(), "key": k})
            return JSONResponse({"ok": not refused, "items": items, "refused": refused}, status_code=200 if not refused else 207)
        if not isinstance(body.get("key"), str) or "value" not in body:
            return error_response(None, ss.SettingsStoreError("invalid_key", "send { key, value } or { values: { key: value } }"))
        return guarded(lambda: s.set(body["key"], body["value"], actor=a))

    @r.post("/register")
    async def register(request: Request) -> Any:
        body = await _body(request)
        return guarded(lambda: {"ok": True, **target().register(body.get("plugin"), body.get("settings"), actor=actor(request))})

    return r


def mount(app: Any, auth: Callable[..., Any] | None, plugins_dir: str | Path, *, folder: str,
          log: Callable[[str, str], Any] | None = None) -> dict[str, Any]:
    """Everything the console does for the settings store at boot, after its plugins are loaded: serve the routes,
    offer `axf.settings-store@1` (fronted by the installed plugin `folder`), and register what every plugin declares
    in its plugin.json. Returns the sweep report; a refused plugin is logged, never fatal."""
    app.include_router(router_for(auth))
    app.add_exception_handler(ss.SettingsStoreError, error_response)
    ss.provide(folder, request_actor=actor_of_request)
    return ss.sweep(plugins_dir, log=log)
