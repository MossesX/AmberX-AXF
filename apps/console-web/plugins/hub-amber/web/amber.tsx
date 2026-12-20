/*
 * Follow Amber for James's hub (Brett, Dec 20 2026, voice: "you follow Amber for voice control... Doesn't it need follow
 * Amber? Isn't follow Amber the voice control plugin?"). James's own copy of Brett's Follow Amber plugin
 * (plugins/follow-amber), reused where it fits and scoped to his app, his screens and his approvals only:
 *
 *   - one switch, saved in his app. On: whatever Amber names opens in his app (hubamber.show:<screen>[:<highlight>]),
 *     focused and highlighted (the framework's search flash, as in Brett's), with what she said as a note; and what waits
 *     for his OK on HIS hub (the approvals feed of the hub his page's wall is) pops up in his banner with an Open button
 *     that takes him to the hub's own page, where only his own tap decides. Off: nothing opens by itself, the mic is off
 *   - voice: the mic listens (this browser's speech recognition), and what he says opens one of his screens ("open my
 *     photos") or runs one of his own plugins' commands ("check again"); Amber answers out loud. hubamber.hear:<words>
 *     runs a line exactly as if it was heard (REST, MCP and the console-control address use it)
 *   - never Brett's console: only his screens and his own plugins' commands (core.ts), never one that deletes or resets
 *
 * Its widget (in his widgets bar, through the bar's slot) is the on/off switch plus the mic, showing when she is
 * listening or talking. Framework controls and engine classes only (Switch, Button; fx-row, fx-widget-*): no stylesheet.
 */
import { useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Switch, flashWhenReady, useRuntime } from '@console/axf/react';
import { approvalsWatcher, type ApprovalItem } from '@console/axf/libs/approvals';
import { APP_ATTR, APP_ID, SCREENS, approvalItem, hear, screenOf, voiceLabel, type Voice } from './core';

export const FOLDER = 'hub-amber';
export const MODULE = 'ai.amberx.axf.console.hub-amber';
/** The widgets bar's slot (James's Widgets plugin): named, never imported, so either plugin can be removed alone. */
export const WIDGETS_SLOT = 'hub-widgets.bar';
/** The widget's id in his widgets settings (the bar lists `<id>.hub-widget` commands). */
export const WIDGET_ID = 'hubamber';
export const SETTINGS_PANEL = 'hub-amber.settings';
const TITLE = 'Amber';

export const KEYS = {
  /** true = Follow Amber is on in his app */
  on: 'axf.hub-amber.on',
  /** false = Amber answers in a note only, not out loud */
  speak: 'axf.hub-amber.speak',
} as const;

const isJames = (): boolean => typeof document !== 'undefined' && document.documentElement.getAttribute(APP_ATTR) === APP_ID;

/* ---------- one state for the widget, its settings and the commands ---------- */

interface State { james: boolean; voice: Voice; heard: string; said: string; waiting: string[] }
let state: State = { james: false, voice: 'off', heard: '', said: '', waiting: [] };
const subs = new Set<() => void>();
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const amberState = (): Readonly<State> => state;

export const isOn = (rt: AxfRuntime): boolean => rt.settings.get(KEYS.on) === true;

/* ---------- voice: listening and talking back ---------- */

interface Recognition { lang: string; interimResults: boolean; maxAlternatives: number; start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null }
const recognitionClass = (): (new () => Recognition) | null => {
  const g = globalThis as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null;
};
export const canListen = (): boolean => recognitionClass() !== null;
let rec: Recognition | null = null;

/** Amber answers: a note, and out loud unless he switched that off. */
export function say(rt: AxfRuntime, text: string, tone: 'info' | 'warning' = 'info'): void {
  set({ said: text });
  rt.toast(text, tone, TITLE);
  const synth = (globalThis as unknown as { speechSynthesis?: { speak(u: unknown): void } }).speechSynthesis;
  const Utter = (globalThis as unknown as { SpeechSynthesisUtterance?: new (t: string) => { onend: (() => void) | null } }).SpeechSynthesisUtterance;
  if (rt.settings.get(KEYS.speak) === false || !synth || !Utter) return;
  const u = new Utter(text);
  u.onend = () => { if (state.voice === 'talking') set({ voice: isOn(rt) ? 'idle' : 'off' }); };
  set({ voice: 'talking' });
  synth.speak(u);
}

/** Start listening (Follow Amber on only). What he says is run by `run`. */
export function listen(rt: AxfRuntime): boolean {
  if (!isOn(rt)) { say(rt, 'Turn Follow Amber on first, then I can listen.', 'warning'); return false; }
  const R = recognitionClass();
  if (!R) { say(rt, "This browser can't listen. Type it instead: hubamber.hear with what you want.", 'warning'); return false; }
  rec?.stop();
  const r = new R();
  r.lang = 'en-US'; r.interimResults = false; r.maxAlternatives = 1;
  r.onresult = (e) => { const t = e.results[0]?.[0]?.transcript ?? ''; if (t) run(rt, t); };
  r.onend = () => { if (rec === r) rec = null; if (state.voice === 'listening') set({ voice: isOn(rt) ? 'idle' : 'off' }); };
  r.onerror = r.onend;
  rec = r;
  set({ voice: 'listening' });
  r.start();
  return true;
}

export function stopListening(rt: AxfRuntime): void {
  const r = rec; rec = null; r?.stop();
  if (state.voice === 'listening') set({ voice: isOn(rt) ? 'idle' : 'off' });
}

/** A screen of his is there to open (its command exists in his app right now). */
const screenWorks = (rt: AxfRuntime, action: string): boolean => !!rt.actions.get(action.split(':')[0] ?? '');

/** Run what he said: open one of his screens, run one of his commands, or switch Follow Amber. */
export function run(rt: AxfRuntime, text: string): boolean {
  set({ heard: text });
  if (state.voice === 'listening') set({ voice: 'idle' });
  const h = hear(text, rt.actions.list());
  if (h.kind === 'follow') { setFollow(rt, h.on); return true; }
  if (!isOn(rt)) return false;
  if (h.kind === 'stop') { stopListening(rt); say(rt, 'Okay.'); return true; }
  if (h.kind === 'screen') {
    if (!screenWorks(rt, h.screen.action)) { say(rt, `${h.screen.label} isn't in your hub right now.`, 'warning'); return false; }
    rt.dispatch(h.screen.action);
    say(rt, `Opening ${h.screen.label}.`);
    return true;
  }
  if (h.kind === 'command') {
    const ok = rt.dispatch(h.id);
    say(rt, ok ? `Done: ${h.label.replace(/^[^:]*:\s*/, '')}.` : "That didn't work.", ok ? 'info' : 'warning');
    return ok;
  }
  say(rt, `I didn't get "${h.text}". Try "open files" or "open photos".`, 'warning');
  return false;
}

/* ---------- Follow: Amber names a screen, it opens ---------- */

const findHighlight = (h: string): Element | null => {
  if (typeof document === 'undefined' || !h) return null;
  if (/^[#.[]/.test(h)) { try { return document.querySelector(h); } catch { return null; } }
  const all = document.querySelectorAll?.('button, a, h1, h2, h3, [role="tab"], [data-axf-target]') ?? [];
  return Array.from(all).find((el) => el.textContent?.trim() === h) ?? null;
};

/** Amber names one of his screens: with Follow Amber on it opens, focused and highlighted. Off: nothing happens. */
export function show(rt: AxfRuntime, target: string, highlight = '', said = ''): boolean {
  if (!isOn(rt)) return false;
  const s = screenOf(target);
  if (!s || !screenWorks(rt, s.action)) return false;
  rt.dispatch(s.action);
  if (highlight && typeof document !== 'undefined') flashWhenReady(() => findHighlight(highlight));
  if (said) say(rt, said);
  return true;
}

/* ---------- approvals: what waits for his OK on his hub ---------- */

let stopFeed: (() => void) | null = null;
const posted = new Map<string, string>();

async function hubOf(): Promise<string> {
  try {
    const r = await fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' });
    const hub = ((await r.json()) as { hub?: unknown }).hub;
    return typeof hub === 'string' && hub ? hub : globalThis.location?.origin ?? '';
  } catch { return globalThis.location?.origin ?? ''; }
}

/** The feed answered: new ones go to his banner (and Amber says so), decided ones come off. */
export function onApprovals(rt: AxfRuntime, items: readonly Pick<ApprovalItem, 'id' | 'title' | 'url'>[]): void {
  if (!isOn(rt)) return;
  const now = new Set(items.map((i) => i.id));
  for (const [id] of posted) if (!now.has(id)) { posted.delete(id); if (rt.actions.get('hubbanner.clear')) rt.dispatch(`hubbanner.clear:${approvalItem({ id }).id}`); }
  const fresh = items.filter((i) => !posted.has(i.id));
  for (const i of items) posted.set(i.id, i.url ?? '');
  set({ waiting: [...now] });
  for (const i of fresh) if (rt.actions.get('hubbanner.post')) rt.dispatch('hubbanner.post', { payload: JSON.stringify(approvalItem(i)) });
  if (fresh.length) say(rt, fresh.length === 1 ? `Something is waiting for your OK: ${fresh[0]!.title}` : `${fresh.length} things are waiting for your OK.`);
}

/** Open a waiting approval on the hub's own page: he decides there, with his own tap. */
export function openApproval(rt: AxfRuntime, id: string): boolean {
  const url = posted.get(id);
  if (!url) { rt.toast('That one is not waiting any more.', 'info', TITLE); return false; }
  globalThis.open?.(url, '_blank', 'noopener');
  return true;
}

async function watchApprovals(rt: AxfRuntime, on: boolean): Promise<void> {
  stopFeed?.(); stopFeed = null;
  if (!on) {
    for (const [id] of posted) if (rt.actions.get('hubbanner.clear')) rt.dispatch(`hubbanner.clear:${approvalItem({ id }).id}`);
    posted.clear(); set({ waiting: [] });
    return;
  }
  const w = approvalsWatcher(await hubOf());
  const off = w.subscribe(() => { if (w.state.status === 'ok') onApprovals(rt, w.state.items); });
  w.start();
  stopFeed = () => { off(); w.stop(); };
  if (w.state.status === 'ok') onApprovals(rt, w.state.items);
}

/** Switch Follow Amber on or off in his app. */
export function setFollow(rt: AxfRuntime, on: boolean): void {
  if (on) rt.settings.set(KEYS.on, true); else rt.settings.clear(KEYS.on);
  if (!on) stopListening(rt);
  set({ voice: on ? (state.voice === 'off' ? 'idle' : state.voice) : 'off' });
  void watchApprovals(rt, on);
  rt.toast(on ? 'Follow Amber is on: what Amber names opens here, and what waits for your OK shows at the top.' : 'Follow Amber is off.', 'info', TITLE);
}

/* ---------- what is drawn ---------- */

function useAmber(rt: AxfRuntime): State {
  useSyncExternalStore(subscribe, () => state, () => state);
  useSyncExternalStore((l) => rt.settings.subscribe(l), () => `${rt.settings.get(KEYS.on)}|${rt.settings.get(KEYS.speak)}`, () => '');
  return state;
}

const TONE: Record<Voice, string> = { off: 'muted', idle: 'accent', listening: 'success', talking: 'warning' };

/** His widget in the widgets bar: the switch and the mic, and whether Amber is listening or talking. */
export function AmberWidget() {
  const rt = useRuntime();
  const s = useAmber(rt);
  if (!s.james) return null;
  const on = isOn(rt);
  const voice: Voice = on ? (s.voice === 'off' ? 'idle' : s.voice) : 'off';
  return (
    <span className="fx-row" data-axf-target="widget:hubamber.widget">
      <Switch label="Follow Amber" hideLabel checked={on} onChange={(v) => rt.dispatch(v ? 'hubamber.on' : 'hubamber.off')} title="Follow Amber" />
      <Button tone={voice === 'listening' ? 'primary' : 'quiet'} size="sm" icon="mic" id="hubamber-mic" disabled={!on}
        aria-pressed={voice === 'listening'} aria-label={voice === 'listening' ? 'Stop listening' : 'Talk to Amber'}
        title={on ? (canListen() ? 'Talk to Amber' : "This browser can't listen") : 'Turn Follow Amber on to talk to Amber'}
        onClick={() => rt.dispatch(voice === 'listening' ? 'hubamber.stop' : 'hubamber.listen')} />
      <span className="fx-widget-status" aria-live="polite">
        <span className="fx-widget-status__dot" data-tone={TONE[voice]} />
        <span data-tone={TONE[voice]}>{voiceLabel(voice)}</span>
      </span>
    </span>
  );
}

/** His Follow Amber settings: the switch, talking back out loud, and what Amber can open for him. */
export function HubAmberSettings() {
  const rt = useRuntime();
  const s = useAmber(rt);
  const on = isOn(rt);
  return (
    <div className="fx-stack" data-axf-target="panel:hubamber.settings">
      <p className="fx-muted">With Follow Amber on, whatever Amber names opens in your hub, you can talk to her with the mic, and what waits for your OK shows at the top.</p>
      <Switch label="Follow Amber" hint="On: what Amber names opens here; the mic listens." checked={on} onChange={(v) => rt.dispatch(v ? 'hubamber.on' : 'hubamber.off')} />
      <Switch label="Amber talks back" hint="Off: she answers in a note only." checked={rt.settings.get(KEYS.speak) !== false} onChange={(v) => rt.dispatch(`hubamber.speak:${v ? 'on' : 'off'}`)} />
      <div className="fx-row fx-row--wrap">
        <Button size="sm" icon="mic" id="hubamber-talk" disabled={!on} onClick={() => rt.dispatch('hubamber.listen')}>Talk to Amber</Button>
      </div>
      <span className="fx-small fx-muted">She can open: {SCREENS.map((x) => x.label).join(', ')}.{s.heard ? ` Last heard: "${s.heard}".` : ''}</span>
    </div>
  );
}

/* ---------- in James's app only ---------- */

function registerActions(rt: AxfRuntime): void {
  const m = { module: MODULE };
  rt.actions.register('hubamber.on', () => setFollow(rt, true), { label: "Follow Amber (James's hub): turn it on", effect: 'write', ...m });
  rt.actions.register('hubamber.off', () => setFollow(rt, false), { label: "Follow Amber (James's hub): turn it off", effect: 'write', ...m });
  rt.actions.register('hubamber.toggle', () => setFollow(rt, !isOn(rt)), { label: "Follow Amber (James's hub): turn it on or off", effect: 'write', ...m });
  rt.actions.register('hubamber.hub-widget', () => setFollow(rt, !isOn(rt)), { label: 'Follow Amber: the switch and the mic', effect: 'write', ...m });
  rt.actions.register('hubamber.listen', () => { listen(rt); }, { label: "Follow Amber (James's hub): listen to what he says", effect: 'read', ...m });
  rt.actions.register('hubamber.stop', () => stopListening(rt), { label: "Follow Amber (James's hub): stop listening", effect: 'read', ...m });
  rt.actions.register('hubamber.hear', (parts) => { run(rt, parts.join(':')); }, { label: "Follow Amber (James's hub): run a spoken line (what he said)", params: true, effect: 'write', ...m });
  rt.actions.register('hubamber.show', (parts, ctx) => {
    const p = (ctx?.payload && typeof ctx.payload === 'object' ? ctx.payload : {}) as { highlight?: string; say?: string };
    const [target, ...hl] = parts[0] === 'screen' ? parts.slice(1) : parts; // "screen:files" names the same screen as "files"
    show(rt, target ?? '', p.highlight ?? hl.join(':'), p.say ?? '');
  }, { label: "Follow Amber (James's hub): open one of his screens Amber names, highlighted (screen[:highlight])", params: true, effect: 'navigate', ...m });
  rt.actions.register('hubamber.approval', ([id]) => { openApproval(rt, id ?? ''); }, { label: "Follow Amber (James's hub): open a waiting approval on his hub's own page", params: true, effect: 'navigate', ...m });
  rt.actions.register('hubamber.speak', ([v]) => { if (v === 'off') rt.settings.set(KEYS.speak, false); else rt.settings.clear(KEYS.speak); }, { label: "Follow Amber (James's hub): talk back out loud (on or off)", params: true, effect: 'write', ...m });
}

function jamesHasPanel(rt: AxfRuntime): boolean {
  return rt.settings.listTabs().some((t) => rt.settings.panelsIn(t.id).some((p) => p.id === SETTINGS_PANEL));
}

let applied: AxfRuntime | null = null;

/** Once the page is James's app: the commands, the settings section, the widget, and the approvals feed when on. */
export function applyHubAmber(rt: AxfRuntime): void {
  registerActions(rt);
  if (!jamesHasPanel(rt)) {
    rt.settings.addPanel({ id: 'hub-amber.settings', tab: FOLDER, title: 'Follow Amber', icon: 'mic', order: 10, module: MODULE, render: () => <HubAmberSettings /> });
  }
  if (applied === rt) return;
  applied = rt;
  set({ james: true, voice: isOn(rt) ? 'idle' : 'off' });
  if (isOn(rt)) void watchApprovals(rt, true);
  rt.terminal.log('libraries', "Follow Amber (James's hub): his screens and his approvals only");
}

let watched: AxfRuntime | null = null;

/** On every install: in James's app now, or as soon as the page is marked as his. Anywhere else nothing happens. */
export function startHubAmber(rt: AxfRuntime): void {
  if (typeof document === 'undefined') return;
  if (isJames()) { applyHubAmber(rt); return; }
  if (watched === rt || typeof MutationObserver === 'undefined') return;
  watched = rt;
  const seen = new MutationObserver(() => {
    if (!isJames()) return;
    seen.disconnect();
    applyHubAmber(rt);
  });
  seen.observe(document.documentElement, { attributes: true, attributeFilter: [APP_ATTR] });
}
