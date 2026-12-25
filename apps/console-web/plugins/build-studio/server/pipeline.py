"""The pipeline hook (build-pipeline@1; contract: ../PIPELINE.md).

Build Studio owns the queue; a pipeline is one adapter:

    class PipelineAdapter(Protocol):
        id: str; label: str; built: bool
        def status(self) -> dict                 # { id, built, state, note }
        def accept(self, item: dict) -> dict     # a build reached the queue (or was re-sent as an emergency)
        def recall(self, item: dict) -> dict     # it was pulled back before it started

and it reports back through Build Studio's `pipeline/report` route (or `build-studio@1.report(...)` in process): status
changes, step results, CI, PRs, fix PRs, merges (model.pipeline_report checks every move against contract.json).

Every step the adapter sees carries the **model** it runs on (`model`: the pick made by hand for the step, else the
build's, else the splitter's own pick from model-policy@1's word list; `modelFrom` step | build | auto, `modelWhy`), so
the launcher never falls back to one model for the whole build. An adapter that offers `resplit(item)` is told when
models were assigned by hand on a build it has already split (model.assign_models); one that doesn't reads the new
models on its next pass, as it reads everything else.

Every build the adapter sees carries the **rules** it must follow (for_pipeline): `rules` (the on rules for the build's
scopes, in order, read through rules.rules_for, the one read function) and, on every step, `brief` = those rules + the
step's own text. The adapter never reads the rules table itself.

The live adapter is the plugin that provides `build-pipeline@1` (Pipeline v1). There is no stub: with no pipeline
installed or switched on, `status()` says so (state `off`), a queued build keeps "Waiting for pipeline" on its record
and nothing starts. Build Studio never names the pipeline's folder; it only asks for the capability.
"""
from __future__ import annotations

import copy
from typing import Any, Protocol

import plugin_services

from . import model as M
from . import rules as R
from .model import CONTRACT as M_CONTRACT

CAPABILITY = "build-pipeline@1"
DONE_MEANS: list[str] = list(M_CONTRACT.get("stepBrief", {}).get("doneMeans") or [])
WAITING = "Waiting for pipeline"
NONE_ID = "none"


class PipelineAdapter(Protocol):
    id: str
    label: str
    built: bool

    def status(self) -> dict[str, Any]: ...

    def accept(self, item: dict[str, Any]) -> dict[str, Any]: ...

    def recall(self, item: dict[str, Any]) -> dict[str, Any]: ...


def adapter() -> PipelineAdapter | None:
    """The installed pipeline (the plugin that provides build-pipeline@1), else None."""
    a = plugin_services.get(CAPABILITY)
    return a if a is not None and all(hasattr(a, m) for m in ("status", "accept", "recall")) else None


def status() -> dict[str, Any]:
    a = adapter()
    if a is None:
        return {"id": NONE_ID, "label": "No pipeline", "built": False, "state": "off",
                "note": "No pipeline is switched on (Settings → Plugins → Pipeline v1): queued builds wait in queue order."}
    try:
        return a.status()
    except Exception as e:  # noqa: BLE001 — a broken adapter is shown, never raised into the page
        return {"id": getattr(a, "id", "error"), "built": False, "state": "error", "note": f"the pipeline adapter failed: {str(e)[:200]}"}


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
             ((("Where the splitter expects this step to work (worked out from the step's text; it runs side by side with "
                "steps that work elsewhere, so stay inside these where you can):\n") if step.get("filesFrom") == "splitter"
               else "Files this step may touch:\n") + "\n".join(f"- {f}" for f in files)) if files else "",
             "Done means:\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(done_means(step), 1))]
    return "\n\n".join(x for x in parts if x)


def for_pipeline(item: dict[str, Any], doc: dict[str, Any]) -> dict[str, Any]:
    """A build as the pipeline takes it: a copy with `rules` (rules.rules_for: the on rules for its scopes, in order) and
    every step's `brief` (step_brief: the rules, the step, its files, Done means) and `doneMeans`. The store's item is
    never changed."""
    rules = R.rules_for_build(doc, item.get("scopes") or None)   # refused when no rule is on: never a build with no rules
    head = R.brief(rules)
    out = copy.deepcopy(item)
    out["rules"] = rules
    for st, src in zip(out.get("steps") or [], item.get("steps") or []):
        # the model the step runs on: its pick by hand, else the build's, else the splitter's own pick (model.step_model);
        # `modelPick` keeps what was picked by hand ("" = none), `modelFrom` who decided and `modelWhy` the reason
        m = M.step_model(item, src)
        st.update(modelPick=src.get("model") or "", model=m["model"], modelFrom=m["source"], modelWhy=m["why"])
        st["doneMeans"] = done_means(st)
        st["brief"] = step_brief(head, st)
    return out


def hand_over(item: dict[str, Any], op: str, doc: dict[str, Any] | None = None) -> dict[str, Any]:
    """Tell the adapter (accept | recall) and keep what it answered on the item's build.pipeline. `accept` hands over
    the build with its rules (for_pipeline) when the store document is given. With no pipeline switched on the build
    keeps "Waiting for pipeline" (with how many rules its steps will carry) until one is."""
    a = adapter()
    if a is None:
        n = len(R.rules_for(doc, item.get("scopes") or None)) if doc is not None and op == "accept" else 0
        r = ({"ok": True, "state": "waiting", "note": WAITING + (f" · {n} rule{'' if n == 1 else 's'} in every step's brief" if n else "")}
             if op == "accept" else {"ok": True, "state": "recalled", "note": "Recalled before it started"})
    else:
        try:
            r = a.accept(for_pipeline(item, doc) if doc is not None else item) if op == "accept" else a.recall(item)
        except Exception as e:  # noqa: BLE001
            r = {"ok": False, "state": "error", "note": f"the pipeline adapter failed: {str(e)[:200]}"}
    from .model import now  # noqa: WPS433
    item["build"] = {**(item.get("build") or {}), "pipeline": {"adapter": getattr(a, "id", NONE_ID), "state": r.get("state") or "", "note": r.get("note") or "", "at": now(),
                                                               **({"rules": list(r["rules"])} if isinstance(r.get("rules"), list) else {})}}
    return r
