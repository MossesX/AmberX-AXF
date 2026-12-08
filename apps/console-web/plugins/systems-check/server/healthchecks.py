"""The systems check's own health@1 checks (registered on start; other plugins add theirs through `axf.health@1`).

Keys: Claude sign-in (Claude Code token), OpenAI and ElevenLabs keys when set, ntfy, the push path to the phone, git push
credentials on the VPS checkout. System: CI on main, stuck builds, veto calls denied or expired, containers restarting,
disk over 85%, axf-data backups (axf_data.py). The GitHub, Anthropic, Hostinger, Coolify and axHub keys stay built-in checks (checks.py) and are tested
live on every banner load; the monitor gives them `since`, `breaks` and the push too.

Auto-fixes (Oct 30 2026, "fix it yourself"): a dead console GitHub token → GitHub goes through axHub (github@1, the
hub's own token; worked around until a new local token is saved); disk over 85% → the
Docker clean-up as a veto call on the VPS (Brett can stop it on the countdown); stuck builds → marked stalled, ask
first by default (it closes change-log entries, his call). The rest need his hands or a choice.
"""
from __future__ import annotations

import calendar
import json
import os
import re
import subprocess
import time
from pathlib import Path
from typing import Any, Callable

import console_context as cx
import plugin_services

from . import probes
from .health import Registry

# A paired phone silent this long gets no alert: the push-path check says so in red.
PHONE_GONE_S = 24 * 3600

OWNER = "systems-check"
HOUR_MS = 3600_000
STUCK_MS = 30 * 60_000        # a running build with no heartbeat for 30 minutes
QUICK_EXIT_MS = 2 * 60_000    # a launch that finished (failed) within 2 minutes of starting
RECENT_MS = 6 * HOUR_MS       # …in the last 6 hours
VETO_WINDOW_MS = 24 * HOUR_MS


def _alerts_files() -> tuple[Path, Path]:
    d = Path(os.environ.get("AXF_STATE") or (cx.ROOT / ".axf-console" / "state.json")).parent
    return d / "alerts-config.json", d / "alerts-secrets.json"


def _read(p: Path) -> dict[str, Any]:
    try:
        v = json.loads(p.read_text())
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def _ms(iso: Any) -> float | None:
    try:
        return calendar.timegm(time.strptime(str(iso)[:19], "%Y-%m-%dT%H:%M:%S")) * 1000.0
    except (ValueError, TypeError):
        return None


def _ai_key(kind: str) -> str:
    svc = plugin_services.get("axf.ai-keys@1")
    try:
        return svc.active_key(kind) if svc is not None else ""
    except Exception:  # noqa: BLE001
        return ""


def _keys_fix(label: str) -> dict[str, Any]:
    """The keys plugin's settings tab + dialog, from its capability (axf.ai-keys@1), never by folder name."""
    svc = plugin_services.get("axf.ai-keys@1")
    tab, action = getattr(svc, "settings_tab", "") or "plugins", getattr(svc, "open_action", "")
    return {"type": "settings", "tab": tab, "label": label, **({"action": action} if action else {})}


def _claude_token() -> str:
    return _ai_key("claude-code") or os.environ.get("CLAUDE_CODE_OAUTH_TOKEN", "")


# ---------------------------------------------------------------- system probes (pure: the self-test feeds them fakes)

def builds_stuck(entries: list[dict[str, Any]], now_ms: float) -> dict[str, Any]:
    """Running change-log entries with no heartbeat for 30 minutes, and launches that failed within 2 minutes of starting
    (like Oct 30's root / go-pass failures) in the last 6 hours."""
    stuck, quick = [], []
    for e in entries:
        st = e.get("status") or ""
        seen = _ms(e.get("lastSeenAt") or e.get("updatedAt"))
        if st == "running" and not e.get("closed") and seen is not None and now_ms - seen > STUCK_MS:
            stuck.append(f"{e.get('title') or e.get('id')} — no heartbeat for {int((now_ms - seen) // 60_000)} min ({e.get('host') or e.get('where') or 'unknown host'})")
        start, end = _ms(e.get("startedAt") or e.get("createdAt")), _ms(e.get("finishedAt"))
        if st in ("failed", "cancelled") and start and end and 0 <= end - start <= QUICK_EXIT_MS and now_ms - end <= RECENT_MS and not e.get("closed"):
            why = ((e.get("result") or {}).get("summary") or "").strip()
            quick.append(f"{e.get('title') or e.get('id')} — exited {int((end - start) // 1000)} s after it started{': ' + why[:120] if why else ''}")
    if not stuck and not quick:
        return {"status": "ok", "summary": "No stuck builds: every running build has a heartbeat."}
    parts = ([f"{len(stuck)} build{'s' if len(stuck) != 1 else ''} with no heartbeat for 30 min"] if stuck else []) + \
            ([f"{len(quick)} launch{'es' if len(quick) != 1 else ''} exited at once"] if quick else [])
    return {"status": "error", "summary": " and ".join(parts) + ".", "details": [*stuck, *quick][:12], "stuck": len(stuck), "quick": len(quick)}


VETO_BAD = re.compile(r"\b(denied|rejected|declined|expired)\b", re.I)


def veto_calls(jobs: list[dict[str, Any]], now_ms: float) -> dict[str, Any]:
    """Calls this console sent through axHub (Vinnie's veto commands, approval-held fixes) that were denied or expired in
    the last day."""
    bad = []
    for j in jobs:
        at = float(j.get("updatedAt") or j.get("startedAt") or 0)
        at = at if at > 1e12 else at * 1000
        if j.get("state") == "failed" and VETO_BAD.search(str(j.get("message") or "")) and now_ms - at <= VETO_WINDOW_MS:
            bad.append(f"{j.get('title') or j.get('id')}: {str(j.get('message'))[:160]}")
    if not bad:
        return {"status": "ok", "summary": "No denied or expired hub calls in the last day."}
    return {"status": "warn", "summary": f"{len(bad)} hub call{'s were' if len(bad) != 1 else ' was'} denied or expired in the last day: the command didn't run.", "details": bad[:12]}


def containers(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Containers in a restart loop (Docker state `restarting`, or `exited` with a non-zero code while set to restart)."""
    bad = [c for c in items if str(c.get("state")) == "restarting" or ("Restarting" in str(c.get("status") or ""))]
    if not bad:
        return {"status": "ok", "summary": f"No container is restarting ({len(items)} checked)."}
    names = ", ".join(str(c.get("name")) for c in bad)
    return {"status": "error", "summary": f"{len(bad)} container{'s are' if len(bad) != 1 else ' is'} in a restart loop: {names}.",
            "details": [f"{c.get('name')}: {c.get('status')}" for c in bad], "names": [str(c.get("name")) for c in bad]}


AMBERX_PROJECT = "amberx-app"
AMBERX_BACKUP_MAX_AGE_H = 26


def amberx_backups(items: list[dict[str, Any]]) -> dict[str, Any]:
    """The AmberX app's nightly pg_dump sidecar (compose project `amberx-app`, service `backup`). Its compose healthcheck
    fails once the newest dump in /opt/amberx-app/backups is older than 26 h, so `(unhealthy)` means stale backups."""
    def svc(c: dict[str, Any]) -> tuple[str, str]:
        lb = c.get("labels") or {}
        return str(lb.get("com.docker.compose.project") or ""), str(lb.get("com.docker.compose.service") or "")
    stack = [c for c in items if svc(c)[0] == AMBERX_PROJECT or str(c.get("name") or "").startswith(AMBERX_PROJECT + "-")]
    if not stack:
        return {"status": "info", "summary": "The AmberX app stack isn't on this host."}
    bk = next((c for c in stack if svc(c) == (AMBERX_PROJECT, "backup") or str(c.get("name")) == f"{AMBERX_PROJECT}-backup-1"), None)
    breaks = "AmberX app database backups: nothing new is written to /opt/amberx-app/backups."
    fix = {"type": "host", "command": f"docker logs --tail 80 {bk.get('name') if bk else AMBERX_PROJECT + '-backup-1'}"}
    if bk is None:
        return {"status": "error", "summary": "The AmberX backup container is missing from the amberx-app stack.", "breaks": breaks, "fix": fix}
    name, state, status = str(bk.get("name")), str(bk.get("state") or ""), str(bk.get("status") or "")
    if state == "restarting" or "Restarting" in status:
        return {"status": "error", "summary": f"{name} is in a restart loop, so no backups are being taken.", "details": [status], "breaks": breaks, "fix": fix}
    if state != "running":
        return {"status": "error", "summary": f"{name} isn't running ({state or 'unknown'}), so no backups are being taken.", "details": [status], "breaks": breaks, "fix": fix}
    if "(unhealthy)" in status:
        return {"status": "error", "summary": f"The newest AmberX database dump is older than {AMBERX_BACKUP_MAX_AGE_H} h.", "details": [status], "breaks": breaks, "fix": fix}
    return {"status": "ok", "summary": f"{name} is up and the newest dump is under {AMBERX_BACKUP_MAX_AGE_H} h old." if "(healthy)" in status
            else f"{name} is up ({status})."}


# ---------------------------------------------------------------- registration

DISK_FIX = "docker builder prune -af --filter until=72h && docker image prune -af --filter until=168h && df -h /"
_RUNS_AT = re.compile(r'"?runsAt"?\s*[:=]\s*"?([0-9T:.\-Z+]{10,40}|\d{10,13})')
_JOB_ID = re.compile(r'"?job_?[iI]d"?\s*[:=]\s*"?([0-9a-f-]{8,64})')


def veto_fix(command: str, call: Callable[..., dict[str, Any]], now: float | None = None) -> dict[str, Any]:
    """Send one fixed VPS command through axHub as a veto call (Vinnie runs it after the countdown unless Brett denies
    it). Never polled: the monitor checks again once it should have run."""
    now = time.time() if now is None else now
    r = call("vps.run", {"command": command, "timeout_seconds": 600})
    if "confirm" in r:
        return {"state": "started", "message": "Waiting for your approval on axHub.", "waitS": 30 * 60,
                "link": f"https://axhub.amberxai.com/auth/admin/approvals/{r['confirm']}"}
    text = str(r.get("ok") or "")
    if re.search(r"^exit 0\b", text, re.M):
        return {"state": "done", "message": "Ran on the VPS."}
    if re.search(r"^exit -?\d+", text, re.M):
        return {"state": "failed", "message": "The VPS command failed: " + " / ".join([ln for ln in text.strip().splitlines() if ln.strip()][-2:])[:200]}
    wait = 5 * 60.0
    m = _RUNS_AT.search(text)
    if m:
        v = m.group(1)
        at = (float(v) / (1000 if len(v) > 11 else 1)) if v.isdigit() else (_ms(v) or 0) / 1000
        if at > now:
            wait = at - now + 120
    j = _JOB_ID.search(text)
    return {"state": "started", "message": "Sent as a veto call: it runs after the countdown unless you deny it.", "waitS": min(wait, 30 * 60),
            **({"jobId": j.group(1)} if j else {})}


def register_builtins(reg: Registry, *, root: Path, repo: str, hub_jobs: Callable[[], list[dict[str, Any]]],
                      github_svc: Any = None, vps_call: Callable[..., dict[str, Any]] | None = None) -> None:
    tok = lambda: os.environ.get("GITHUB_TOKEN", "")  # noqa: E731

    reg.register({"id": "claude-code-token", "label": "Claude sign-in (Claude Code)", "service": "claude", "order": 22,
                  "when": lambda: bool(_claude_token()), "run": lambda: probes.claude_code_token(_claude_token()),
                  "fix": _keys_fix("Sign in again"),
                  "instructions": ["Settings → Plugins → AI keys: add a fresh Claude sign-in (or run claude /login on the VPS)."]}, OWNER)
    reg.register({"id": "openai-key", "label": "OpenAI key", "service": "claude", "order": 27,
                  "when": lambda: bool(os.environ.get("OPENAI_API_KEY")), "run": lambda: probes.openai_key(os.environ.get("OPENAI_API_KEY", "")),
                  "links": [{"label": "OpenAI → API keys", "url": "https://platform.openai.com/api-keys"}],
                  "instructions": ["Make a new key on OpenAI and set OPENAI_API_KEY for the console (Coolify → axf-console → Environment)."]}, OWNER)
    reg.register({"id": "elevenlabs-key", "label": "ElevenLabs key", "service": "claude", "order": 28,
                  "when": lambda: bool(os.environ.get("ELEVENLABS_API_KEY")), "run": lambda: probes.elevenlabs_key(os.environ.get("ELEVENLABS_API_KEY", "")),
                  "links": [{"label": "ElevenLabs → API keys", "url": "https://elevenlabs.io/app/settings/api-keys"}],
                  "instructions": ["Make a new key on ElevenLabs and set ELEVENLABS_API_KEY for the console."]}, OWNER)

    def ntfy() -> dict[str, Any]:
        cfg, sec = (_read(f) for f in _alerts_files())
        n = cfg.get("ntfy") or {}
        return probes.ntfy(str(n.get("server") or "https://ntfy.sh"), str(n.get("topic") or ""), str(sec.get("ntfyToken") or ""))
    reg.register({"id": "ntfy", "label": "ntfy topic", "service": "console", "order": 6, "run": ntfy,
                  "when": lambda: bool((_read(_alerts_files()[0]).get("ntfy") or {}).get("enabled")),
                  "fix": {"type": "settings", "tab": "alerts", "label": "Open alert settings"},
                  "instructions": ["Settings → Alerts → ntfy: check the topic and token, then Send a test."]}, OWNER)

    def _phone_gone() -> str:
        """'<phone> is offline: last seen …' when the paired phone (axf.phone@1) has been silent for over a day, else ''."""
        try:
            phone = plugin_services.get("axf.phone@1")
            st = phone.status() if phone is not None else None
            if not st or not st.get("paired") or st.get("online"):
                return ""
            seen = str(st.get("lastSeenAt") or "")
            silent = time.time() - calendar.timegm(time.strptime(seen[:19], "%Y-%m-%dT%H:%M:%S")) if seen else PHONE_GONE_S + 1
            if silent <= PHONE_GONE_S:
                return ""
            name = str((st.get("device") or {}).get("name") or "the paired phone")[:60]
            return f"{name} is {str(st.get('presence') or 'offline')[:80]}"
        except Exception:  # noqa: BLE001 — a phone plugin that cannot answer is not this check's failure
            return ""

    def push_path() -> dict[str, Any]:
        cfg = _read(_alerts_files()[0])
        if (cfg.get("sources") or {}).get("system") is False:
            return {"status": "error", "summary": "System alerts are switched off in Settings → Alerts, so broken keys and checks never reach the phone."}
        rules = (cfg.get("rules") or {}).get("channels") or {}
        bell = (rules.get("bell") or {"min": "info"}).get("min", "info")
        if bell == "off":
            return {"status": "error", "summary": "The console's alert list is off, and that's what Phone Connect is sent from: nothing reaches your phone."}
        # the last hop: a paired phone that has been offline for over a day gets nothing, and with no other push channel
        # on, nobody is told anything (Dec 6 2026: ten days of pipeline alerts went to a phone that was offline)
        gone = _phone_gone()
        other = bool((cfg.get("ntfy") or {}).get("enabled") and (cfg.get("ntfy") or {}).get("topic")) or bool((cfg.get("webpush") or {}).get("enabled"))
        if gone and not other:
            return {"status": "error", "summary": f"No alert reaches your phone: {gone}. Failed builds, a stalled build and a red main are only in the console's alert list.",  # theme-ok (the CI state, not a colour)
                    "details": ["On the phone: open the Phone Connect app and leave it running (switch Watch on).",
                                "If it stays offline: Settings → Plugins → Phone Connect → New code, then Re-pair in the app with that code.",
                                "Or turn on a second channel: Settings → Alerts → ntfy or web push."]}
        return {"status": "ok", "summary": "Red items are raised as console alerts; Phone Connect turns them into phone notifications."}
    reg.register({"id": "push-path", "label": "Push to the phone", "service": "console", "order": 5, "run": push_path,
                  "fix": {"type": "settings", "tab": "alerts", "label": "Open alert settings"},
                  "instructions": ["Settings → Alerts: turn the System source on and keep the bell on.", "AmberX → Monitor: Dev Console alerts on."]}, OWNER)

    reg.register({"id": "git-push", "label": "git push from the VPS checkout", "service": "github", "order": 13,
                  "when": lambda: (root / ".git").exists(), "run": lambda: probes.git_push(str(root)),
                  "fix": {"type": "host", "command": "gh auth setup-git && git -C /opt/axf push --dry-run origin HEAD:refs/heads/axf-health-probe"},
                  "instructions": ["On the VPS: gh auth login (or store a token with git's credential helper), then gh auth setup-git.",
                                   "The check runs git push --dry-run, which signs in and stops before sending anything."]}, OWNER)

    gh_ci = github_svc.client(user_agent="axf-console-health") if github_svc is not None else None
    reg.register({"id": "ci-main", "label": "CI on main", "service": "github", "order": 14,
                  "when": lambda: bool(tok()) or (github_svc is not None and github_svc.hub.configured()),
                  "run": lambda: probes.github_ci_main_via(gh_ci, repo) if gh_ci is not None else probes.github_ci_main(tok(), repo),
                  "links": [{"label": "Actions on main", "url": f"https://github.com/{repo}/actions?query=branch%3Amain"}],
                  "instructions": ["Auto fix hands the failing run to the agent who owns the ci-fix job (agent-job.mjs ci-fix): "
                                   "it fixes each failure at the root on a branch and opens a small PR that auto-merges.",
                                   "By hand: open the failing run, fix it on a branch, merge the fix."]}, OWNER)
    reg.add_autofix("ci-main", {"label": "Queue a CI fix for a free agent",
                                "run": lambda: queue_ci_fix(reg.checks()["ci-main"]["run"]())}, OWNER)

    def stuck() -> dict[str, Any]:
        svc = plugin_services.get("axf.changes@1")
        return builds_stuck(svc.summaries(), time.time() * 1000)
    reg.register({"id": "builds-stuck", "label": "Stuck builds", "service": "console", "order": 7, "interval": 5 * 60,
                  "when": lambda: plugin_services.get("axf.changes@1") is not None, "run": stuck,
                  "fix": {"type": "action", "label": "Mark them stalled"},
                  "instructions": ["Mark them stalled finishes each stuck entry as failed (it stays in the log), so the Build manager stops showing it running.",
                                   "To carry one on, open it in the Build manager and use its resume prompt."]}, OWNER)

    reg.register({"id": "veto-calls", "label": "Hub calls denied or expired", "service": "axhub", "order": 62, "severity": "warn",
                  "run": lambda: veto_calls(hub_jobs(), time.time() * 1000),
                  "links": [{"label": "axHub approvals", "url": "https://axhub.amberxai.com/auth/admin/approvals"}],
                  "instructions": ["Denied on purpose? Nothing to do. Expired? Run the fix again from its row and approve it in time."]}, OWNER)

    def ctr() -> dict[str, Any]:
        svc = plugin_services.get("axf.containers@1")
        if not svc.status().get("ok"):
            return {"status": "unknown", "summary": "The Docker proxy isn't reachable, so containers can't be listed."}
        r = containers(svc.list())
        if r.get("names"):
            r["fix"] = {"type": "host", "command": f"docker logs --tail 80 {r['names'][0]}"}
        return r
    reg.register({"id": "containers", "label": "Containers restarting", "service": "vps", "order": 35,
                  "when": lambda: plugin_services.get("axf.containers@1") is not None, "run": ctr,
                  "instructions": ["Read the container's last log lines (Fix runs docker logs through axHub), fix the cause, then redeploy it in Coolify."]}, OWNER)

    def amberx_bk() -> dict[str, Any]:
        svc = plugin_services.get("axf.containers@1")
        if not svc.status().get("ok"):
            return {"status": "unknown", "summary": "The Docker proxy isn't reachable, so the AmberX backup container can't be checked."}
        return amberx_backups(svc.list())
    reg.register({"id": "amberx-backups", "label": "AmberX app backups", "service": "vps", "order": 34, "interval": 15 * 60,
                  "when": lambda: plugin_services.get("axf.containers@1") is not None, "run": amberx_bk,
                  "instructions": ["Fix runs docker logs on the backup container through axHub; read the cause, fix it in /opt/amberx-app/src/deploy/prod, then: docker compose -p amberx-app --env-file /opt/amberx-app/.env up -d --no-deps backup.",
                                   "Take a dump now: docker exec amberx-app-backup-1 /bin/sh /usr/local/bin/backup.sh --once (dumps live in /opt/amberx-app/backups, 14 days kept)."]}, OWNER)

    reg.register({"id": "disk", "label": "Disk space", "service": "vps", "order": 36, "run": lambda: probes.disk("/"),
                  "fix": {"type": "host", "command": DISK_FIX},
                  **({"autoFix": {"label": "Clear old Docker build cache and images", "run": lambda: veto_fix(DISK_FIX, vps_call)}} if vps_call else {}),
                  "instructions": ["Auto fix clears Docker build cache older than 3 days and unused images older than a week, as a veto call (deny it on the countdown to stop it)."]}, OWNER)

    # Ask first by default: marking stalled closes change-log entries, and closing one is Brett's call (repo rule).
    reg.add_autofix("builds-stuck", {"label": "Mark the stuck builds stalled", "mode": "ask", "run": lambda: {"state": "done", "message": fix_builds_stuck()}}, OWNER)

    # axf-data: reachable, last backup age, verify result; auto fix = backup now or restart (veto calls)
    from . import axf_data
    axf_data.register(reg, (lambda cmd: veto_fix(cmd, vps_call)) if vps_call else None, OWNER)

    # a build whose merge broke the smoke test on main and was reverted (the lander pushed its own alert)
    from . import fix_merge
    fix_merge.register(reg, OWNER)

    # a build the lander is stuck on (a line repeated pass after pass, the watchdog's lander/stalls row); auto fix clears it
    from . import lander_stall
    lander_stall.register(reg, OWNER)

    # a build the pipeline summary shows that can't be opened or archived (the watchdog's build reach findings)
    from . import build_reach
    build_reach.register(reg, OWNER)

    if github_svc is not None:
        register_github(reg, github_svc)


def register_github(reg: Registry, svc: Any) -> None:
    """github@1: the hub route's own check, and the dead console token's auto-fix (switch to the hub route)."""
    def hub_check() -> dict[str, Any]:
        st = svc.status(refresh=True)
        if st.get("ok"):
            who = f" as {st['login']}" if st.get("login") else ""
            return {"status": "ok", "summary": f"GitHub through axHub works{who} (route: {'axHub first' if st.get('route') == 'hub' else 'local token first'})."}
        return {"status": "error", "summary": f"GitHub through axHub doesn't work: {st.get('why') or 'no answer'}.",
                "breaks": "If the console's own GitHub token dies too, the console can't reach GitHub at all."}
    reg.register({"id": "github-hub", "label": "GitHub through axHub", "service": "github", "order": 12, "severity": "warn",
                  "when": lambda: svc.hub.configured(), "run": hub_check,
                  "links": [{"label": "axHub services", "url": "https://axhub.amberxai.com/#/services"}],
                  "instructions": ["axHub → Services → github: check its token there (it stays in the hub vault)."]}, OWNER)

    def switch() -> dict[str, Any]:
        st = svc.status(refresh=True)
        if not st.get("ok"):
            return {"state": "failed", "message": f"GitHub through axHub doesn't work either ({st.get('why') or 'no answer'})"}
        before = svc.route()
        if before != "hub":
            svc.set_route("hub", by="auto-fix")
        who = f" as {st['login']}" if st.get("login") else ""
        return {"state": "done", "mitigated": True,
                "message": f"console GitHub calls go through axHub{who} ({'switched from the local token' if before != 'hub' else 'already the route'}). "
                           "Writes with no hub route (the push banner's PRs, merges and auto-merge) still need a new local token."}
    reg.add_autofix("github-token", {"label": "Send GitHub calls through axHub", "run": switch,
                                     "mitigated": lambda: svc.route() == "hub" and bool(svc.status().get("ok"))}, OWNER)


def fix_builds_stuck() -> str:
    """Mark stalled: every stuck entry is finished as failed (stalled) through axf.changes@1; it stays in the log."""
    svc = plugin_services.get("axf.changes@1")
    if svc is None:
        raise RuntimeError("the Codebase changes plugin isn't installed")
    now = time.time() * 1000
    n = 0
    for e in svc.summaries():
        seen = _ms(e.get("lastSeenAt") or e.get("updatedAt"))
        if (e.get("status") == "running" and not e.get("closed") and seen is not None and now - seen > STUCK_MS) or \
                (e.get("status") in ("failed", "cancelled") and not e.get("closed") and _quick(e, now)):
            svc.abandon(str(e["id"]), by="systems-check")
            n += 1
    return f"marked {n} stuck build{'s' if n != 1 else ''} stalled"


_ci_fix_queued: dict[str, str] = {}  # main commit → the job run queued for it, so one red commit gets one fix job


def _agent_job(*args: str) -> dict[str, Any]:
    """framework/cli/agent-job.mjs: the router picks the agent who owns the job type (on duty, under budget)."""
    proc = subprocess.run(["node", str(cx.ROOT / "framework" / "cli" / "agent-job.mjs"), *args, "--json"], cwd=cx.ROOT,
                          capture_output=True, text=True, timeout=120)
    out = proc.stdout.strip().splitlines()
    try:
        return json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-300:] or "no output"}
    except json.JSONDecodeError:
        return {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-300:]}


def queue_ci_fix(ci: dict[str, Any], run: Callable[..., dict[str, Any]] | None = None) -> dict[str, Any]:
    """Auto fix for ci-main: hand the failing run (its link, failing jobs and commit) to the ci-fix job's owner."""
    if ci.get("status") != "error":
        return {"state": "done", "message": "CI on main is not red any more."}
    sha = str(ci.get("sha") or "")
    if sha and sha in _ci_fix_queued:
        return {"state": "started", "message": f"a CI fix is already queued for {sha[:7]} ({_ci_fix_queued[sha]})"}
    jobs = ", ".join(ci.get("jobs") or []) or "every failing job of that run"
    r = (run or _agent_job)("ci-fix", "--input", f"run={ci.get('link') or ''}", "--input", f"jobs={jobs}"[:2000], "--input", f"sha={sha}")
    if not r.get("ok"):
        return {"state": "failed", "message": f"couldn't queue the CI fix: {str(r.get('error') or r.get('why') or 'no agent free')[:200]}"}
    rid = str(r.get("runId") or "")
    if sha:
        _ci_fix_queued[sha] = rid
    return {"state": "started", "jobId": rid, "link": str(ci.get("link") or ""),
            "message": f"queued for {r.get('agent') or 'an agent'} ({rid}): {jobs}"}


def _quick(e: dict[str, Any], now: float) -> bool:
    start, end = _ms(e.get("startedAt") or e.get("createdAt")), _ms(e.get("finishedAt"))
    return bool(start and end and 0 <= end - start <= QUICK_EXIT_MS and now - end <= RECENT_MS)
