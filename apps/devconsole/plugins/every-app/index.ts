/**
 * Every App (amberx-plugin@1): the plain English list of what every app and every plugin gets, for the builds to read.
 * A plugin on its own, with its own icon (`checklist`) and window, for the owner only: a user's shell never has it,
 * and a user who names one of its commands is refused by the shell (`audience: owner`), so only Brett changes it.
 *
 * The list is rows on axHub (store.ts): one row per line, one per version, the checks. This file adds what a screen
 * needs on top: which line is open, the search, how the list is grouped, which groups are folded and the one dialog;
 * those are what is on screen now and are not saved.
 *
 * What it never does: start a build. Adding or changing a line changes the list and nothing else. Check writes one
 * request that a headless run on Brett's subscription answers (`check.take`, `check.report`), and Plan the missing
 * ones writes a Build Studio plan through Build Studio's own command, which is always saved as planned; this plugin
 * never asks for one to be queued.
 *
 * It imports nothing from outside its folder but the contract's types, and stores nothing by itself.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import {
  EveryAppStoreError, FOR_WORDS, PLUGIN, TABLES, clean, createCheckStore, createLineStore, forOf, linesFor, named, resultOf,
  type Check, type CheckTarget, type Line, type LineInput,
} from './store';
import { GROUP_BY, HELP, pageOf, titleBarValues, type Rec, type Ui, type View } from './screen';

type Args = Record<string, unknown>;
const BY = 'Brett';
const BUILD_STUDIO_ADD = 'build-studio.plan.add';

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What is on screen now. The running shell's own: nothing of it is saved. */
const ui: Ui = { open: '', search: '', groupBy: 'group', folded: [], dialog: null, said: '' };
const resetUi = () => { ui.open = ''; ui.search = ''; ui.groupBy = 'group'; ui.folded = []; ui.dialog = null; ui.said = ''; };

const lineStore = (ctx: PluginContext) => createLineStore({ lines: ctx.table(TABLES.lines), history: ctx.table(TABLES.history), meta: ctx.table(TABLES.meta), fail });
const checkStore = (ctx: PluginContext) => createCheckStore({ checks: ctx.table(TABLES.checks), fail });

/** The list, with the starting lines put in the first time it is opened. */
async function ready(ctx: PluginContext) {
  const s = lineStore(ctx);
  await s.seed();
  return s;
}
const settingsOf = async (ctx: PluginContext): Promise<Rec> => { try { return await ctx.settings.all(); } catch { return {}; } };

/** "search box in the group Look" → the line and the group; "search box to apps" → the line and who it is for. */
function split(words: string, joiner: RegExp): [string, string] {
  const m = joiner.exec(words);
  return m ? [words.slice(0, m.index).trim(), words.slice(m.index + m[0].length).trim()] : [words.trim(), ''];
}
/** The line a command names: `line`, else the words said. */
const lineArg = (args: Args): unknown => args.line ?? args.id ?? args.words;

/* ------------------------------------------------------------------ the page */

async function viewOf(ctx: PluginContext): Promise<View> {
  const settings = await settingsOf(ctx);
  const base: View = { ui, lines: null, error: '', latest: null, done: null, deleted: null, history: null, settings, now: Date.now() };
  try {
    const s = await ready(ctx);
    const c = checkStore(ctx);
    const lines = await s.list();
    if (ui.open && !lines.some((l) => l.id === ui.open)) ui.open = '';
    const d = ui.dialog;
    let history: View['history'] = null;
    if (d?.kind === 'history') { try { history = await s.history(d.line); } catch { ui.dialog = null; } }
    if (d?.kind === 'edit' && !lines.some((l) => l.id === d.line)) ui.dialog = null;
    return { ...base, lines, latest: await c.latest(), done: await c.lastDone(), deleted: await s.lastDeleted(), history };
  } catch (e) {
    return { ...base, error: clean((e as Error)?.message, 400) };
  }
}

const screen: PluginRun = async (args, ctx) => pageOf(args as Rec, ctx, await viewOf(ctx));

const say = (said: string): Rec => { ui.said = ''; return { screen: PLUGIN, said }; };
const sayOnPage = (said: string): Rec => { ui.said = said; return { screen: PLUGIN, said }; };

function summaryOf(lines: Line[], latest: Check | null, done: Check | null): string {
  const on = lines.filter((l) => l.on).length;
  const head = lines.length ? `${plural(lines.length, 'line')}, ${on} on.` : 'The list is empty.';
  if (latest?.state === 'waiting') return `${head} A check is waiting for its run.`;
  if (latest?.state === 'running') return `${head} A check is running.`;
  if (latest?.state === 'failed') return `${head} The last check did not finish: ${latest.why ?? 'no reason given'}.`;
  if (!done) return `${head} Not checked yet.`;
  const missing = lines.filter((l) => l.on).map((l) => ({ l, r: resultOf(l, done) })).filter((x) => x.r.missing.length);
  return missing.length
    ? `${head} The last check found ${missing.map((x) => `${x.l.name} missing in ${x.r.missing.map((t) => t.label).join(', ')}`).join('; ')}.`
    : `${head} The last check found every app with every line.`;
}

const open: PluginRun = async (_a, ctx) => {
  const v = await viewOf(ctx);
  if (!v.lines) throw fail('failed', v.error || 'The Every App list could not be read.');
  return { ...say(summaryOf(v.lines, v.latest, v.done)), titleBar: titleBarValues(v) };
};
const summary: PluginRun = async (_a, ctx) => {
  const v = await viewOf(ctx);
  if (!v.lines) throw fail('failed', v.error || 'The Every App list could not be read.');
  return { lines: v.lines.length, on: v.lines.filter((l) => l.on).length, check: v.latest?.state ?? 'none', titleBar: titleBarValues(v), said: summaryOf(v.lines, v.latest, v.done) };
};

const shape = (l: Line) => ({ id: l.id, name: l.name, text: l.text, for: l.for, forWords: l.for === 'picked' ? `Only ${l.picked.join(', ')}` : FOR_WORDS[l.for], picked: l.picked, group: l.group, on: l.on, order: l.order, version: l.version });

const list: PluginRun = async (args, ctx) => {
  const all = await (await ready(ctx)).list();
  const q = clean(args.text ?? args.words, 80).toLowerCase();
  const lines = q ? all.filter((l) => `${l.name}\n${l.text}\n${l.group}`.toLowerCase().includes(q)) : all;
  return { lines: lines.map(shape), said: lines.length ? lines.map((l, i) => `${i + 1}. ${l.name}${l.on ? '' : ' (off)'}`).join('. ') + '.' : 'No line matches.' };
};

const show: PluginRun = async (args, ctx) => {
  const s = await ready(ctx);
  const l = await s.find(lineArg(args));
  ui.open = args.toggle === true && ui.open === l.id ? '' : l.id;
  const r = resultOf(l, await checkStore(ctx).lastDone());
  return {
    ...say(`${l.name}. ${l.text} For: ${shape(l).forWords.toLowerCase()}. ${l.on ? 'On' : 'Off'}.${r.checked ? ` Has it: ${r.has.map((t) => t.label).join(', ') || 'none'}. Missing it: ${r.missing.map((t) => t.label).join(', ') || 'none'}.` : ' Not checked yet.'}`),
    line: shape(l),
  };
};

/** For builds and for asking: the lines that fit one app or plugin, as they are in the store now. */
const lines: PluginRun = async (args, ctx) => {
  const said = clean(args.words, 80).toLowerCase().replace(/^the /, '');
  const m = /^(app|plugin)\s+/.exec(said);
  const words = m ? said.slice(m[0].length) : said;
  const kind = args.plugin !== undefined || m?.[1] === 'plugin' ? 'plugin' : 'app';
  const id = clean(args.plugin ?? args.app ?? words, 80).toLowerCase().replace(/\s+/g, '-');
  if (!id) throw fail('invalid', 'Say which app or plugin: { "app": "<id>" } or { "plugin": "<id>" }.');
  await (await ready(ctx)).list(); // the starting lines are in before the first read
  try {
    const fit = await linesFor(ctx.table(TABLES.lines), { kind, id });
    return { target: { kind, id }, lines: fit, said: fit.length ? `The ${kind} ${id} gets ${plural(fit.length, 'line')}: ${fit.map((l) => l.name).join('; ')}.` : `No line that is on is for the ${kind} ${id}.` };
  } catch (e) {
    if (e instanceof EveryAppStoreError) throw fail('not_available', e.message);
    throw fail('invalid', (e as Error).message);
  }
};

const help: PluginRun = async () => ({ help: HELP, said: HELP.join(' ') });

/* ------------------------------------------------------------------ changing the list */

/** What a form or a command gives for a line. */
function inputOf(args: Args): LineInput {
  const i: LineInput = {};
  for (const k of ['name', 'text', 'group', 'picked'] as const) if (args[k] !== undefined) i[k] = args[k];
  if (args.for !== undefined) i.for = args.for;
  if (args.on !== undefined) i.on = args.on;
  return i;
}

async function addLine(args: Args, ctx: PluginContext, forced?: 'plugins' | 'apps'): Promise<Rec> {
  const s = await ready(ctx);
  const set = await settingsOf(ctx);
  const i = inputOf(args);
  if (i.name === undefined) i.name = args.words;
  i.name = named(String(i.name ?? '').replace(/^(that |to have |a line )/i, ''));
  if (forced) i.for = forced;
  else if (i.for === undefined || i.for === '') i.for = forOf(set.newFor) ?? 'both';
  if (i.group === undefined || i.group === '') i.group = clean(set.newGroup, 60) || 'General';
  if (i.on === undefined) i.on = set.newOn !== false;
  if (i.for !== 'picked') delete i.picked;
  const l = await s.add(i, BY);
  ui.dialog = null;
  ui.open = l.id;
  ctx.emit('line.added', { id: l.id, name: l.name, for: l.for });
  return { ...sayOnPage(`Added: ${l.name}, for ${shape(l).forWords.toLowerCase()}${l.on ? '' : ', switched off'}. No build was started.`), line: shape(l), built: false };
}
const add: PluginRun = async (args, ctx) => addLine(args, ctx);
const addPlugins: PluginRun = async (args, ctx) => addLine(args, ctx, 'plugins');
const addApps: PluginRun = async (args, ctx) => addLine(args, ctx, 'apps');

const newLine: PluginRun = async () => { ui.dialog = { kind: 'add' }; return { screen: PLUGIN, asked: true, said: 'What does every app get? Type its name and what it is.' }; };
const edit: PluginRun = async (args, ctx) => {
  const l = await (await ready(ctx)).find(lineArg(args));
  ui.dialog = { kind: 'edit', line: l.id };
  return { screen: PLUGIN, asked: true, line: shape(l), said: `Changing ${l.name}.` };
};

async function changeLine(ctx: PluginContext, words: unknown, i: LineInput): Promise<Rec> {
  const { line, changed } = await (await ready(ctx)).change(words, i, BY);
  ui.dialog = null;
  if (!changed.length) return { ...say(`${line.name} already says that.`), line: shape(line), changed };
  ctx.emit('line.changed', { id: line.id, changed });
  return { ...sayOnPage(`Changed ${changed.map((k) => ({ name: 'the name', text: 'what it is', for: 'who it is for', picked: 'the picked ones', on: 'on or off', group: 'the group' } as Rec)[k]).join(', ')} of ${line.name}.`), line: shape(line), changed };
}

const change: PluginRun = async (args, ctx) => {
  let target = args.line ?? args.id;
  const i = inputOf(args);
  if (target === undefined && typeof args.words === 'string') { // "rename line <line> to <new name>"
    const [left, right] = split(args.words, /\s+to\s+/i);
    target = left;
    if (right) i.name = right;
  }
  return changeLine(ctx, target, i);
};
const setFor: PluginRun = async (args, ctx) => {
  let target = args.line ?? args.id;
  let who: unknown = args.for;
  if (target === undefined && typeof args.words === 'string') [target, who] = split(args.words, /\s+(?:is )?for\s+|\s+to\s+/i);
  const f = forOf(who);
  if (!f) throw fail('invalid', `Who is it for? ${Object.values(FOR_WORDS).join(', ').toLowerCase()}.`);
  return changeLine(ctx, target, { for: f, ...(args.picked !== undefined ? { picked: args.picked } : {}) });
};
const group: PluginRun = async (args, ctx) => {
  let target = args.line ?? args.id;
  let g: unknown = args.group;
  if (target === undefined && typeof args.words === 'string') [target, g] = split(args.words, /\s+(?:in(?:to)?|under) (?:the )?(?:group )?/i);
  if (!clean(g, 60)) throw fail('invalid', 'Say which group: "put line text always wraps in the group look".');
  return changeLine(ctx, target, { group: named(g) });
};
const setOn = (on: boolean): PluginRun => async (args, ctx) => changeLine(ctx, lineArg(args), { on });

const move: PluginRun = async (args, ctx) => {
  let target = args.line ?? args.id;
  const where: { to?: unknown; delta?: unknown } = { to: args.to, delta: args.delta };
  if (target === undefined && typeof args.words === 'string') { // "move line text always wraps up", "… to the top", "… to 3"
    const w = args.words.trim();
    const m = /\s+(up|down|to the top|to the bottom|first|last|to (?:place )?(\d+))$/i.exec(w);
    target = m ? w.slice(0, m.index) : w;
    const how = (m?.[1] ?? '').toLowerCase();
    if (how === 'up') where.delta = -1; else if (how === 'down') where.delta = 1;
    else if (how === 'to the top' || how === 'first') where.to = 1; else if (how === 'to the bottom' || how === 'last') where.to = 10_000;
    else if (m?.[2]) where.to = Number(m[2]);
    else throw fail('invalid', 'Say where: up, down, to the top, to the bottom, or to a place ("move line 3 to 1").');
  }
  const r = await (await ready(ctx)).move(target, where, BY);
  if (r.from !== r.to) ctx.emit('line.changed', { id: r.line.id, changed: ['order'] });
  return { ...say(r.from === r.to ? `${r.line.name} is number ${r.to} already.` : `Moved ${r.line.name} from ${r.from} to ${r.to}.`), line: shape(r.line) };
};

const remove: PluginRun = async (args, ctx) => {
  const l = await (await ready(ctx)).remove(lineArg(args), BY);
  if (ui.open === l.id) ui.open = '';
  ctx.emit('line.removed', { id: l.id, name: l.name });
  return { ...sayOnPage(`Deleted ${l.name}. Undo in the toolbar brings it back.`), line: shape(l), undo: `${PLUGIN}.undo` };
};
const undo: PluginRun = async (_a, ctx) => {
  const l = await (await ready(ctx)).undo(BY);
  if (!l) return say('There is no deleted line to bring back.');
  ui.open = l.id;
  ctx.emit('line.restored', { id: l.id, name: l.name });
  return { ...sayOnPage(`Brought back ${l.name}, at number ${l.order}.`), line: shape(l) };
};

const history: PluginRun = async (args, ctx) => {
  const h = await (await ready(ctx)).history(lineArg(args));
  ui.dialog = { kind: 'history', line: h.line.id };
  const before = h.versions.slice(1);
  return {
    screen: PLUGIN, line: shape(h.line), versions: h.versions.map((v) => ({ v: v.v, at: v.at, by: v.by, action: v.action, name: v.snap.name, text: v.snap.text, for: v.snap.for, on: v.snap.on, group: v.snap.group })),
    said: before.length ? `${h.line.name} has ${plural(h.versions.length, 'version')}. Before, it said: ${before.slice(0, 3).map((v) => `version ${v.v}, "${v.snap.name}": ${v.snap.text}`).join(' ')}` : `${h.line.name} has said the same since it was added.`,
  };
};
const revert: PluginRun = async (args, ctx) => {
  let target = args.line ?? args.id;
  let version = args.version;
  if (target === undefined && typeof args.words === 'string') [target, version] = split(args.words.replace(/\s+back$/i, ''), /\s+(?:back )?to (?:the )?version\s+/i);
  const { line, from } = await (await ready(ctx)).revert(target, version, BY);
  ui.dialog = null;
  ui.open = line.id;
  ctx.emit('line.changed', { id: line.id, changed: ['reverted'], from: from.v });
  return { ...sayOnPage(`${line.name} says what version ${from.v} said again. What it said just now is kept as a version too.`), line: shape(line) };
};

/* ------------------------------------------------------------------ the view */

const search: PluginRun = async (args) => {
  ui.search = clean(args.text ?? args.words, 80);
  return say(ui.search ? `Showing the lines about "${ui.search}".` : 'Showing every line.');
};
const groupBy: PluginRun = async (args) => {
  const w = clean(args.by ?? args.words, 40).toLowerCase();
  const hit = GROUP_BY.find((g) => g.id === w || g.label.toLowerCase() === w) ?? (/one list|none|nothing/.test(w) ? GROUP_BY[1] : /group/.test(w) || !w ? GROUP_BY[0] : null);
  if (!hit) throw fail('invalid', 'Group by group, or show them as one list.');
  ui.groupBy = hit.id;
  return say(hit.id === 'none' ? 'The lines are one list.' : 'The lines are under their groups.');
};
const view = (by: 'group' | 'none'): PluginRun => async () => groupBy({ by });
const fold = (folded: boolean): PluginRun => async (args, ctx) => {
  const w = clean(args.group ?? args.words, 60).toLowerCase();
  const groups = [...new Set((await (await ready(ctx)).list()).map((l) => l.group))];
  const g = groups.find((x) => x.toLowerCase() === w);
  if (!g) throw fail('not_available', `There is no group "${w}". The groups are ${groups.join(', ')}.`);
  ui.folded = folded ? [...new Set([...ui.folded, g])] : ui.folded.filter((x) => x !== g);
  return say(`${folded ? 'Folded' : 'Unfolded'} ${g}.`);
};
const dialogClose: PluginRun = async () => { ui.dialog = null; return { screen: PLUGIN }; };

/* ------------------------------------------------------------------ the check and the plan */

/** The apps and plugins on the desktop now, for the check (the run adds any plugin it finds that is missing). */
async function targetsOf(ctx: PluginContext): Promise<CheckTarget[]> {
  const r = await ctx.run('amberx.apps') as Rec;
  const apps: Rec[] = r && r.ok !== false && Array.isArray(r.apps) ? r.apps : [];
  return apps.filter((a) => typeof a.id === 'string').map((a) => ({ id: a.id, label: String(a.label || a.id), kind: a.kind === 'plugin' ? 'plugin' as const : 'app' as const }));
}

const check: PluginRun = async (_a, ctx) => {
  const on = (await (await ready(ctx)).list()).filter((l) => l.on);
  if (!on.length) throw fail('invalid', 'There is no line switched on to check.');
  const { check: c, already } = await checkStore(ctx).ask(on, await targetsOf(ctx), BY);
  if (already) return say(`A check is ${c.state === 'running' ? 'running' : 'waiting for its run'} already (asked ${c.askedAt.slice(0, 16).replace('T', ' ')}). This page fills in when it answers.`);
  ctx.emit('check.asked', { id: c.id, lines: c.lines.length, targets: c.targets.length, runsOn: c.runsOn });
  return { ...sayOnPage(`Check asked: ${plural(c.lines.length, 'line')} across the apps and plugins. It runs on your subscription, like the builds, and builds nothing.`), check: { id: c.id, state: c.state, runsOn: c.runsOn, model: c.model }, built: false };
};

const checkStatus: PluginRun = async (_a, ctx) => {
  const c = checkStore(ctx);
  const latest = await c.latest();
  const lines = await (await ready(ctx)).list();
  return { check: latest ? { id: latest.id, state: latest.state, askedAt: latest.askedAt, doneAt: latest.doneAt, why: latest.why } : null, said: summaryOf(lines, latest, await c.lastDone()) };
};

const checkTake: PluginRun = async (args, ctx) => {
  const t = await checkStore(ctx).take(clean(args.by, 80) || 'the headless run');
  if (!t) return { check: null, said: 'No check is waiting.' };
  return { check: { id: t.check.id, lines: t.check.lines, targets: t.check.targets, runsOn: t.check.runsOn, model: t.check.model }, brief: t.brief, said: `Check ${t.check.id} taken.` };
};

const checkReport: PluginRun = async (args, ctx) => {
  const c = await checkStore(ctx).report(args);
  ctx.emit('check.done', { id: c.id, state: c.state });
  if (c.state === 'failed') return { check: { id: c.id, state: c.state }, said: `Check ${c.id} did not finish: ${c.why}.` };
  const missing = (c.results ?? []).reduce((n, r) => n + r.missing.length, 0);
  return { check: { id: c.id, state: c.state }, said: missing ? `Check ${c.id} found ${plural(missing, 'thing')} missing.` : `Check ${c.id}: every app has every line.` };
};

/** The missing ones of the last check into one Build Studio plan, saved as planned; this never queues it. */
const plan: PluginRun = async (args, ctx) => {
  const s = await ready(ctx);
  const cs = checkStore(ctx);
  const done = await cs.lastDone();
  if (!done) throw fail('invalid', 'Nothing has been checked yet. Press Check first.');
  const target = lineArg(args);
  const lines = target !== undefined && clean(target, 200) ? [await s.find(target)] : (await s.list()).filter((l) => l.on);
  // one step per app or plugin, holding every line it misses, in the list's order
  const by = new Map<string, { t: CheckTarget; lines: Line[] }>();
  for (const l of lines) for (const t of resultOf(l, done).missing) { const e = by.get(t.id) ?? { t, lines: [] }; e.lines.push(l); by.set(t.id, e); }
  if (!by.size) return say(lines.length === 1 ? `Nothing is missing ${lines[0]!.name} in the last check.` : 'Nothing is missing in the last check.');
  const set = await settingsOf(ctx);
  const one = lines.length === 1 ? lines[0]! : null;
  const title = one ? `Every App: ${one.name} for ${plural(by.size, 'app and plugin', 'apps and plugins')}` : `Every App: what ${plural(by.size, 'app and plugin', 'apps and plugins')} are missing`;
  const steps = [...by.values()].map(({ t, lines: ls }) => ({
    title: `${t.label}: ${ls.map((l) => l.name).join('; ')}`.slice(0, 300),
    text: [`Give the ${t.kind} ${t.label} (${t.id}) what the Every App list says every ${t.kind} gets and it does not have yet:`, ...ls.map((l) => `- ${l.name}: ${l.text}`)].join('\n'),
  }));
  const notes = [
    'Made by Every App from its last check. The check found these apps and plugins without the lines below.',
    `Checked ${String(done.doneAt ?? '').slice(0, 16).replace('T', ' ')} UTC.`,
    ...lines.filter((l) => resultOf(l, done).missing.length).map((l) => `- ${l.name} (missing in ${resultOf(l, done).missing.map((t) => t.label).join(', ')}): ${l.text}`),
  ].join('\n');
  const r = await ctx.run(BUILD_STUDIO_ADD, { title, notes, steps, type: set.planType === 'feature' ? 'feature' : 'fix' }) as Rec;
  if (!r || r.ok === false) {
    const why = r?.code === 'not_available' ? 'Build Studio is not there' : clean(r?.message, 300) || 'Build Studio did not answer';
    throw fail(r?.code === 'not_available' ? 'not_available' : 'failed', `${why}. Nothing was planned.`);
  }
  const p = (r.plan ?? {}) as Rec;
  await cs.planned(done, { ...(one ? { line: one.id } : {}), plan: String(p.id ?? ''), title: String(p.title ?? title), at: new Date().toISOString(), by: BY });
  ctx.emit('planned', { plan: p.id, steps: steps.length, line: one?.id ?? null });
  return {
    ...sayOnPage(`Planned in Build Studio: ${p.title ?? title}, ${plural(steps.length, 'step')}. It is saved as planned and not queued: send it from Build Studio when you want it built.`),
    plan: { id: p.id, title: p.title ?? title, status: p.status ?? 'planned', steps: steps.length }, queued: false,
  };
};

export const commands: PluginModule['commands'] = {
  screen, open, summary, list, show, lines, help,
  new: newLine, add, 'add.plugins': addPlugins, 'add.apps': addApps, edit, change, for: setFor, group, move,
  on: setOn(true), off: setOn(false), remove, undo, history, revert,
  search, 'group.by': groupBy, 'one-list': view('none'), 'by-group': view('group'), fold: fold(true), unfold: fold(false),
  check, 'check.status': checkStatus, 'check.take': checkTake, 'check.report': checkReport, plan,
  'dialog.close': dialogClose,
};

export function start(): void { resetUi(); }
export function stop(): void { resetUi(); }
