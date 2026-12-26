/**
 * The Users plugin (amberx-plugin@1): the owner's screen for everybody who has an account. A plugin on its own, with
 * its own icon and window; it is never in a user's shell.
 *
 * The accounts are axHub's. Everything this screen does to one is a command of the shell (`amberx.people.*`,
 * amberx-people@1), reached the only way a plugin reaches anything: `ctx.run`. This file adds what a screen needs on
 * top: which person is open, the search and the filter, the dialogs (add, the temporary password, remove), and the
 * words said back. It keeps no row of its own: what is on screen is the running shell's, like its open windows.
 *
 * The temporary password. Adding a person or resetting a password answers a temporary password once. It is shown in
 * one dialog, to the owner's own page, and held here in memory only until that dialog is closed (five minutes at
 * most). It is never in a row, a log, an event, or the answer of any command but the page itself and its Copy press,
 * neither of which is offered to axHub (`effect: host`).
 *
 * What needs the owner's own sign-in on axHub (add, reset a password, sign out, stop sign-in, delete the account)
 * works from a tap or his voice in the console. Asked from anywhere else it changes nothing on the hub and says so,
 * with the way to the hub's own users page.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { FILTERS, HELP, PLUGIN, screenOf, type Dialog, type Listing, type Person, type Rec, type Ui } from './screen';

type Args = Record<string, unknown>;
const DOOR = 'amberx.people';
const USERS = 'amberx.users';
const SECRET_MS = 5 * 60_000;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const str = (v: unknown, cap = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);

/** What is on screen now. The running shell's own: nothing of it is saved. */
const ui: Ui = { open: '', search: '', filter: 'all', dialog: null };
/** The temporary password being shown, until its dialog is closed. */
let secret: { username: string; name: string; password: string; kind: 'added' | 'reset'; days: number; at: number } | null = null;

const dropSecret = () => { secret = null; if (ui.dialog?.kind === 'secret') ui.dialog = null; };
const secretNow = () => { if (secret && Date.now() - secret.at > SECRET_MS) dropSecret(); return secret; };
const setDialog = (d: Dialog | null) => { if (ui.dialog?.kind === 'secret' && d?.kind !== 'secret') secret = null; ui.dialog = d; };

/** Run one of the shell's account commands; a refusal is thrown on with its own words. */
async function door(ctx: PluginContext, command: string, args: Args = {}): Promise<Rec> {
  const r = await ctx.run(command, args) as Rec;
  if (!r || r.ok === false) throw fail(str(r?.code, 40) || 'failed', str(r?.message, 600) || 'The accounts did not answer.');
  return r;
}

/** Everybody, with the starter set and the room a new account gets (the accounts hold the list for a few seconds between draws). */
async function listing(ctx: PluginContext): Promise<Listing> {
  const r = await door(ctx, `${DOOR}.list`);
  let policy: Rec = {};
  try { policy = await door(ctx, `${USERS}.status`); } catch { policy = {}; }
  let log: Rec[] = [];
  try { log = ((await door(ctx, `${DOOR}.log`)).entries as Rec[]) ?? []; } catch { log = []; }
  const people = (Array.isArray(r.people) ? r.people : []) as Person[];
  const out: Listing = {
    people, hub: (r.hub ?? { reached: false, has: false, page: '', why: '' }) as Listing['hub'],
    offered: (Array.isArray(r.offered) ? r.offered : []) as Listing['offered'],
    open: policy.open === true, starter: (Array.isArray(policy.starter) ? policy.starter : []) as string[],
    defaultRoom: Number(r.room) || 0, log,
  };
  return out;
}

/** The person a command names: `user`, or the words said. Left to the accounts to find. */
const whoOf = (args: Args): Args => ({ user: str(args.user ?? args.username) || undefined, words: str(args.words) || undefined });
const nameOf = (l: Listing, username: string): string => { const p = l.people.find((x) => x.username === username); return p?.name || username; };

/** "james to 2 gb" → who and how much; "james notes" → who and which app. */
function splitWords(words: string, joiner: RegExp): [string, string] {
  const m = joiner.exec(words);
  return m ? [words.slice(0, m.index).trim(), words.slice(m.index + m[0].length).trim()] : [words, ''];
}

const settingsOf = async (ctx: PluginContext): Promise<Rec> => { try { return await ctx.settings.all(); } catch { return {}; } };

const screen: PluginRun = async (args, ctx) => {
  secretNow();
  let l: Listing | null = null;
  let error = '';
  try { l = await listing(ctx); } catch (e) { error = (e as Error).message || 'The accounts could not be read.'; }
  return screenOf(args, ctx, { ui, listing: l, error, settings: await settingsOf(ctx), secret: secret ? { username: secret.username, name: secret.name, password: secret.password, kind: secret.kind, days: secret.days } : null });
};

function summary(l: Listing): string {
  const users = l.people.filter((p) => p.role === 'user');
  const paused = users.filter((p) => p.status === 'paused').length;
  const invited = users.filter((p) => p.status === 'invited' || p.status === 'expired').length;
  if (!users.length) return `Nobody but you has an account yet. AmberX is ${l.open ? 'open' : 'closed'} to users.`;
  return `${users.length} user${users.length === 1 ? '' : 's'}: ${users.map((p) => `${p.name || p.username} (${p.statusWord ?? p.status})`).join(', ')}.${paused ? ` ${paused} paused.` : ''}${invited ? ` ${invited} not signed in yet.` : ''} AmberX is ${l.open ? 'open' : 'closed'} to users.`;
}

const open: PluginRun = async (_a, ctx) => ({ screen: PLUGIN, said: summary(await listing(ctx)) });
const list: PluginRun = async (_a, ctx) => { const l = await listing(ctx); return { people: l.people, hubReached: l.hub.reached, openToUsers: l.open, said: summary(l) }; };

const show: PluginRun = async (args, ctx) => {
  const l = await listing(ctx);
  const said = str(args.user ?? args.words).toLowerCase();
  const p = l.people.find((x) => x.username === said) ?? l.people.find((x) => (x.name || '').toLowerCase() === said) ?? l.people.find((x) => said.split(' ').includes(x.username));
  if (!p) throw fail('not_available', `Nobody called "${said}" has an account.`);
  // a press on the open person closes them again
  ui.open = args.toggle === true && ui.open === p.username ? '' : p.username;
  return { screen: PLUGIN, person: p, said: `${p.name || p.username}: ${p.about} ${p.seen ? `Last seen ${p.seen.slice(0, 10)}.` : ''}`.trim() };
};
const back: PluginRun = async () => { ui.open = ''; return { screen: PLUGIN, said: 'Back to the list.' }; };
const search: PluginRun = async (args) => { ui.search = str(args.text ?? args.words, 80); return { screen: PLUGIN, said: ui.search ? `Showing people matching "${ui.search}".` : 'Showing everybody.' }; };
const filter: PluginRun = async (args) => {
  const asked = str(args.by ?? args.words, 40).toLowerCase();
  const hit = FILTERS.find((f) => f.id === asked || f.label.toLowerCase() === asked) ?? (asked ? null : FILTERS[0]);
  if (!hit) throw fail('invalid', `Filter by one of: ${FILTERS.map((f) => f.label.toLowerCase()).join(', ')}.`);
  ui.filter = hit.id;
  return { screen: PLUGIN, said: hit.id === 'all' ? 'Showing everybody.' : `Showing only: ${hit.label.toLowerCase()}.` };
};

const addOpen: PluginRun = async () => { setDialog({ kind: 'add' }); return { screen: PLUGIN, asked: true, said: 'Who? Type their username, and their name if you like.' }; };

/** What a step that needs the hub answers when the owner's own sign-in was not on the request. */
const hubWay = (r: Rec): Rec => ({ done: false, needsHub: true, ...(typeof r.openUrl === 'string' ? { hubPage: r.openUrl } : {}), said: str(r.message, 600) });

const add: PluginRun = async (args, ctx) => {
  const s = await settingsOf(ctx);
  const words = str(args.words).toLowerCase().split(' ').filter(Boolean);
  const username = (str(args.username, 40) || words[words.length - 1] || '').toLowerCase();
  const name = str(args.name, 80) || (username && username === str(s.firstUser, 40).toLowerCase() ? str(s.firstUserName, 80) : '');
  const r = await door(ctx, `${DOOR}.add`, { username, name, email: str(args.email, 200) });
  if (r.added !== true) return hubWay(r);
  // the password goes to the dialog and nowhere else: this answer does not carry it
  secret = { username, name, password: String(r.password), kind: 'added', days: Number(r.days) || 3, at: Date.now() };
  ui.dialog = { kind: 'secret' };
  ui.open = username;
  ctx.emit('added', { username });
  return { screen: PLUGIN, done: true, username, asked: true, said: `${str(r.said, 400)} The temporary password is on the Users screen, shown once.` };
};

const passwordReset: PluginRun = async (args, ctx) => {
  const r = await door(ctx, `${DOOR}.password`, whoOf(args));
  if (r.reset !== true) return hubWay(r);
  secret = { username: String(r.username), name: str(r.name, 80), password: String(r.password), kind: 'reset', days: Number(r.days) || 3, at: Date.now() };
  ui.dialog = { kind: 'secret' };
  return { screen: PLUGIN, done: true, username: r.username, asked: true, said: `${str(r.said, 400)} It is on the Users screen, shown once.` };
};
const passwordCopy: PluginRun = async () => {
  const s = secretNow();
  if (!s) throw fail('not_available', 'There is no temporary password on screen. Reset the password to get a new one.');
  return { copy: s.password, said: 'Copied. Give it to them, then close this: it is not shown again.' };
};
const passwordDone: PluginRun = async () => { dropSecret(); return { screen: PLUGIN, said: 'The temporary password is put away. It is not kept anywhere here.' }; };

/** A step of the accounts that only says what it did. */
const step = (command: string, event: string | null, flag: string): PluginRun => async (args, ctx) => {
  const r = await door(ctx, `${DOOR}.${command}`, whoOf(args));
  if (r[flag] !== true && typeof r.message === 'string') return hubWay(r);
  if (event && r[flag] === true) ctx.emit(event, { username: r.username });
  return { screen: PLUGIN, done: r[flag] === true, username: r.username, ...(r.needsHub ? { needsHub: true, hubPage: r.openUrl } : {}), said: str(r.said, 600) };
};

const limit: PluginRun = async (args, ctx) => {
  let who = whoOf(args);
  let room: unknown = args.room;
  if (room === undefined && who.words) { const [u, r] = splitWords(String(who.words), /\s+to\s+/i); who = { user: u, words: undefined }; room = r; }
  const r = await door(ctx, `${DOOR}.limit`, { ...who, room: room === undefined || room === '' ? null : room });
  return { screen: PLUGIN, done: true, username: r.username, limit: r.limit, said: str(r.said, 400) };
};
const limitDefault: PluginRun = async (args, ctx) => {
  const r = await door(ctx, `${DOOR}.room`, { room: str(args.room ?? args.words, 40) });
  return { screen: PLUGIN, done: true, said: str(r.said, 400) };
};

const onDesk = (what: 'install' | 'uninstall'): PluginRun => async (args, ctx) => {
  let who = whoOf(args);
  let app = str(args.app, 80);
  if (!app && who.words) { const [u, a] = splitWords(String(who.words), /\s+(?:the app\s+)?/i); who = { user: u, words: undefined }; app = a.replace(/^the app\s+/i, ''); }
  if (!app) throw fail('invalid', 'Say which app: { "user": "…", "app": "…" }.');
  const r = await door(ctx, `${DOOR}.${what}`, { ...who, app });
  return { screen: PLUGIN, done: true, username: r.username, app: r.app, said: str(r.said, 400) };
};

const viewas: PluginRun = async (args, ctx) => {
  const r = await door(ctx, `${DOOR}.view`, whoOf(args));
  return { done: true, username: r.username, until: r.until, openUrl: r.openUrl, said: str(r.said, 400) };
};
const viewasStop: PluginRun = async (_a, ctx) => { const r = await door(ctx, `${DOOR}.view.stop`); return { done: true, said: str(r.said, 200) }; };

const exportData: PluginRun = async (args, ctx) => {
  const r = await door(ctx, `${DOOR}.export`, whoOf(args));
  return { username: r.username, things: r.things, name: r.name, file: r.file, said: str(r.said, 400) };
};

const removeAsk: PluginRun = async (args, ctx) => {
  const l = await listing(ctx);
  const said = str(args.user ?? args.words).toLowerCase();
  const p = l.people.find((x) => x.username === said) ?? l.people.find((x) => (x.name || '').toLowerCase() === said) ?? l.people.find((x) => said.split(' ').includes(x.username));
  if (!p) throw fail('not_available', `Nobody called "${said}" has an account.`);
  if (p.role === 'owner') throw fail('invalid', `${p.username} is an axHub admin, so an owner here. Change that on axHub's own users page first.`);
  setDialog({ kind: 'remove', username: p.username });
  return { screen: PLUGIN, asked: true, needsConfirm: true, username: p.username, said: `Remove ${p.name || p.username}? Their account on axHub and everything they saved here go for good. Take a copy of their data first if you want one, then say "confirm remove the user ${p.username}".` };
};
const remove: PluginRun = async (args, ctx) => {
  const r = await door(ctx, `${DOOR}.remove`, { ...whoOf(args), confirm: args.confirm === true || typeof args.words === 'string', ...(args.hereOnly === true ? { hereOnly: true } : {}) });
  if (r.removed !== true) return { ...hubWay(r), ...(r.needsConfirm ? { needsConfirm: true } : {}) };
  setDialog(null);
  if (ui.open === r.username) ui.open = '';
  ctx.emit('removed', { username: r.username });
  return { screen: PLUGIN, done: true, username: r.username, said: str(r.said, 600) };
};

const dialogClose: PluginRun = async () => { setDialog(null); return { screen: PLUGIN }; };
const hub: PluginRun = async (_a, ctx) => { const l = await listing(ctx); return { openUrl: l.hub.page, said: 'axHub\'s own users page opens in a new tab.' }; };
const suggestDismiss: PluginRun = async (_a, ctx) => { await ctx.settings.set('firstUser', ''); return { screen: PLUGIN, said: 'Nobody is offered to add. Settings, A person ready to add, brings it back.' }; };
const log: PluginRun = async (_a, ctx) => {
  const entries = ((await door(ctx, `${DOOR}.log`)).entries as Rec[]) ?? [];
  const l = await listing(ctx);
  return { entries, said: entries.length ? entries.slice(0, 5).map((e) => `${str(e.by, 40)} ${str(e.what, 80)} ${nameOf(l, str(e.user, 40))} on ${str(e.at, 10)}`).join('. ') + '.' : 'Nothing has been done to an account yet.' };
};
const help: PluginRun = async () => ({ help: HELP, said: HELP.join(' ') });

export const commands: PluginModule['commands'] = {
  screen, open, list, show, back, search, filter,
  'add.open': addOpen, add, 'suggest.dismiss': suggestDismiss,
  'password.reset': passwordReset, 'password.copy': passwordCopy, 'password.done': passwordDone,
  signout: step('signout', null, 'signedOut'), pause: step('pause', 'paused', 'paused'), resume: step('resume', 'resumed', 'resumed'),
  limit, 'limit.default': limitDefault, install: onDesk('install'), uninstall: onDesk('uninstall'),
  viewas, 'viewas.stop': viewasStop, export: exportData, 'remove.ask': removeAsk, remove,
  'dialog.close': dialogClose, hub, log, help,
};

export function start(): void { ui.open = ''; ui.search = ''; ui.filter = 'all'; ui.dialog = null; secret = null; }
export function stop(): void { secret = null; ui.dialog = null; }
