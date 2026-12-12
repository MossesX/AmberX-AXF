"""The pipeline hook (build-pipeline@1; contract: ../PIPELINE.md). Wired, not built.

Build Studio owns the queue; a pipeline is one adapter:

    class PipelineAdapter(Protocol):
        id: str; label: str; built: bool
        def status(self) -> dict                 # { id, built, state, note }
        def accept(self, item: dict) -> dict     # a build reached the queue (or was re-sent as an emergency)
        def recall(self, item: dict) -> dict     # it was pulled back before it started

and it reports back through Build Studio's `pipeline/report` route (or `build-studio@1.report(...)` in process): status
changes, step results, CI, PRs, fix PRs, merges (model.pipeline_report checks every move against contract.json).

Until a real pipeline provides `build-pipeline@1`, the StubAdapter answers: queued builds show "Waiting for pipeline"
and nothing ever starts. No runner, dispatcher, lander, cron, timer, watchdog or host service exists here; swapping in
the real pipeline is one `plugin_services.provide("build-pipeline@1", adapter, folder)` in its own plugin.
"""
from __future__ import annotations

from typing import Any, Protocol

import plugin_services

CAPABILITY = "build-pipeline@1"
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
        return {"ok": True, "state": "waiting", "note": WAITING}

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


def hand_over(item: dict[str, Any], op: str) -> dict[str, Any]:
    """Tell the adapter (accept | recall) and keep what it answered on the item's build.pipeline."""
    a = adapter()
    try:
        r = a.accept(item) if op == "accept" else a.recall(item)
    except Exception as e:  # noqa: BLE001
        r = {"ok": False, "state": "error", "note": f"the pipeline adapter failed: {str(e)[:200]}"}
    from .model import now  # noqa: WPS433
    item["build"] = {**(item.get("build") or {}), "pipeline": {"adapter": a.id, "state": r.get("state") or "", "note": r.get("note") or "", "at": now()}}
    return r
