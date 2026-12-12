"""The pipeline hook (build-pipeline@1; contract: ../PIPELINE.md). Wired, not built.

Build Studio owns the queue; a pipeline is one adapter:

    class PipelineAdapter(Protocol):
        id: str; label: str; built: bool
        def status(self) -> dict                 # { id, built, state, note }
        def accept(self, item: dict) -> dict     # a build reached the queue (or was re-sent as an emergency)
        def recall(self, item: dict) -> dict     # it was pulled back before it started

and it reports back through Build Studio's `pipeline/report` route (or `build-studio@1.report(...)` in process): status
changes, step results, CI, PRs, fix PRs, merges (model.pipeline_report checks every move against contract.json).

Every build the adapter sees carries the **rules** it must follow (for_pipeline): `rules` (the on rules for the build's
scopes, in order, read through rules.rules_for, the one read function) and, on every step, `brief` = those rules + the
step's own text. The adapter never reads the rules table itself, so the real pipeline gets them for free.

Until a real pipeline provides `build-pipeline@1`, the StubAdapter answers: queued builds show "Waiting for pipeline"
and nothing ever starts. No runner, dispatcher, lander, cron, timer, watchdog or host service exists here; swapping in
the real pipeline is one `plugin_services.provide("build-pipeline@1", adapter, folder)` in its own plugin.
"""
from __future__ import annotations

import copy
from typing import Any, Protocol

import plugin_services

from . import rules as R
from .model import CONTRACT as M_CONTRACT

CAPABILITY = "build-pipeline@1"
DONE_MEANS: list[str] = list(M_CONTRACT.get("stepBrief", {}).get("doneMeans") or [])
WAITING = "Waiting for pipeline"


class PipelineAdapter(Protocol):
    id: str
    label: str
    built: bool

    def status(self) -> dict[str, Any]: ...

    def accept(self, item: dict[str, Any]) -> dict[str, Any]: ...

    def recall(self, item: dict[str, Any]) -> dict[str, Any]: ...


class StubAdapter:
    """Accepts sends and recalls, starts nothing: the pipeline is not built yet."""

    id = "stub"
    label = "Pipeline (not built yet)"
    built = False

    def status(self) -> dict[str, Any]:
        return {"id": self.id, "label": self.label, "built": False, "state": "waiting",
                "note": "The pipeline is wired but not built: queued builds wait here, in queue order, until it is."}

    def accept(self, item: dict[str, Any]) -> dict[str, Any]:
        rules = item.get("rules") or []
        return {"ok": True, "state": "waiting", "note": WAITING + (f" · {len(rules)} rule{'' if len(rules) == 1 else 's'} in every step's brief" if rules else ""),
                "rules": [r["id"] for r in rules]}

    def recall(self, item: dict[str, Any]) -> dict[str, Any]:
        return {"ok": True, "state": "recalled", "note": "Recalled before it started"}


STUB = StubAdapter()


def adapter() -> PipelineAdapter:
    """The installed pipeline (a plugin that provides build-pipeline@1), else the stub."""
    a = plugin_services.get(CAPABILITY)
    return a if a is not None and all(hasattr(a, m) for m in ("status", "accept", "recall")) else STUB


def status() -> dict[str, Any]:
    try:
        return adapter().status()
    except Exception as e:  # noqa: BLE001 — a broken adapter is shown, never raised into the page
        return {"id": "error", "built": False, "state": "error", "note": f"the pipeline adapter failed: {str(e)[:200]}"}


def done_means(step: dict[str, Any]) -> list[str]:
    """What 'done' means for a step: its own checks first, then the contract's defaults (contract.json → stepBrief)."""
    out: list[str] = []
    for c in [*(step.get("checks") or []), *DONE_MEANS]:
        if c and c not in out:
            out.append(c)
    return out


def step_brief(rules_text: str, step: dict[str, Any]) -> str:
    """The one step brief template: the rules, `Step: <title>` and its text, the files it may touch, then `Done means:`
    (numbered). The pipeline puts this in front of whoever builds the step, and nothing else."""
    files = step.get("files") or []
    parts = [rules_text, f"Step: {step.get('title', '')}", step.get("text") or "",
             ("Files this step may touch:\n" + "\n".join(f"- {f}" for f in files)) if files else "",
             "Done means:\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(done_means(step), 1))]
    return "\n\n".join(x for x in parts if x)


def for_pipeline(item: dict[str, Any], doc: dict[str, Any]) -> dict[str, Any]:
    """A build as the pipeline takes it: a copy with `rules` (rules.rules_for: the on rules for its scopes, in order) and
    every step's `brief` (step_brief: the rules, the step, its files, Done means) and `doneMeans`. The store's item is
    never changed."""
    rules = R.rules_for(doc, item.get("scopes") or None)
    head = R.brief(rules)
    out = copy.deepcopy(item)
    out["rules"] = rules
    for st in out.get("steps") or []:
        st["doneMeans"] = done_means(st)
        st["brief"] = step_brief(head, st)
    return out


def hand_over(item: dict[str, Any], op: str, doc: dict[str, Any] | None = None) -> dict[str, Any]:
    """Tell the adapter (accept | recall) and keep what it answered on the item's build.pipeline. `accept` hands over
    the build with its rules (for_pipeline) when the store document is given."""
    a = adapter()
    try:
        r = a.accept(for_pipeline(item, doc) if doc is not None else item) if op == "accept" else a.recall(item)
    except Exception as e:  # noqa: BLE001
        r = {"ok": False, "state": "error", "note": f"the pipeline adapter failed: {str(e)[:200]}"}
    from .model import now  # noqa: WPS433
    item["build"] = {**(item.get("build") or {}), "pipeline": {"adapter": a.id, "state": r.get("state") or "", "note": r.get("note") or "", "at": now(),
                                                               **({"rules": list(r["rules"])} if isinstance(r.get("rules"), list) else {})}}
    return r
