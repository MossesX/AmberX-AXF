/**
 * Take over and Give back (website/control.ts), and the highlight before Claude presses (website/highlight.ts), with
 * the Website's controller (website/viewer.ts).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/website/control.test.ts
 *
 * Made-up answers only: a made-up lock table (in memory, the same two calls as the plugin's table on axHub), a
 * made-up browser service, made-up timers and a made-up page. Nothing reaches RunPod or a real browser.
 *
 * Fails when:
 *   - Take over does not stop Claude at once, also in the middle of an action (before the lock is even written)
 *   - while Brett has the window any Claude action (tap, type, key, scroll, go, back, reload) reaches the site
 *   - after Give back Claude may not act again
 *   - the lock is not one per person, or is not kept on the server (another device of the same person does not see it)
 *   - at a password, sign-in code, card number or key field the window does not go to Brett, or Claude types into it
 *   - a lock that cannot be read lets Claude act
 *   - the highlight is not shown before a press, the press is sent while it is still up, or a Take over while it is up
 *     lets the press through
 *   - the ring is not drawn over the live picture where the press goes
 */
import { pageProblems } from '../../../../../framework/core/engines/page';
import { editPageProblems } from '../../../../../framework/core/edit-pages';
import {
  claudeMayAct, createWindowControl, memoryLockTable, readLock, secretFieldKind, useWindowControl, whoHasTheWindow,
  WINDOW_LOCK_SCHEMA, type LockTable,
} from './control';
import { createHighlighter, fromPage, highlightSpot, ringPlace, HIGHLIGHT_LEAD_MS } from './highlight';
import { createWebsite, mountViewer, toPage, websiteCommands, WEBSITE_COMMAND_IDS, type BrowserClient, type Input, type SessionView, type Timers } from './viewer';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`);
};
const flush = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

function madeUpTimers() {
  let n = 0;
  const due = new Map<number, { fn: () => void; ms: number }>();
  const t: Timers & { fire(): void; count(): number; last(): number } = {
    set: (fn, ms) => { const id = ++n; due.set(id, { fn, ms }); return id; },
    clear: (id) => { due.delete(id as number); },
    fire() { const all = [...due.entries()]; due.clear(); for (const [, d] of all) d.fn(); },
    count: () => due.size,
    last: () => [...due.values()].pop()?.ms ?? -1,
  };
  return t;
}

function madeUpService() {
  const s = { session: { state: 'running', address: 'https://console.runpod.io/' } as SessionView, inputs: [] as Array<{ i: Input; actor: string }> };
  const client: BrowserClient = {
    session: async () => ({ ok: true, data: s.session }),
    start: async () => ({ ok: true, data: s.session }),
    input: async (i, actor) => { s.inputs.push({ i, actor }); if (i.kind === 'goto') s.session = { ...s.session, address: i.address }; return { ok: true, data: s.session }; },
    handBack: async () => ({ ok: true, data: s.session }),
    forget: async () => ({ ok: true, data: {} }),
    stream: async () => ({ ok: false, code: 'unreachable', message: 'no picture in this test' }),
  };
  return { s, client };
}
const agentInputs = (s: { inputs: Array<{ actor: string }> }) => s.inputs.filter((x) => x.actor === 'agent').length;

/* ---------------------------------------------------------------- the lock */

async function lock() {
  const table = memoryLockTable();
  const phone = createWindowControl({ table, person: 'brett' });
  const laptop = createWindowControl({ table, person: 'brett' });
  const other = createWindowControl({ table, person: 'someone-else' });

  check('at first Claude may act', (await phone.claudeMayAct()).ok && (await phone.who()).holder === 'claude');
  const t = phone.takeOver();
  check('Take over answers at once, and Claude may not act from that moment (before the lock is written)', t.ok && phone.now().holder === 'brett');
  await t.saved;
  const row: any = table.rows.get('lock-brett');
  check('the lock is kept on the server: one row for the person, saying Brett has it', row?.$axf === WINDOW_LOCK_SCHEMA && row.holder === 'brett' && row.person === 'brett' && table.rows.size === 1, row);
  const l = await laptop.claudeMayAct();
  check('another device of the same person sees it: Claude is refused there too', !l.ok && l.code === 'taken_over', l);
  check('one lock per person: someone else\'s Claude is not stopped by it', (await other.claudeMayAct()).ok);
  check('who has the window says so in plain words', /You have the window/.test((await laptop.who()).says));

  useWindowControl(laptop);
  check('the exports read the app\'s control: who has the window', (await whoHasTheWindow()).holder === 'brett');
  check('and Claude may act: no', !(await claudeMayAct()).ok);
  useWindowControl(null);
  check('with no control set up, Claude does not act', !(await claudeMayAct()).ok && (await whoHasTheWindow()).holder === 'brett');

  const g = await laptop.giveBack();
  check('Give back (on the laptop) is saved', g.ok && (table.rows.get('lock-brett') as any).holder === 'claude', g);
  check('after Give back Claude may act again, on the phone too', (await phone.claudeMayAct()).ok && (await laptop.claudeMayAct()).ok);

  // in the middle of an action
  let release: () => void = () => {};
  const waited = new Promise<void>((r) => { release = r; });
  let stillAfter: boolean | null = null;
  let aborted: boolean | null = null;
  let sent = 0;
  const doing = phone.act(async (turn) => {
    await waited;
    stillAfter = turn.still();
    aborted = !!turn.signal?.aborted;
    if (turn.still()) sent++;
    return 'done';
  });
  await flush();
  phone.takeOver();
  release();
  const r = await doing;
  check('Take over in the middle of an action: the action sees it at once, its signal is aborted, nothing is sent', stillAfter === false && aborted === true && sent === 0 && !r.ok, { stillAfter, aborted, sent, r });
  const lap = await laptop.act(async () => { sent++; return 1; });
  check('while Brett has it, an action is refused before it starts', !lap.ok && sent === 0);
  await phone.giveBack();

  // a Take over on another device stops an action already on its way here
  let release2: () => void = () => {};
  const waited2 = new Promise<void>((r2) => { release2 = r2; });
  const doing2 = phone.act(async (turn) => { await waited2; await phone.refresh(); return turn.still(); });
  await flush();
  await laptop.takeOver().saved;
  release2();
  const r2 = await doing2;
  check('a Take over on another device stops an action on its way here as soon as it reads the lock', !r2.ok, r2);
  await laptop.giveBack();

  // a lock that cannot be read
  const broken: LockTable = { get: async () => { throw new Error('axHub is away'); }, put: async () => { throw new Error('axHub is away'); } };
  const blind = createWindowControl({ table: broken, person: 'brett' });
  const b = await blind.claudeMayAct();
  check('a lock that cannot be read counts as Brett\'s: Claude waits', !b.ok && b.why === 'unknown', b);
  const bg = await blind.giveBack();
  check('a Give back that cannot be saved says so and Claude still waits', !bg.ok && !(await blind.claudeMayAct()).ok, bg);
  check('a row that is not a lock is not taken for one', readLock({ holder: 'claude' }, 'brett') === null && readLock({ $axf: WINDOW_LOCK_SCHEMA, holder: 'claude', person: 'x' }, 'brett') === null);
}

async function secretFields() {
  check('a password field is Brett\'s', secretFieldKind({ fieldType: 'password', name: 'pw' }) === 'password');
  check('a sign-in code field is Brett\'s', secretFieldKind({ autocomplete: 'one-time-code' }) === 'one-time code' && secretFieldKind({ name: 'verification code' }) === 'one-time code');
  check('a card number field is Brett\'s', secretFieldKind({ autocomplete: 'cc-number' }) === 'card number' && secretFieldKind({ label: 'Card number' }) === 'card number');
  check('a key field is Brett\'s', secretFieldKind({ name: 'api_key' }) === 'key or secret' && secretFieldKind({ brettOnly: 'key or secret', name: 'x' }) === 'key or secret');
  check('the page reader\'s mark is taken as it is', secretFieldKind({ brettOnly: 'security code' }) === 'security code');
  check('an email or a search field is not', secretFieldKind({ fieldType: 'email', name: 'email' }) === null && secretFieldKind({ name: 'search pods' }) === null);

  const table = memoryLockTable();
  const control = createWindowControl({ table, person: 'brett' });
  const { s, client } = madeUpService();
  const web = createWebsite({ client, control });
  await web.refresh();
  const r = await web.claude({ kind: 'type', text: 'hunter2' }, { field: { name: 'Password', fieldType: 'password' } });
  check('at a password field the window goes to Brett, and Claude types nothing', !r.ok && r.code === 'taken_over' && agentInputs(s) === 0 && control.now().holder === 'brett' && control.now().why === 'secret_field', { r, who: control.now() });
  await flush();
  check('kept on the server with the field it went to him at', (table.rows.get('lock-brett') as any)?.why === 'secret_field' && (table.rows.get('lock-brett') as any)?.field?.kind === 'password');
  const blocks = web.blocks({ narrow: true });
  const note = blocks.find((b) => b.id === 'website-secret');
  check('the page says it is his to type, with Give back', note?.tone === 'warning' && /password/.test(note.text) && note.actions.some((a: any) => a.label === 'Give back'), note);
  const doc = { $axf: 'page@1', kind: 'page', screen: 'runpod', title: 'RunPod', address: 'view:amberx-desktop/panel:runpod', asset: 'page:runpod', narrow: true, blocks };
  check('the page is valid page@1 and every piece can be picked in edit mode', !pageProblems(doc as any).length && !editPageProblems(doc as any).length, [...pageProblems(doc as any), ...editPageProblems(doc as any)]);
  const mine = await web.type('hunter2');
  check('Brett types it himself', mine.ok && s.inputs.some((x) => x.actor === 'owner' && x.i.kind === 'type'));
  const stillNo = await web.claude({ kind: 'key', key: 'Enter' });
  check('Claude goes on only when he says so', !stillNo.ok && agentInputs(s) === 0);
  await websiteCommands(web)[WEBSITE_COMMAND_IDS.letClaude]!({});
  await flush();
  const yes = await web.claude({ kind: 'key', key: 'Enter' });
  check('after Give back (by voice: "let Claude drive"), Claude goes on', yes.ok && agentInputs(s) === 1, yes);
}

/* ---------------------------------------------------------------- the Website with the lock and the highlight */

async function takeOverStopsClaude() {
  const table = memoryLockTable();
  const control = createWindowControl({ table, person: 'brett' });
  const timers = madeUpTimers();
  const highlighter = createHighlighter({ timers });
  const { s, client } = madeUpService();
  const web = createWebsite({ client, control, highlighter });
  await web.refresh();

  // the highlight shows before a press
  const press = web.claude({ kind: 'tap', x: 640, y: 400 }, { says: 'Deploy' });
  await flush();
  const h = highlighter.current();
  check('the highlight shows before the press: the ring is up, the press not sent yet', h?.phase === 'before' && h.spot.x === 640 && h.spot.y === 400 && h.says === 'Deploy' && agentInputs(s) === 0, { h, inputs: s.inputs });
  check('it stays up long enough to see it and to Take over', timers.last() === HIGHLIGHT_LEAD_MS && HIGHLIGHT_LEAD_MS >= 500);
  timers.fire();
  const done = await press;
  check('then the press goes, where the ring was', done.ok && s.inputs.some((x) => x.actor === 'agent' && x.i.kind === 'tap' && (x.i as any).x === 640), s.inputs);
  check('and the ring says it pressed, then goes', highlighter.current()?.phase === 'pressing');
  timers.fire();
  check('the ring is gone after a moment', highlighter.current() === null);

  // Take over while the ring is up: the press never goes
  s.inputs.length = 0;
  const press2 = web.claude({ kind: 'tap', x: 10, y: 20 }, { says: 'Delete' });
  await flush();
  check('(the ring is up for the second press)', highlighter.current()?.phase === 'before');
  const t = web.takeOver();
  check('Take over stops Claude at once: the ring goes that moment', t.ok && highlighter.current() === null);
  timers.fire();
  const r2 = await press2;
  check('and the press Claude was about to make never reaches the site', !r2.ok && r2.code === 'taken_over' && agentInputs(s) === 0, { r2, inputs: s.inputs });
  await flush();
  check('the lock is Brett\'s on the server', (table.rows.get('lock-brett') as any)?.holder === 'brett');

  // while Brett has it every Claude action is refused
  const every: Input[] = [
    { kind: 'tap', x: 1, y: 1 }, { kind: 'type', text: 'x' }, { kind: 'key', key: 'Enter' }, { kind: 'scroll', x: 1, y: 1, dy: 100 },
    { kind: 'goto', address: 'https://console.runpod.io/pods' }, { kind: 'back' }, { kind: 'reload' },
  ];
  const answers = [];
  for (const i of every) answers.push(await web.claude(i));
  check('while Brett has it, every Claude action is refused and none reaches the site', answers.every((a) => !a.ok && a.code === 'taken_over') && agentInputs(s) === 0 && highlighter.current() === null, { answers, inputs: s.inputs });
  const own = await web.tap(5, 5);
  check('Brett\'s own presses still go through', own.ok && s.inputs.some((x) => x.actor === 'owner'));
  const bar = web.blocks({}).find((b) => b.id === 'website-toolbar');
  check('the toolbar offers Give back', bar.groups[1].items[0].label === 'Give back');

  // Give back
  const g = web.letClaude();
  await flush();
  check('Give back answers plainly and is saved', g.ok && /Given back/.test(g.said) && (table.rows.get('lock-brett') as any)?.holder === 'claude');
  const again = web.claude({ kind: 'tap', x: 30, y: 40 });
  await flush();
  timers.fire();
  const a = await again;
  check('after Give back Claude may act again (the ring first, then the press)', a.ok && agentInputs(s) === 1, a);

  // a Take over on another device stops this one's Claude
  const laptop = createWindowControl({ table, person: 'brett' });
  await laptop.takeOver().saved;
  const fromElsewhere = await web.claude({ kind: 'key', key: 'Enter' });
  check('Take over on another device: Claude here is refused (the lock is read from the server first)', !fromElsewhere.ok && agentInputs(s) === 1 && web.state().takenOver, fromElsewhere);
  await laptop.giveBack();
  await control.refresh();
  check('and Give back there lets it go on here', !web.state().takenOver && (await web.claude({ kind: 'key', key: 'Enter' })).ok);
}

async function highlightExports() {
  const timers = madeUpTimers();
  const named = createHighlighter({ timers, locate: (n) => (n === 'Deploy' ? { x: 100, y: 50, width: 80, height: 30 } : null) });
  const p = named.show({ name: 'Deploy' });
  check('a named thing is highlighted where it is', named.current()?.spot.x === 100 && named.current()?.name === 'Deploy');
  timers.fire();
  check('and answers once it was up long enough', (await p).ok && ((await p) as any).shown === true);
  const missing = await named.show({ name: 'Nothing here' });
  check('a name not on the page says so and highlights nothing', !missing.ok && missing.code === 'not_found' && /not on the page/.test(missing.said), missing);
  const none = await highlightSpot({ x: 1, y: 1 }, { highlighter: null });
  check('with no website on screen, "highlight this spot" says so', !none.ok && none.code === 'not_available');
  const viaExport = highlightSpot({ x: 5, y: 6 }, { highlighter: named, says: 'Save' });
  check('"highlight this spot" shows the ring', named.current()?.spot.x === 5 && named.current()?.says === 'Save');
  named.clear();
  check('cut short (cleared), it answers that it was not shown long enough', ((await viaExport) as any).shown === false);

  // the ring lands where a tap there would go, zoomed or not
  const box = { left: 0, top: 100, width: 360, height: 225 };
  const frame = { width: 1280, height: 800 };
  for (const view of [{ zoom: 1, panX: 0, panY: 0 }, { zoom: 2, panX: 0.1, panY: -0.2 }]) {
    const c = fromPage({ x: 700, y: 420 }, box, frame, view)!;
    const back = toPage(c, box, frame, view);
    check(`the ring is where a tap would press (zoom ${view.zoom})`, !!back && Math.abs(back.x - 700) <= 1 && Math.abs(back.y - 420) <= 1, { c, back });
  }
  const place = ringPlace({ x: 640, y: 400 }, box, box, frame);
  check('in the middle of the site is the middle of the picture', !!place && Math.abs(place.left - 0.5) < 0.001 && Math.abs(place.top - 0.5) < 0.001, place);

  // drawn over the live picture
  class El {
    children: El[] = []; parent: El | null = null; style: Record<string, string> = {}; attrs: Record<string, string> = {}; textContent = '';
    value = ''; src = ''; className = ''; tabIndex = -1; alt = ''; draggable = true; naturalWidth = 0; naturalHeight = 0; onload: null | (() => void) = null;
    rect = { left: 0, top: 0, width: 0, height: 0 };
    constructor(public tag: string, public ownerDocument: any) {}
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    append(...c: El[]) { for (const x of c) { x.parent = this; this.children.push(x); } }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this.parent = null; }
    addEventListener() { /* made up */ }
    removeEventListener() { /* made up */ }
    focus() { /* made up */ }
    getBoundingClientRect() { return this.rect; }
  }
  const d: any = {}; d.createElement = (t: string) => new El(t, d);
  const host = new El('div', d);
  const hl = createHighlighter({ timers });
  const { client } = madeUpService();
  const web = createWebsite({ client });
  const v = mountViewer(host, { website: web, client, document: d, timers: madeUpTimers(), highlighter: hl, url: { createObjectURL: () => 'blob:1', revokeObjectURL: () => undefined } });
  const frameEl = host.children[0]!;
  const img = frameEl.children[0]!;
  check('the viewer keeps its picture and keyboard field first (what was there before stays where it was)', img.tag === 'img' && frameEl.children[1]!.tag === 'textarea');
  const ring = frameEl.children.find((c) => c.className === 'axp-runpod-highlight')!;
  check('the ring is drawn over the live picture, hidden while nothing is highlighted', !!ring && ring.style.display === 'none' && ring.style.position === 'absolute' && ring.style.pointerEvents === 'none');
  img.rect = box; frameEl.rect = box; img.naturalWidth = 1280; img.naturalHeight = 800; img.onload?.();
  void hl.show({ x: 640, y: 400 }, { says: 'Deploy' });
  check('highlighted, the ring shows where the press goes, with what is pressed', ring.style.display === 'block' && ring.style.left === '50.000%' && ring.style.top === '50.000%' && /about to press Deploy/.test(ring.children[0]!.textContent), { s: ring.style, t: ring.children[0]!.textContent });
  const heard = frameEl.children.find((c) => c.className === 'axp-runpod-highlight__heard')!;
  check('a screen reader hears it', heard.attrs['aria-live'] === 'assertive' && /about to press Deploy/.test(heard.textContent));
  check('its size and colour are the theme\'s tokens, no hard-coded values', /var\(--fx-row-h\)/.test(ring.style.width) && /var\(--fx-accent\)/.test(ring.style.border) && !/#[0-9a-f]{3,8}\b|\d+px/i.test(Object.values(ring.style).join(' ')), ring.style);
  hl.clear();
  check('cleared, the ring hides', ring.style.display === 'none');
  v.remove();
  check('removed, nothing of the ring is left', host.children.length === 0);
}

async function main() {
  await lock();
  await secretFields();
  await takeOverStopsClaude();
  await highlightExports();
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ RunPod Website Take over, Give back and the highlight: ${passed} checks`);
  if (failed) proc.exit(1);
}

void main().catch((e) => { console.error(e); proc.exit(1); });
