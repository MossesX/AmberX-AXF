/**
 * The RunPod app's Connect screen: where Brett puts the RunPod key in himself, and the most-per-hour limit.
 *
 * It shows in one place only: RunPod's settings (app.ts `settings()`, the command `runpod.connect.show`). While not
 * connected it is the Connect screen (the key field); once connected the same place says so, with Test, Replace,
 * Remove and the most per hour. It is never put in front of the app by itself.
 *
 *   const connect = createConnect({ service: createRunpodService({ settings: ctx.settings, asks: ctx.table('asks') }) });
 *   await connect.screen({ width })            // a page@1 document: the shell draws it (the app shell mounts it)
 *   await connect.run('save', { key })         // every press is one of `CONNECT_COMMANDS`, by tap, voice, REST or MCP
 *
 * The key goes straight to the key store (service/keystore.ts: axHub's secret store, kept only once RunPod took it)
 * and is never kept here, never drawn again, never said back and never logged. After saving the screen only says
 * "Connected" or "Not connected yet". Test says works, wrong key or RunPod not answering. Remove asks first (a small
 * dialog) and says what stops working. Every technical word has a plain line under it.
 *
 * The key field is a password field: `kind: 'text'` with `secret: true` (see SECRET_FIELD below). What is open (the
 * dialog, the last answer) is what the running screen shows now, in memory like every plugin's open dialog; nothing of
 * it is data and none of it holds the key.
 */
import { scrub, type RunpodService } from './service';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export const CONNECT_PLUGIN = 'runpod';
export const CONNECT_ASSET = 'page:runpod.connect';
export const CONNECT_ADDRESS = `view:amberx-desktop/panel:${CONNECT_PLUGIN}/tab:page=connect`;
/** The longest a key may be typed (RunPod's keys are far shorter; the key store checks the shape). */
export const KEY_MAX = 200;
/**
 * The key field says it is a secret: a port draws it as a password field (dots, no autofill, no spell check) and never
 * keeps what was typed once the press took it. page@1 has no field kind of its own for it yet (PAGE_FIELDS), so it is
 * a `text` field with this flag.
 */
export const SECRET_FIELD = 'secret';

/** Every press of the screen: its command (under the plugin's id), its plain name, what it does, and how it is said. */
export const CONNECT_COMMANDS = Object.freeze([
  { name: 'connect.show', label: 'Open RunPod settings', hint: 'Open RunPod\'s settings: the key (put in, test, replace, remove) and the most per hour', voice: ['open runpod connect', 'connect runpod', 'runpod key'] },
  { name: 'connect.save', label: 'Connect', hint: 'Keep the RunPod key on axHub, once RunPod took it', voice: [] },
  { name: 'connect.test', label: 'Test the key', hint: 'Ask RunPod whether the kept key still works', voice: ['test the runpod key', 'test runpod', 'does the runpod key work'] },
  { name: 'connect.replace', label: 'Replace the key', hint: 'Put a new RunPod key in place of the kept one', voice: ['replace the runpod key', 'change the runpod key'] },
  { name: 'connect.remove', label: 'Remove the key', hint: 'Take the RunPod key off axHub (asks first)', voice: ['remove the runpod key', 'disconnect runpod'] },
  { name: 'connect.limit', label: 'Set the most per hour', hint: 'The most a pod may cost an hour; a pod over it is refused', voice: [] },
  { name: 'connect.close', label: 'Close', hint: 'Close the dialog', voice: ['cancel', 'close'] },
] as const);
export type ConnectCommand = (typeof CONNECT_COMMANDS)[number]['name'];

/** The plain lines under each technical word. */
export const PLAIN = Object.freeze({
  runpod: 'RunPod is a company that rents out computers with strong graphics cards, by the hour.',
  key: 'An API key is a long password RunPod makes for you. With it this app can look at, start and stop your pods for you.',
  axhub: 'axHub is your own hub on your server. The key is locked away there and is never shown again, not even to you.',
  pod: 'A pod is one rented RunPod computer. It costs money for every hour it runs.',
  limit: 'The most a pod may cost an hour, in US dollars. A pod that costs more is refused. With no limit set, nothing that costs money starts.',
  where: 'Where to get one: on runpod.io, open Settings, then API Keys, and make a key with read and write access.',
});

export interface ConnectOptions {
  /** the RunPod service (service/index.ts): only its key store and limit are used here */
  service: Pick<RunpodService, 'key'> & { guard?: Pick<RunpodService['guard'], 'getLimit' | 'setLimit'> };
  /** the plugin's id (the commands are `<id>.connect.…`) */
  id?: string;
  address?: string;
  /** one line per thing done, for the plugin's log; never holds the key */
  log?: (line: string) => void;
}

export interface ConnectAnswer { ok: boolean; said: string; code?: string; connected?: boolean }

export interface Connect {
  /** the Connect screen as a page@1 document; `width` is the window's, in CSS pixels */
  screen(args?: { width?: number }): Promise<Rec>;
  /** one press: a name from CONNECT_COMMANDS (with or without the plugin's id in front) and what was typed */
  run(command: string, args?: Rec): Promise<ConnectAnswer>;
  /** the press a spoken sentence means, if it is one of the screen's */
  heard(words: string): { command: string; args: Rec } | null;
  /** the full command ids, for the manifest */
  commands: ReadonlyArray<{ id: string; label: string; hint: string; voice: readonly string[] }>;
}

type Dialog = null | 'replace' | 'remove';
interface Note { tone: 'success' | 'warning' | 'danger' | 'muted'; title: string; text: string }

const NARROW = 720;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const usd = (n: number) => `$${n.toFixed(2)}`;

/** What a failed key call means, in plain words (never RunPod's own text, which could carry what was sent). */
function failNote(code: string, message: string, key: string | undefined, doing: 'save' | 'test' | 'replace'): Note {
  if (code === 'wrong_key') {
    return { tone: 'danger', title: 'Wrong key', text: doing === 'test'
      ? 'RunPod refused the kept key. It may have expired or been removed on RunPod. Replace it with a new one.'
      : 'RunPod refused that key, so it was not kept. Check you copied all of it, or make a new one on RunPod.' };
  }
  if (code === 'not_answering' || code === 'rate_limited') {
    return { tone: 'warning', title: 'RunPod is not answering', text: doing === 'test'
      ? 'RunPod did not answer, so the key could not be tried. Nothing was changed. Try again in a minute.'
      : 'RunPod did not answer, so the key could not be tried and was not kept. Try again in a minute.' };
  }
  if (code === 'no_key') return { tone: 'muted', title: 'Not connected yet', text: 'There is no key to test. Put one in first.' };
  if (code === 'invalid') return { tone: 'warning', title: 'Not a RunPod key', text: scrub(message, key) || 'That does not look like a RunPod key.' };
  return { tone: 'danger', title: 'Not done', text: scrub(message, key) || 'Something went wrong. Try again.' };
}

export function createConnect(o: ConnectOptions): Connect {
  const id = o.id ?? CONNECT_PLUGIN;
  const address = o.address ?? CONNECT_ADDRESS;
  const full = (name: string) => `${id}.${name}`;
  const log = (line: string, key?: string) => { try { o.log?.(scrub(line, key)); } catch { /* a log never stops a press */ } };
  const live: { dialog: Dialog; note: Note | null } = { dialog: null, note: null };

  const act = (pid: string, name: ConnectCommand, label: string, more: Rec = {}): Rec => {
    const c = CONNECT_COMMANDS.find((x) => x.name === name)!;
    return { id: pid, label, command: full(name), hint: c.hint, ...more };
  };
  /** the plain line under a technical word; its name is what edit mode calls it */
  const PLAIN_NAMES: Rec = { 'plain-key': 'What a key is', 'plain-axhub': 'Where the key is kept', 'plain-where': 'Where to get a key', 'plain-pod': 'What a pod is', 'plain-limit': 'What the limit does' };
  const plain = (pid: string, text: string): Rec => ({ kind: 'text', id: pid, label: PLAIN_NAMES[pid] ?? 'In plain words', tone: 'muted', text });
  const keyField = (label: string, hint: string): Rec => ({
    id: 'key', arg: 'key', kind: 'text', [SECRET_FIELD]: true, multiline: false, label, hint, placeholder: 'Paste the key here', required: true, wide: true, max: KEY_MAX, value: '',
  });

  const has = async (): Promise<boolean | null> => {
    try { const r = await o.service.key.has(); return r.ok ? r.data.has : null; } catch { return null; }
  };
  const limitNow = async (): Promise<number> => {
    try { return o.service.guard ? await o.service.guard.getLimit() : 0; } catch { return 0; }
  };

  async function screen(args: { width?: number } = {}): Promise<Rec> {
    const narrow = typeof args.width === 'number' && args.width > 0 && args.width < NARROW;
    const connected = await has();
    const base: Rec = { kind: 'page', screen: id, title: 'RunPod settings', address, asset: CONNECT_ASSET, ...(narrow ? { narrow: true } : {}) };
    if (connected === null) {
      return { ...base, blocks: [{ kind: 'state', id: 'unreadable', state: 'error', title: 'axHub is not answering',
        text: 'Whether a RunPod key is kept could not be read from axHub. Nothing was changed. Try again in a minute.',
        actions: [act('again', 'connect.show', 'Try again', { tone: 'primary' })] }], dialog: null };
    }
    if (!connected && live.dialog === 'replace') live.dialog = null;
    const limit = await limitNow();
    const note = live.note;
    const blocks: Rec[] = [
      connected
        ? { kind: 'head', id: 'head', title: 'RunPod is connected', text: 'Your RunPod key is kept on axHub. Test it, replace it or remove it here, and set the most a pod may cost an hour.' }
        : { kind: 'head', id: 'head', title: 'Connect RunPod', text: 'Put your RunPod key in here once. After that this app can run pods for you.' },
      plain('plain-runpod', PLAIN.runpod),
      { kind: 'facts', id: 'status', label: 'Whether RunPod is connected', items: [
        { label: 'RunPod', value: connected ? 'Connected' : 'Not connected yet', chip: connected ? { label: 'Connected', tone: 'success' } : { label: 'Not connected yet', tone: 'muted' } },
      ] },
      ...(note ? [{ kind: 'note', id: 'answer', tone: note.tone, title: note.title, text: note.text }] : []),
    ];
    if (connected) {
      blocks.push(
        { kind: 'section', id: 'key', title: 'The key', blocks: [
          { kind: 'text', id: 'key-kept', label: 'The key is kept', text: 'A RunPod key is kept on axHub. It is never shown again.' },
          plain('plain-key', PLAIN.key),
          plain('plain-axhub', PLAIN.axhub),
          { kind: 'actions', id: 'key-acts', label: 'What to do with the key', items: [
            act('test', 'connect.test', 'Test the key', { tone: 'primary', say: true }),
            act('replace', 'connect.replace', 'Replace the key'),
            act('remove', 'connect.remove', 'Remove the key', { tone: 'danger' }),
          ] },
        ] },
      );
    } else {
      blocks.push(
        { kind: 'section', id: 'key', title: 'Put in the key', blocks: [
          plain('plain-key', PLAIN.key),
          plain('plain-where', PLAIN.where),
          { kind: 'form', id: 'connect', label: 'RunPod key', fields: [keyField('RunPod API key', 'It is tried on RunPod, then kept on axHub. It is never shown again.')],
            actions: [act('save', 'connect.save', 'Connect', { tone: 'primary', fields: ['key'], say: true })] },
          plain('plain-axhub', PLAIN.axhub),
        ] },
      );
    }
    blocks.push(
      { kind: 'section', id: 'limit', title: 'Most per hour', blocks: [
        plain('plain-pod', PLAIN.pod),
        plain('plain-limit', PLAIN.limit),
        { kind: 'form', id: 'limit-form', label: 'Most per hour', fields: [{
          id: 'limit', arg: 'value', kind: 'number', label: 'Most per hour, in US dollars', value: limit || '', placeholder: 'For example 1.50',
          hint: limit ? `Now ${usd(limit)} an hour. A pod over it is refused.` : 'Not set yet, so nothing that costs money starts. Once set, a pod over it is refused.',
          save: act('limit', 'connect.limit', 'Set the most per hour', { say: true }),
        }] },
      ] },
    );

    let dialog: Rec | null = null;
    const close = act('close', 'connect.close', 'Cancel');
    if (live.dialog === 'replace') {
      dialog = { id: 'replace', title: 'Replace the RunPod key', size: 'small', asset: 'dialog:runpod.replace', close,
        text: 'The new key is tried on RunPod first. Only if it works does it take the old one\'s place; if not, the old one stays.',
        blocks: [
          { kind: 'form', id: 'replace', label: 'New RunPod key', fields: [keyField('New RunPod API key', PLAIN.where)],
            actions: [act('replace-save', 'connect.replace', 'Replace', { tone: 'primary', fields: ['key'], say: true }), close] },
        ] };
    } else if (live.dialog === 'remove') {
      dialog = { id: 'remove', title: 'Remove the RunPod key?', size: 'small', asset: 'dialog:runpod.remove', close,
        text: 'What stops working: this app can no longer see, start or stop your pods, and builds can no longer run on RunPod slots.',
        blocks: [
          plain('remove-running', 'Pods that are running now keep running on RunPod, and keep costing money, until you stop them on runpod.io.'),
          plain('remove-back', 'The key itself still works on RunPod. You can put it, or a new one, back in here later.'),
        ],
        actions: [act('remove-yes', 'connect.remove', 'Remove the key', { tone: 'danger', args: { yes: true }, say: true }), close] };
    }
    return { ...base, blocks, dialog, said: connected ? 'RunPod is connected.' : 'RunPod is not connected yet.' };
  }

  const answer = (ok: boolean, note: Note, extra: Partial<ConnectAnswer> = {}): ConnectAnswer => {
    live.note = note;
    return { ok, said: `${note.title}. ${note.text}`, ...extra };
  };

  async function run(command: string, args: Rec = {}): Promise<ConnectAnswer> {
    const name = command.startsWith(`${id}.`) ? command.slice(id.length + 1) : command;
    const typed = typeof args.key === 'string' ? args.key : undefined;
    try {
      switch (name) {
        case 'connect.show': live.note = null; return { ok: true, said: (await has()) ? 'RunPod is connected.' : 'RunPod is not connected yet.' };
        case 'connect.close': live.dialog = null; return { ok: true, said: 'Closed.' };
        case 'connect.save': {
          if (!typed || !typed.trim()) return answer(false, { tone: 'warning', title: 'No key typed', text: 'Paste the RunPod key in the field first.' }, { code: 'invalid' });
          // a key is already kept: the same press replaces it (the key store refuses a second put)
          const r = (await has()) ? await o.service.key.replace(typed) : await o.service.key.put(typed);
          if (!r.ok) { log(`runpod connect: key not kept (${r.code})`, typed); return answer(false, failNote(r.code, r.message, typed, 'save'), { code: r.code, connected: (await has()) === true }); }
          live.dialog = null;
          log('runpod connect: key kept', typed);
          return answer(true, { tone: 'success', title: 'Connected', text: 'RunPod took the key. It is kept on axHub and will not be shown again.' }, { connected: true });
        }
        case 'connect.test': {
          const r = await o.service.key.test();
          log(`runpod connect: test ${r.ok ? (r.data.works ? 'works' : 'does not work') : r.code}`);
          if (!r.ok) return answer(false, failNote(r.code, r.message, undefined, 'test'), { code: r.code, connected: (await has()) === true });
          return answer(true, { tone: 'success', title: 'It works', text: /cannot read everything/.test(r.data.said) ? 'RunPod took the key, but it cannot read everything. A key with read and write access works best.' : 'RunPod took the key.' }, { connected: true });
        }
        case 'connect.replace': {
          if (typed === undefined) {
            if (!(await has())) return answer(false, { tone: 'muted', title: 'Not connected yet', text: 'There is no key to replace. Put one in first.' }, { code: 'no_key', connected: false });
            live.dialog = 'replace';
            return { ok: true, said: 'Paste the new RunPod key.' };
          }
          if (!typed.trim()) return answer(false, { tone: 'warning', title: 'No key typed', text: 'Paste the new RunPod key in the field first.' }, { code: 'invalid' });
          const r = await o.service.key.replace(typed);
          if (!r.ok) { log(`runpod connect: key not replaced (${r.code})`, typed); return answer(false, failNote(r.code, r.message, typed, 'replace'), { code: r.code, connected: (await has()) === true }); }
          live.dialog = null;
          log('runpod connect: key replaced', typed);
          return answer(true, { tone: 'success', title: 'Key replaced', text: 'RunPod took the new key. It is kept on axHub in place of the old one and will not be shown again.' }, { connected: true });
        }
        case 'connect.remove': {
          if (args.yes !== true && args.confirm !== true) {
            if (!(await has())) return answer(true, { tone: 'muted', title: 'Not connected yet', text: 'There is no key to remove.' }, { connected: false });
            live.dialog = 'remove';
            return { ok: true, said: 'Remove the RunPod key? This app could no longer see, start or stop your pods.' };
          }
          const r = await o.service.key.remove();
          live.dialog = null;
          if (!r.ok) { log(`runpod connect: key not removed (${r.code})`); return answer(false, failNote(r.code, r.message, undefined, 'save'), { code: r.code, connected: (await has()) === true }); }
          log('runpod connect: key removed');
          return answer(true, { tone: 'muted', title: 'Key removed', text: 'RunPod is not connected any more. Pods already running keep running on RunPod until you stop them there.' }, { connected: false });
        }
        case 'connect.limit': {
          if (!o.service.guard) return answer(false, { tone: 'danger', title: 'Not available', text: 'The limit cannot be set from here.' }, { code: 'not_available' });
          const v = Number(args.value ?? args.limit);
          const r = await o.service.guard.setLimit(v);
          if (!r.ok) return answer(false, { tone: 'warning', title: 'Limit not set', text: scrub(r.message) }, { code: r.code });
          log(`runpod connect: limit ${usd(r.data.limit)} an hour`);
          return answer(true, { tone: 'success', title: 'Limit set', text: `The most per hour is now ${usd(r.data.limit)}. A pod over it is refused.` });
        }
        default: return { ok: false, code: 'not_available', said: 'That is not something the Connect screen does.' };
      }
    } catch (e) {
      // the services answer plain results and never throw; this is a last guard, and says nothing it was given
      log(`runpod connect: ${name} failed`, typed);
      return answer(false, { tone: 'danger', title: 'Not done', text: scrub(String((e as Error)?.message ?? e), typed) || 'Something went wrong. Try again.' }, { code: 'failed' });
    }
  }

  function heard(words: string): { command: string; args: Rec } | null {
    const w = norm(words);
    if (!w) return null;
    if (live.dialog === 'remove' && /^(yes|yes remove it|remove it|remove the key)$/.test(w)) return { command: full('connect.remove'), args: { yes: true } };
    for (const c of CONNECT_COMMANDS) if ((c.voice as readonly string[]).some((p) => norm(p) === w)) return { command: full(c.name), args: {} };
    const m = /^(?:set )?(?:the )?(?:runpod )?(?:most per hour|limit|hourly limit)(?: to)? \$?(\d+(?:\.\d+)?)(?: dollars?)?(?: an hour)?$/.exec(w.replace(/ (\d+) (\d+)/, ' $1.$2'));
    if (m) return { command: full('connect.limit'), args: { value: Number(m[1]) } };
    return null;
  }

  return Object.freeze({
    screen, run, heard,
    commands: Object.freeze(CONNECT_COMMANDS.map((c) => Object.freeze({ id: full(c.name), label: c.label, hint: c.hint, voice: c.voice }))),
  });
}

