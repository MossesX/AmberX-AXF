"""Command policy routes (command-policy@1, server/command_policy.py).

  POST /api/command-policy/resolve   {plugin, command, args?, hold?} -> the command's effect, tags, why and policy
  GET  /api/command-policy           every plugin command with its effect, tags and the policy it gets
                                     (?plugin= ?effect= ?policy= ?tag= ?q= filter the rows; ?hold=tagged|all)

Both only read: nothing here runs a command or changes a policy. Policies: allow (a read), at-once (a write that is
not held), veto (a write held for the countdown), confirm (a delete, an irreversible or an unreadable command).
"""
from __future__ import annotations

from typing import Any, Callable

from fastapi import APIRouter, Body, Depends, HTTPException

import command_policy


def _hold(value: Any) -> str | None:
    if value in (None, ""):
        return None
    if value not in command_policy.HOLDS:
        raise HTTPException(400, f"hold is one of {', '.join(command_policy.HOLDS)}")
    return str(value)


def router_for(auth: Callable[..., Any]) -> APIRouter:
    router = APIRouter(dependencies=[Depends(auth)])

    @router.post("/api/command-policy/resolve")
    def command_policy_resolve(body: dict = Body(...)) -> dict[str, Any]:
        plugin, command = body.get("plugin") or "", body.get("command") or body.get("path") or ""
        if not isinstance(plugin, str) or not isinstance(command, str) or not (plugin or command):
            raise HTTPException(400, "send {plugin, command, args?}: the plugin's folder and the command's id (or command as <plugin>/<command>)")
        return {"$axf": command_policy.FRAME, "ok": True,
                **command_policy.resolve(plugin, command, body.get("args", body.get("input")), _hold(body.get("hold")))}

    @router.get("/api/command-policy")
    def command_policy_list(plugin: str = "", effect: str = "", policy: str = "", tag: str = "", q: str = "", hold: str = "") -> dict[str, Any]:
        out = command_policy.listing(_hold(hold))
        words = q.lower().split()
        policy = policy.replace(" ", "-")  # "at once" reads the same as at-once
        rows = [i for i in out["items"]
                if (not plugin or i["plugin"] == plugin) and (not effect or i["effect"] == effect)
                and (not policy or i["policy"] == policy) and (not tag or tag in i["tags"])
                and all(w in f"{i['plugin']} {i['command']} {i['title']} {i['tool']}".lower() for w in words)]
        return {**out, "items": rows, "shown": len(rows)}

    return router
