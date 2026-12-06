"""health@1 checks for the watchdogs themselves (Dec 5 2026, Brett: "I didn't know the watchdog wasn't running.").

A watchdog that stops is a red banner item and one phone push, never a quiet log. Four checks, each with an auto-fix:

  * `watchdog-l2-pass`   the pipeline watchdog (layer 2, cron axf-watchdog-l2, every minute) logged no pass in 5
                         minutes. Fix: run one pass (the cron's own line, once).
  * `session-watchdog`   the 20-minute session watchdog (expected-state, watchdog-last.json) or the watchdog audits
                         (cron axf-watchdog-audits, :17 and :47) have not passed in 45 minutes, or the last audit
                         failed (e.g. "verify:exit 1"). Fix: run a watchdog pass and the audits once.
  * `check-in-service`   claude-loop.service (the overnight check-in that repairs the pipeline) is failed or its last
                         run is older than 45 minutes. Fix: `systemctl reset-failed` + start.
  * `recovery-watchdog`  the recovery watchdog's cron (axf-build-watchdog) is installed but logged no pass in its
                         period. Skipped (no item) when the cron is absent.

Each check reads its source itself with the small readers below, in this order: the host file or unit (on the host,
or wherever /var/log, /etc/cron.d and systemctl are visible), then the pipeline-status snapshot the host writes into
the shared hub data folder every few minutes (what the console's container sees). A source that cannot be read, or a
snapshot that is itself stale, counts as failing: a watchdog nobody can see is a watchdog nobody is watching.

The checks run every minute between the monitor's 15-minute passes (`tick`), and the monitor pushes each new red
episode once through the alert hub (key `system:<id>`; notify types in this plugin's notify.json).

Test seams: AXF_SYSCHECK_LOG_DIR (default /var/log), AXF_SYSCHECK_CRON_DIR (default /etc/cron.d),
AXF_SYSCHECK_SYSTEMCTL (default systemctl; `off` = not visible here), AXF_PIPELINE_STATUS_DIR, AXF_EXPECTED_STATE_DIR.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
from calendar import timegm
from pathlib import Path
from typing import Any, Callable

L2_STALE_S = 5 * 60
SESSION_STALE_S = 45 * 60
CHECKIN_STALE_S = 45 * 60
RECOVERY_GRACE_S = 5 * 60
SNAPSHOT_STALE_S = 15 * 60
TAIL_BYTES = 64 * 1024

L2_CRON = "axf-watchdog-l2"
AUDITS_CRON = "axf-watchdog-audits"
RECOVERY_CRON = "axf-build-watchdog"
CHECKIN_UNIT = "claude-loop.service"

ISO = re.compile(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)")
SYSTEMD_TIME = re.compile(r"(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC")

Clock = Callable[[], float]


# ------------------------------------------------------------------ paths

def log_dir() -> Path:
    return Path(os.environ.get("AXF_SYSCHECK_LOG_DIR") or "/var/log")


def cron_dir() -> Path:
    return Path(os.environ.get("AXF_SYSCHECK_CRON_DIR") or "/etc/cron.d")


def _projects_data(sub: str) -> Path | None:
    projects = Path(os.environ.get("AXHUB_PROJECTS_DIR") or "/projects")
    d = projects / "amberx-axf" / "_data"
    return d / sub if d.is_dir() else None


def status_dir() -> Path | None:
    v = os.environ.get("AXF_PIPELINE_STATUS_DIR")
    return Path(v) if v else _projects_data("pipeline-status")


def expected_state_dir() -> Path | None:
    v = os.environ.get("AXF_EXPECTED_STATE_DIR")
    return Path(v) if v else _projects_data("expected-state")


def applies() -> bool:
    """The pipeline runs where this console can look: the host's cron folder has the layer 2 cron, or the shared
    pipeline-status folder exists. Elsewhere (a laptop console) the four checks have no item at all."""
    sd = status_dir()
    return (cron_dir() / L2_CRON).exists() or bool(sd and sd.is_dir())


# ------------------------------------------------------------------ small readers

def parse_iso(text: str) -> float | None:
    m = ISO.search(text or "")
    if not m:
        return None
    s = m.group(1)
    try:
        return float(timegm(time.strptime(s[:19], "%Y-%m-%dT%H:%M:%S")))
    except ValueError:
        return None


def parse_systemd(text: str) -> float | None:
    m = SYSTEMD_TIME.search(text or "")
    if not m:
        return parse_iso(text)
    try:
        return float(timegm(time.strptime(f"{m.group(1)} {m.group(2)}", "%Y-%m-%d %H:%M:%S")))
    except ValueError:
        return None


def tail(path: Path, max_bytes: int = TAIL_BYTES) -> list[str] | None:
    """The last lines of a log file; None when it cannot be read."""
    try:
        with path.open("rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - max_bytes))
            data = f.read()
    except OSError:
        return None
    lines = data.decode("utf-8", "replace").splitlines()
    if size > max_bytes and lines:
        lines = lines[1:]  # the first one is cut
    return [ln for ln in lines if ln.strip()]


def snapshot(clock: Clock = time.time) -> tuple[dict[str, Any] | None, str]:
    """The host's pipeline-status snapshot when it is fresh, else (None, why)."""
    d = status_dir()
    if not d:
        return None, "the shared pipeline-status folder is not there"
    f = d / "snapshot.json"
    try:
        snap = json.loads(f.read_text())
    except (OSError, ValueError) as e:
        return None, f"{f} cannot be read ({type(e).__name__})"
    at = parse_iso(str(snap.get("generatedAt") or "")) if isinstance(snap, dict) else None
    if at is None:
        return None, f"{f} has no generatedAt"
    if clock() - at > SNAPSHOT_STALE_S:
        return None, f"the host's pipeline-status snapshot is {ago(clock() - at)} old (its writer stopped too)"
    return snap, ""


def snapshot_service(sid: str, clock: Clock = time.time) -> tuple[dict[str, Any] | None, str]:
    snap, why = snapshot(clock)
    if snap is None:
        return None, why
    for s in snap.get("services") or []:
        if isinstance(s, dict) and s.get("id") == sid:
            return s, ""
    return None, f"the pipeline-status snapshot has no service {sid}"


def read_log(name: str, service_id: str, clock: Clock = time.time) -> dict[str, Any]:
    """A cron log: {ok, source, lines, lastRunAt?} or {ok: False, error}. The host file first, then the snapshot."""
    p = log_dir() / f"{name}.log"
    lines = tail(p)
    if lines is not None:
        return {"ok": True, "source": str(p), "lines": lines}
    svc, why = snapshot_service(service_id, clock)
    if svc is None:
        return {"ok": False, "error": f"{p} cannot be read here and {why}"}
    log = svc.get("log") or {}
    last = parse_iso(str((svc.get("lastRun") or {}).get("at") or ""))
    return {"ok": True, "source": f"pipeline-status snapshot ({log.get('source') or name})", "lines": [str(x) for x in log.get("lines") or [] if str(x).strip()],
            "lastRunAt": last, "state": svc.get("state")}


def cron_state(name: str, service_id: str, clock: Clock = time.time) -> dict[str, Any]:
    """Whether a cron job is installed: {installed: True | False, schedule?, source} or {installed: None, error}."""
    f = cron_dir() / name
    if cron_dir().is_dir():
        try:
            text = f.read_text()
        except FileNotFoundError:
            return {"installed": False, "source": str(f)}
        except OSError as e:
            return {"installed": None, "error": f"{f} cannot be read ({type(e).__name__})"}
        job = next((ln for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("#") and len(ln.split()) > 6), "")
        return {"installed": bool(job), "schedule": " ".join(job.split()[:5]) if job else "", "source": str(f)}
    svc, why = snapshot_service(service_id, clock)
    if svc is None:
        return {"installed": None, "error": f"{cron_dir()} is not visible here and {why}"}
    st = svc.get("state")
    return {"installed": st not in ("missing", "off"), "schedule": "", "source": "pipeline-status snapshot", "words": str(svc.get("schedule") or "")}


def unit_state(unit: str, snapshot_id: str, clock: Clock = time.time) -> dict[str, Any]:
    """A systemd unit: {ok, active, result, lastRunAt, installed, source} or {ok: False, error}."""
    sc = os.environ.get("AXF_SYSCHECK_SYSTEMCTL") or "systemctl"
    exe = None if sc == "off" else (sc if os.path.sep in sc else shutil.which(sc))
    if exe:
        try:
            r = subprocess.run([exe, "show", unit, "-p", "LoadState,ActiveState,Result,ExecMainStartTimestamp"],
                               capture_output=True, text=True, timeout=10)
            if r.returncode == 0 and "=" in r.stdout:
                kv = dict(ln.split("=", 1) for ln in r.stdout.splitlines() if "=" in ln)
                return {"ok": True, "source": f"systemctl show {unit}", "installed": kv.get("LoadState") not in ("not-found", ""),
                        "active": kv.get("ActiveState", ""), "result": kv.get("Result", ""), "lastRunAt": parse_systemd(kv.get("ExecMainStartTimestamp", ""))}
        except (OSError, subprocess.SubprocessError):
            pass
    svc, why = snapshot_service(snapshot_id, clock)
    if svc is None:
        return {"ok": False, "error": f"systemd is not visible here and {why}"}
    st = str(svc.get("state") or "")
    lr = svc.get("lastRun") or {}
    return {"ok": True, "source": "pipeline-status snapshot", "installed": st != "missing", "active": "failed" if st == "failed" else st,
            "result": str(lr.get("result") or ""), "lastRunAt": parse_iso(str(lr.get("at") or "")), "exit": lr.get("exit")}


def read_json(path: Path) -> dict[str, Any] | None:
    try:
        v = json.loads(path.read_text())
        return v if isinstance(v, dict) else None
    except (OSError, ValueError):
        return None


# ------------------------------------------------------------------ words

def ago(s: float) -> str:
    s = max(0, int(s))
    if s < 120:
        return f"{s} s"
    if s < 7200:
        return f"{s // 60} min"
    if s < 172800:
        return f"{s // 3600} h {s % 3600 // 60} min"
    return f"{s // 86400} days"


def when(ts: float | None) -> str:
    return time.strftime("%b %d %H:%M UTC", time.gmtime(ts)) if ts else "never"


def pass_stamp(log: dict[str, Any], pattern: re.Pattern[str]) -> float | None:
    """When a pass was last logged: its own line; else, from a snapshot whose short tail is all one pass's indented
    output, the log's last write. A tail of error lines is never taken as a pass."""
    at = last_stamp(log["lines"], pattern)
    if at is None and log.get("lastRunAt") and log["lines"] and all(ln[:1].isspace() for ln in log["lines"]):
        return log["lastRunAt"]
    return at


def last_stamp(lines: list[str], pattern: re.Pattern[str] | None = None) -> float | None:
    for ln in reversed(lines):
        if pattern is not None and not pattern.search(ln):
            continue
        t = parse_iso(ln)
        if t is not None:
            return t
    return None


# ------------------------------------------------------------------ the checks

L2_PASS = re.compile(r"^\d{4}-\d{2}-\d{2}T\S+Z \d+ issue")
AUDIT_RAN = re.compile(r"^\d{4}-\d{2}-\d{2}T\S+Z ran ")
RECOVERY_PASS = re.compile(r"^watchdog pass \d{4}-")


def check_l2(clock: Clock = time.time) -> dict[str, Any]:
    log = read_log(L2_CRON, "watchdog-l2", clock)
    if not log["ok"]:
        return {"status": "error", "summary": f"The pipeline watchdog's log cannot be read, so nobody can tell whether it runs: {log['error']}.",
                "details": ["What broke: the layer 2 watchdog log (axf-watchdog-l2).", "Unreadable counts as stopped."]}
    at = pass_stamp(log, L2_PASS)
    age = clock() - at if at else None
    details = [f"Read from {log['source']}.", f"Last pass: {when(at)}."]
    if age is None or age > L2_STALE_S:
        return {"status": "error", "summary": f"The pipeline watchdog (layer 2) has not logged a pass since {when(at)}" + (f" ({ago(age)} ago)." if age is not None else "."),
                "details": details}
    return {"status": "ok", "summary": f"Pipeline watchdog passed {ago(age)} ago.", "details": details}


def _audit_failures(line: str) -> list[str]:
    """'… ran verify:exit 1 model-gate:ok build-origin:ok' → ['verify:exit 1']; a line that is not a result is a failure."""
    if not AUDIT_RAN.search(line):
        return [line.strip()[:160]]
    body = AUDIT_RAN.sub("", line, count=1)
    parts = re.findall(r"([\w.-]+):(\S+(?: \d+)?)", body)
    return [f"{k}:{v}" for k, v in parts if v != "ok"]


def check_session(clock: Clock = time.time) -> dict[str, Any]:
    now = clock()
    problems: list[str] = []
    details: list[str] = []
    # the 20-minute session watchdog (expected-state): every pass writes watchdog-last.json
    d = expected_state_dir()
    last = read_json(d / "watchdog-last.json") if d else None
    if last is None:
        problems.append(f"the 20-minute session watchdog's last pass cannot be read ({(d / 'watchdog-last.json') if d else 'no expected-state folder'})")
    else:
        at = parse_iso(str(last.get("at") or ""))
        details.append(f"Session watchdog: last pass {when(at)}.")
        if at is None or now - at > SESSION_STALE_S:
            problems.append(f"the 20-minute session watchdog has not passed since {when(at)}" + (f" ({ago(now - at)} ago)" if at else ""))
    # the audits (:17 and :47)
    log = read_log(AUDITS_CRON, "watchdog-audits", clock)
    if not log["ok"]:
        problems.append(f"the watchdog audits' log cannot be read: {log['error']}")
    else:
        lines = log["lines"]
        at = pass_stamp(log, AUDIT_RAN)
        details.append(f"Audits: last run {when(at)}, read from {log['source']}.")
        if at is None or now - at > SESSION_STALE_S:
            problems.append(f"the watchdog audits have not run since {when(at)}" + (f" ({ago(now - at)} ago)" if at else ""))
        if lines:
            failed = _audit_failures(lines[-1])
            if failed:
                problems.append(f"the last audit failed: {', '.join(failed)}")
                details.append(f"Last audit line: {lines[-1][:200]}")
    if problems:
        s = "; ".join(problems)
        return {"status": "error", "summary": s[0].upper() + s[1:] + ".", "details": details}
    return {"status": "ok", "summary": "Session watchdog and its audits passed in the last 45 minutes.", "details": details}


def check_checkin(clock: Clock = time.time) -> dict[str, Any]:
    u = unit_state(CHECKIN_UNIT, "check-in", clock)
    if not u["ok"]:
        return {"status": "error", "summary": f"The overnight check-in's state cannot be read: {u['error']}.",
                "details": ["Unreadable counts as stopped: the session that repairs the pipeline may not be running."]}
    at = u.get("lastRunAt")
    age = clock() - at if at else None
    details = [f"Read from {u['source']}.", f"{CHECKIN_UNIT}: {u.get('active') or '?'} (result {u.get('result') or '?'}), last run {when(at)}."]
    if not u.get("installed"):
        return {"status": "error", "summary": f"{CHECKIN_UNIT} is not installed: the session that repairs the pipeline never runs.", "details": details}
    if u.get("active") == "failed":
        return {"status": "error", "summary": f"{CHECKIN_UNIT} is failed: its last run at {when(at)} ended with {u.get('result') or 'an error'}.", "details": details}
    if age is None or age > CHECKIN_STALE_S:
        return {"status": "error", "summary": f"The overnight check-in has not run since {when(at)}" + (f" ({ago(age)} ago)." if age is not None else "."), "details": details}
    return {"status": "ok", "summary": f"Overnight check-in ran {ago(age)} ago.", "details": details}


def cron_period_s(schedule: str) -> int:
    """How often a cron line runs, roughly: '* * * * *' → 60, '*/10 …' → 600, '17,47 * …' → 1800; daily 86400."""
    f = schedule.split()
    if len(f) < 5:
        return 60
    mi, hr = f[0], f[1]
    if hr != "*" and not hr.startswith("*/"):
        return 86400
    base = 3600 * int(hr[2:]) if hr.startswith("*/") and hr[2:].isdigit() else 3600
    if mi == "*":
        return 60
    if mi.startswith("*/") and mi[2:].isdigit():
        return 60 * int(mi[2:])
    n = len(mi.split(","))
    return max(60, base // max(1, n))


def recovery_installed(clock: Clock = time.time) -> bool:
    """The `when` of recovery-watchdog: no item when its cron is absent; unreadable counts as installed (then failing)."""
    return applies() and cron_state(RECOVERY_CRON, "build-watchdog", clock).get("installed") is not False


def check_recovery(clock: Clock = time.time) -> dict[str, Any]:
    c = cron_state(RECOVERY_CRON, "build-watchdog", clock)
    if c.get("installed") is None:
        return {"status": "error", "summary": f"Whether the recovery watchdog's cron is installed cannot be read: {c.get('error')}."}
    if c.get("installed") is False:
        return {"status": "ok", "summary": "The recovery watchdog's cron is not installed: nothing to watch."}
    period = cron_period_s(c.get("schedule") or "* * * * *")
    limit = period + RECOVERY_GRACE_S
    log = read_log(RECOVERY_CRON, "build-watchdog", clock)
    if not log["ok"]:
        return {"status": "error", "summary": f"The recovery watchdog's cron is installed but its log cannot be read: {log['error']}."}
    at = pass_stamp(log, RECOVERY_PASS)
    age = clock() - at if at else None
    details = [f"Cron {RECOVERY_CRON} ({c.get('schedule') or c.get('words') or 'schedule unknown'}), read from {log['source']}.",
               f"Last pass: {when(at)}; expected at least every {ago(limit)}."]
    if age is None or age > limit:
        return {"status": "error", "summary": f"The recovery watchdog's cron is installed but has not logged a pass since {when(at)}" + (f" ({ago(age)} ago)." if age is not None else "."),
                "details": details}
    return {"status": "ok", "summary": f"Recovery watchdog passed {ago(age)} ago.", "details": details}


# ------------------------------------------------------------------ fixes (one fixed VPS command each, as a veto call)

def run_cron_once(name: str) -> str:
    """Run a cron job's own command once, exactly as its /etc/cron.d line says (so the fix never drifts from the cron)."""
    return (f"cmd=$(awk '!/^[[:space:]]*#/ && NF>6 {{for(i=7;i<=NF;i++) printf \"%s \", $i; print \"\"; exit}}' /etc/cron.d/{name}); "
            f"[ -n \"$cmd\" ] || {{ echo 'no job in /etc/cron.d/{name}'; exit 1; }}; sh -c \"$cmd\"")


FIX_L2 = run_cron_once(L2_CRON)
FIX_SESSION = f"cd /opt/axf && node deploy/expected-state/watchdog.mjs run --trigger manual; {run_cron_once(AUDITS_CRON)}"
FIX_CHECKIN = f"systemctl reset-failed {CHECKIN_UNIT}; systemctl start --no-block {CHECKIN_UNIT}"
FIX_RECOVERY = run_cron_once(RECOVERY_CRON)

CHECKS: list[dict[str, Any]] = [
    {"id": "watchdog-l2-pass", "label": "Pipeline watchdog (layer 2)", "order": 24, "run": check_l2, "fix": FIX_L2, "fixLabel": "Run a watchdog pass",
     "breaks": "Nothing looks at stuck builds, dead sessions or usage limits: a jam stays put and nobody is told.",
     "instructions": ["tail /var/log/axf-watchdog-l2.log", "cat /etc/cron.d/axf-watchdog-l2", "Run a pass: cd /opt/axf && node deploy/watchdog/layer2.mjs run"]},
    {"id": "session-watchdog", "label": "Session watchdog and audits", "order": 24, "run": check_session, "fix": FIX_SESSION, "fixLabel": "Run a watchdog pass and the audits",
     "breaks": "Sessions that belong to no open build keep running, and the store audits (verify, model gate, build origin) catch nothing.",
     "instructions": ["node deploy/expected-state/watchdog.mjs status", "tail /var/log/axf-watchdog-audits.log",
                      "A failing audit: cd /opt/axf && node deploy/watchdog/audits.mjs run (shows which audit fails and why)"]},
    {"id": "check-in-service", "label": "Overnight check-in (claude-loop)", "order": 24, "run": check_checkin, "fix": FIX_CHECKIN, "fixLabel": "Reset and start claude-loop",
     "breaks": "The session that repairs the pipeline every 30 minutes does not run: broken builds wait for you.",
     "instructions": ["systemctl status claude-loop.service", "tail ~/hub/data/amberx-axf/claude-loop/loop.log",
                      "systemctl reset-failed claude-loop.service && systemctl start claude-loop.service"]},
    {"id": "recovery-watchdog", "label": "Recovery watchdog (cron)", "order": 24, "run": check_recovery, "fix": FIX_RECOVERY, "fixLabel": "Run a recovery watchdog pass",
     "when": lambda: recovery_installed(),
     "breaks": "Its cron is installed, so the other watchdogs may assume it is looking; it is not.",
     "instructions": ["tail /var/log/axf-build-watchdog.log", "cat /etc/cron.d/axf-build-watchdog",
                      "Not needed any more: remove /etc/cron.d/axf-build-watchdog and this check goes away"]},
]


def register(registry: Any, clock: Clock = time.time) -> list[str]:
    """Register the four watchdog checks on axf.health@1; returns their ids."""
    out = []
    for c in CHECKS:
        run, cmd = c["run"], c["fix"]
        registry.register({"id": c["id"], "label": c["label"], "service": "pipeline", "order": c["order"], "severity": "error",
                           "run": (lambda run=run: run(clock)), "interval": 60, "tick": True, "breaks": c["breaks"],
                           "when": c.get("when") or applies, "instructions": c["instructions"],
                           "autoFix": {"label": c["fixLabel"], "run": (lambda cmd=cmd: _vps(registry, cmd))}}, "systems-check")
        out.append(c["id"])
    return out


def _vps(registry: Any, command: str) -> dict[str, Any]:
    run = getattr(registry, "vps_run", None)
    if not callable(run):
        return {"state": "failed", "message": "no VPS route for the fix (axHub vps.run)"}
    r = run(command)
    return r if isinstance(r, dict) else {"state": "started", "message": str(r)}
