"""Voice control (Phone Connect 2.0): every command the AmberX shell and its apps register can be run by voice from the phone.

The shell and each app on it hand their commands to Phone Connect through axf.phone@1 (never by naming this plugin),
the same way they say where they live (`register_site`):

    phone = plugin_services.get("axf.phone@1")          # None = Phone Connect is off: nothing to do, nothing breaks
    phone.register_commands("expenses", [
        {"id": "expenses.open", "title": "Open expenses", "open": "view:expenses"},
        {"id": "expenses.add", "title": "Add an expense", "phrases": ["add expense", "new expense"], "takes": "text"},
        {"id": "expenses.clear", "title": "Clear all expenses", "effect": "destructive"},
    ], run=lambda command_id, call: {...}, title="Expenses", by="expenses")
    phone.unregister_commands("expenses")               # when it is switched off or uninstalled

A command is `{id, title, phrases?, effect?, open?, takes?, confirm?}`:
  - `phrases`  what Brett says; none given = the title, so a command that is registered can always be said.
  - `effect`   read | navigate | write | destructive (default: navigate with `open`, else write). A destructive command,
               or one with `confirm: true`, is asked back first ("Say yes to go on") and runs on "yes" within CONFIRM_S.
  - `open`     a console-control@1 address or an action deep link on the site: the phone opens the site there (the site
               must have registered where it lives). `{text}` in it is replaced by what was said after the phrase.
  - `takes`    "text": the words after the phrase are handed to the command ("add expense dunkin 4.25").
  - no `open`  the site's `run(command_id, call)` runs it on the server; `call` = {text, heard, by, site, front}. It
               answers a line to say back, or {ok, say, …}, or nothing.

Matching is deterministic and never guesses: the whole phrase, or the phrase then free text for a command that takes
it, or every word of the phrase present in what was said (at least half of it). "in <site> …" / "<site> …" narrows to
one site. Two commands that fit equally well are asked back ("Which one: … or …?"), never picked. A phrase nothing
here fits goes on to the console as before (service.voice_in → console action phone.voice), so the console's own
commands keep working by voice. "what can I say" lists what is registered.

Deciding is never a voice command: a command whose id, title or phrase is a deciding word (approve, deny, veto, reject,
shelve) is refused when it is registered. Approvals are decided on the hub's own page only.

The list lives in memory, built as plugins load, like the site list and the health registry: it is not data, so
nothing is stored, and a plugin that is gone has no commands after a restart.
"""
from __future__ import annotations

import re
import threading
import time
from typing import Any, Callable

FRAME = "phone-voice@1"
EFFECTS = ("read", "navigate", "write", "destructive")
DECIDING_WORDS = ("approve", "approves", "approved", "approval", "deny", "denies", "denied", "veto", "vetoes", "reject", "rejects", "shelve", "shelves")
SET_ID = re.compile(r"^[a-z][a-z0-9-]{1,39}$", re.ASCII)
COMMAND_ID = re.compile(r"^[a-z0-9][a-z0-9._:-]{0,79}$", re.ASCII)
TITLE_MAX = 80
PHRASE_MAX = 120
PHRASES_MAX = 12
OPEN_MAX = 500
COMMANDS_MAX = 500  # per site
SETS_MAX = 50
CONFIRM_S = 30.0  # how long "Say yes to go on" waits for the yes
LIST_MAX = 200  # commands carried on status (the console lists and searches them); the count is always whole
SAY_MAX = 300
# words that carry no meaning in a spoken command; dropped from both sides before words are compared
STOP = frozenset(("a", "an", "the", "my", "me", "to", "of", "please", "for", "up", "now"))
LEAD = ("hey amber", "ok amber", "okay amber", "amber", "please", "can you", "could you", "would you", "will you", "i want to", "i need to", "go ahead and")
YES = frozenset(("yes", "yeah", "yep", "yup", "confirm", "do it", "go on", "go ahead", "sure", "ok", "okay"))
NO = frozenset(("no", "nope", "cancel", "stop", "never mind", "nevermind", "dont", "do not"))
HELP = re.compile(r"^(?:what can i say|what can you do|voice commands|list (?:the )?(?:voice )?commands|help)(?: (?:in|on|for) (?P<site>.+))?$")

Runner = Callable[[str, dict[str, Any]], Any]
Opener = Callable[[str, str], dict[str, Any]]


class VoiceError(Exception):
    """A registration that cannot be taken at all (a bad site id, too many sites). `code` is a wire error code."""

    def __init__(self, code: str, message: str, detail: Any = None):
        super().__init__(message)
        self.code, self.message, self.detail = code, message, detail


_lock = threading.RLock()
_sets: dict[str, dict[str, Any]] = {}
_pending: dict[str, dict[str, Any]] = {}  # who is speaking → the command waiting for their yes


def clean(text: Any) -> str:
    """What was said, as plain lower-case words: no punctuation (a decimal point inside a number stays), one space."""
    t = str(text or "").lower().replace("’", "").replace("'", "")
    t = re.sub(r"(?<!\d)\.|\.(?!\d)", " ", t)
    t = re.sub(r"[^a-z0-9.]+", " ", t, flags=re.ASCII)
    return " ".join(t.split())


def _strip_lead(t: str) -> str:
    """Without the polite start and end ("hey amber, could you … please")."""
    again = True
    while again:
        again = False
        for lead in LEAD:
            if t.startswith(lead + " "):
                t, again = t[len(lead) + 1:], True
    return t[: -len(" please")] if t.endswith(" please") else t


def _words(t: str) -> list[str]:
    return [w for w in t.split() if w not in STOP]


def _deciding(*texts: str) -> bool:
    return any(w in DECIDING_WORDS for t in texts for w in re.split(r"[^a-z]+", t.lower()))


def _command(raw: Any, has_runner: bool) -> tuple[dict[str, Any] | None, str]:
    """One command as kept, or why it is refused."""
    if not isinstance(raw, dict):
        return None, "a command is an object {id, title, …}"
    cid = str(raw.get("id") or "").strip()
    if not COMMAND_ID.match(cid):
        return None, "id is 1 to 80 lower-case letters, digits, dots, dashes, colons or underscores"
    title = " ".join(str(raw.get("title") or "").split())[:TITLE_MAX]
    if not title:
        return None, "title is missing"
    given = raw.get("phrases") if isinstance(raw.get("phrases"), list) else []
    phrases = list(dict.fromkeys(p for p in (_strip_lead(clean(str(x)[:PHRASE_MAX])) for x in given[:PHRASES_MAX]) if _words(p)))
    if not phrases:
        phrases = [p for p in (_strip_lead(clean(title)),) if _words(p)]
    if not phrases:
        return None, "nothing in it can be said: give it a title or a phrase with words in it"
    if _deciding(cid, title, *phrases):
        return None, "deciding (approve, deny, veto, reject, shelve) is never a voice command"
    opens = str(raw.get("open") or "").strip()
    if len(opens) > OPEN_MAX:
        return None, f"open is up to {OPEN_MAX} characters"
    if not opens and not has_runner:
        return None, "nothing runs it: give it `open`, or register the commands with `run`"
    effect = str(raw.get("effect") or ("navigate" if opens else "write"))
    if effect not in EFFECTS:
        return None, f"effect is one of {', '.join(EFFECTS)}"
    takes = "text" if raw.get("takes") in ("text", True) else ""
    return {"id": cid, "title": title, "phrases": phrases, "effect": effect, "open": opens, "takes": takes,
            "confirm": effect == "destructive" or raw.get("confirm") is True}, ""


def register(site: Any, commands: Any, run: Runner | None = None, title: Any = "", by: Any = "") -> dict[str, Any]:
    """A site (the shell, an app on it, a plugin) hands over its commands; registering again replaces its list. A
    command that cannot be taken is left out and named in `refused` with the reason: the rest still register."""
    sid = str(site or "").strip()
    if not SET_ID.match(sid):
        raise VoiceError("validation", "a site id is 2 to 40 lower-case letters, digits or dashes", {"id": sid[:60]})
    if run is not None and not callable(run):
        raise VoiceError("validation", "run is a function (command_id, call)")
    kept: dict[str, dict[str, Any]] = {}
    refused: list[dict[str, str]] = []
    for raw in commands if isinstance(commands, (list, tuple)) else []:
        c, why = _command(raw, run is not None)
        if c is not None and c["id"] in kept:
            c, why = None, "the same id twice"
        if c is not None and len(kept) >= COMMANDS_MAX:
            c, why = None, f"no more than {COMMANDS_MAX} commands for one site"
        if c is None:
            refused.append({"id": str(raw.get("id") if isinstance(raw, dict) else "")[:80], "why": why})
        else:
            kept[c["id"]] = c
    with _lock:
        if sid not in _sets and len(_sets) >= SETS_MAX:
            raise VoiceError("validation", f"no more than {SETS_MAX} sites with voice commands")
        _sets[sid] = {"site": sid, "title": " ".join(str(title or "").split())[:TITLE_MAX] or sid, "by": str(by or "")[:80], "commands": kept, "run": run}
        _pending.clear()  # a yes never runs a command from a list that was just replaced
    return {"ok": True, "site": sid, "commands": len(kept), "refused": refused}


def unregister(site: Any) -> dict[str, Any]:
    """What a plugin calls when it is switched off or uninstalled: its commands are gone at once. Unknown = nothing to do."""
    with _lock:
        gone = _sets.pop(str(site or "").strip(), None)
        _pending.clear()
    return {"ok": True, "removed": len(gone["commands"]) if gone else 0}


def reset() -> None:
    """Forget everything (tests)."""
    with _lock:
        _sets.clear()
        _pending.clear()


def _view(s: dict[str, Any], c: dict[str, Any]) -> dict[str, Any]:
    return {"key": f"{s['site']}/{c['id']}", "site": s["site"], "siteTitle": s["title"], "id": c["id"], "title": c["title"], "say": c["phrases"][0],
            "phrases": list(c["phrases"]), "effect": c["effect"], "open": c["open"], "takes": c["takes"], "confirm": c["confirm"]}


def commands(site: Any = "") -> list[dict[str, Any]]:
    """Every registered command (one site's with `site`), by site then id. Never the run function."""
    sid = str(site or "").strip()
    with _lock:
        return [_view(s, s["commands"][k]) for key, s in sorted(_sets.items()) if not sid or key == sid for k in sorted(s["commands"])]


def summary() -> dict[str, Any]:
    """What status and the phone's hello carry: how many commands, from which sites, and the list (up to LIST_MAX)."""
    every = commands()
    with _lock:
        sites = [{"id": k, "title": s["title"], "by": s["by"], "commands": len(s["commands"])} for k, s in sorted(_sets.items())]
    return {"$axf": FRAME, "commands": len(every), "sites": sites, "list": every[:LIST_MAX], "more": max(0, len(every) - LIST_MAX),
            "examples": [c["say"] for c in every[:6]], "help": "what can I say"}


# ---- matching

def _narrow(t: str) -> tuple[str, str]:
    """"in expenses add an expense" / "expenses add an expense" / "add an expense in expenses" → (site, the rest)."""
    with _lock:
        names = sorted(((clean(n), k) for k, s in _sets.items() for n in (k.replace("-", " "), s["title"]) if clean(n)), key=lambda x: -len(x[0]))
    for name, sid in names:
        for lead in (f"in {name} ", f"on {name} ", f"{name} "):
            if t.startswith(lead) and t[len(lead):]:
                return sid, t[len(lead):]
        for tail in (f" in {name}", f" on {name}"):
            if t.endswith(tail) and t[: -len(tail)]:
                return sid, t[: -len(tail)]
    return "", t


def _score(c: dict[str, Any], t: str, tw: list[str]) -> tuple[float, str]:
    """How well one command fits what was said, and the free text after its phrase. 0 = it doesn't."""
    best: tuple[float, str] = (0.0, "")
    for p in c["phrases"]:
        if t == p or tw == _words(p):
            return 100.0, ""
        pw = _words(p)
        if c["takes"] and len(tw) > len(pw) and tw[: len(pw)] == pw:
            best = max(best, (90.0 + len(pw) / 100, _rest(t, pw)))
        elif not c["takes"] and pw and set(pw) <= set(tw) and len(pw) * 2 >= len(tw):
            best = max(best, (60.0 + 20.0 * len(pw) / len(tw), ""))
    return best


def _rest(t: str, pw: list[str]) -> str:
    """The words of `t` after the phrase's words (stop words inside the phrase part are skipped with it)."""
    words, i = t.split(), 0
    for want in pw:
        while i < len(words) and words[i] != want:
            i += 1
        i += 1
    return " ".join(words[i:])


def match(text: Any, front: Any = "") -> dict[str, Any] | None:
    """The command a phrase names: {kind: match, command, rest}, {kind: ambiguous, candidates} or None. `front` = the
    site the phone has in front; it wins a tie."""
    t = _strip_lead(clean(text))
    if not t:
        return None
    sid, t2 = _narrow(t)
    with _lock:
        every = [(s, c) for s in _sets.values() for c in s["commands"].values()]
    mine = [(s, c) for s, c in every if s["site"] == sid]
    hits: list[tuple[float, str, dict[str, Any], dict[str, Any]]] = []
    # named site: its commands with the name taken off, then with it left on (a phrase may start with the site's own
    # name), then everything (the first word was not a site after all)
    for said, pool in ((t2, mine), (t, mine), (t, every)) if sid else ((t, every),):
        tw = _words(said)
        for s, c in pool:
            score, rest = _score(c, said, tw)
            if score > 0:
                hits.append((score, rest, s, c))
        if hits:
            break
    if not hits:
        return None
    top = max(h[0] for h in hits)
    best = list({f"{h[2]['site']}/{h[3]['id']}": h for h in hits if h[0] == top}.values())
    if len(best) > 1 and front:
        here = [h for h in best if h[2]["site"] == str(front)]
        best = here if len(here) == 1 else best
    if len(best) > 1:
        return {"kind": "ambiguous", "candidates": [_view(h[2], h[3]) for h in sorted(best, key=lambda h: (h[2]["site"], h[3]["id"]))]}
    _, rest, s, c = best[0]
    return {"kind": "match", "command": _view(s, c), "rest": rest}


# ---- running

def _answer(heard: str, ok: bool, say: str, **more: Any) -> dict[str, Any]:
    return {"$axf": FRAME, "ok": ok, "heard": heard, "say": " ".join(str(say).split())[:SAY_MAX], **more}


def _list(heard: str, site_words: str) -> dict[str, Any] | None:
    with _lock:
        sid = next((k for k, s in _sets.items() if site_words in (clean(k.replace("-", " ")), clean(s["title"]))), "") if site_words else ""
    if site_words and not sid:
        return None  # a site nobody registered: the console may know it
    every = commands(sid)
    if not every:
        return None  # nothing registered here: the console answers as before
    with _lock:
        where = f" in {_sets[sid]['title']}" if sid in _sets else ""
    first = ", ".join(f'"{c["say"]}"' for c in every[:6])
    return _answer(heard, True, f"{len(every)} voice command{'s' if len(every) != 1 else ''}{where}. Try: {first}.", intent="help", commands=every[:LIST_MAX])


def _do(heard: str, view: dict[str, Any], rest: str, by: str, opener: Opener | None, front: str) -> dict[str, Any]:
    cmd = {k: view[k] for k in ("site", "siteTitle", "id", "title", "effect")}
    with _lock:
        s = _sets.get(view["site"])
        runner = s["run"] if s and view["id"] in s["commands"] else None
        still = bool(s and view["id"] in s["commands"])
    if not still:
        return _answer(heard, False, f"{view['title']} is not available.", code="unavailable", command=cmd)
    if view["open"]:
        if opener is None:
            return _answer(heard, False, f"{view['title']} is not available: nothing can open it right now.", code="unavailable", command=cmd)
        r = opener(view["site"], view["open"].replace("{text}", rest))
        if not r.get("ok", False) or r.get("available") is False:
            return _answer(heard, False, r.get("message") or f"{view['title']} is not available.", code="unavailable" if r.get("available") is False else str(r.get("code") or "failed"), command=cmd, result=r)
        return _answer(heard, True, f"{view['title']}.", command=cmd, result=r, **({"text": rest} if rest else {}))
    if runner is None:
        return _answer(heard, False, f"{view['title']} is not available.", code="unavailable", command=cmd)
    try:
        r = runner(view["id"], {"text": rest, "heard": heard, "by": by, "site": view["site"], "front": front})
    except Exception as e:  # noqa: BLE001 — a command that breaks says so; it never breaks the phone's link
        return _answer(heard, False, f"{view['title']} failed.", code="unexpected", command=cmd, result={"ok": False, "message": str(e)[:SAY_MAX]})
    if isinstance(r, dict):
        ok = r.get("ok", True) is not False
        say = r.get("say") or r.get("message") or (f"{view['title']}: done." if ok else f"{view['title']} failed.")
        return _answer(heard, ok, say, command=cmd, result=r, **({} if ok else {"code": str(r.get("code") or "failed")}), **({"text": rest} if rest else {}))
    return _answer(heard, True, str(r) if isinstance(r, str) and r.strip() else f"{view['title']}: done.", command=cmd, **({"text": rest} if rest else {}))


def run(text: Any, by: str = "phone", opener: Opener | None = None, who: str = "phone", front: Any = "", at: float | None = None) -> dict[str, Any] | None:
    """A spoken phrase → the registered command it names, run. None = nothing registered fits (the caller goes on to
    the console). `who` keys the yes / no of a command that asks first (one phone, one question at a time)."""
    heard = " ".join(str(text or "").split())
    t = _strip_lead(clean(heard))
    if not t:
        return None
    at = time.time() if at is None else at
    with _lock:
        waiting = _pending.get(who)
        if waiting and waiting["until"] < at:
            waiting = None
            _pending.pop(who, None)
        if waiting and (t in YES or t in NO):
            _pending.pop(who, None)
    if waiting and t in NO:
        return _answer(heard, True, f"Left alone: {waiting['view']['title']}.", intent="no", command={k: waiting["view"][k] for k in ("site", "siteTitle", "id", "title", "effect")})
    if waiting and t in YES:
        return {**_do(waiting["heard"], waiting["view"], waiting["rest"], by, opener, str(front or "")), "heard": heard, "intent": "yes"}
    h = HELP.match(t)
    if h:
        return _list(heard, h.group("site") or "")
    m = match(heard, front)
    if m is None:
        return None
    if m["kind"] == "ambiguous":
        names = [f"{c['title']} in {c['siteTitle']}" for c in m["candidates"][:4]]
        return _answer(heard, False, f"Which one: {', '.join(names[:-1])} or {names[-1]}?", code="ambiguous", candidates=m["candidates"])
    view = m["command"]
    if view["confirm"]:
        with _lock:
            _pending[who] = {"view": view, "rest": m["rest"], "heard": heard, "until": at + CONFIRM_S}
        what = "this deletes" if view["effect"] == "destructive" else "this changes things"
        return _answer(heard, True, f"{view['title']}: {what}. Say yes to go on, or no.", confirm=True, code="confirm", seconds=int(CONFIRM_S),
                       command={k: view[k] for k in ("site", "siteTitle", "id", "title", "effect")})
    return _do(heard, view, m["rest"], by, opener, str(front or ""))
