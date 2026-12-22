/**
 * amberx-plugin-bus@1: how a plugin talks to everything that is not itself (amberx-plugin@1, rule "talk").
 *
 * A plugin never holds another plugin's code or the shell. It holds a bus, which is its `run`, `on` and `emit`:
 *
 *   run    a registered command, by its full id (`<owner>.<command>`). It always answers and never throws: a command
 *          of a plugin that is not there answers `not_available`, and a command that fails answers `failed`.
 *   on     an event, by its full name (`<owner>.<event>`). A listener that throws troubles nobody else. Listening to
 *          a plugin that is not there is allowed and simply hears nothing.
 *   emit   one of its own events. The shell names it `<plugin id>.<event>`. Once the manifest names the plugin's
 *          events, it may emit only those.
 *
 * Only data crosses the bus: what a command is given, what it answers and what an event carries are copied as plain
 * data (text, numbers, on/off, lists and plain objects of those). A function, a class instance or anything else a
 * plugin could be reached through is refused on the way out and dropped on the way in, so two plugins never share
 * an object, and one can never call into the other's code.
 *
 * When its plugin is turned off the bus closes: every listener goes, `run` answers `not_available`, `on` and `emit`
 * do nothing. Code that kept a closed bus can do nothing with it.
 *
 * Pure: no DOM, no React, no storage. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { ShellError, shellFailure, type ShellContext, type ShellResult } from './amberx-shell';
import { SETTINGS_COMMANDS, isLocalId, isPluginId } from './amberx-plugin-contract';

export const BUS_FRAME = 'amberx-plugin-bus@1';
/** How deep data on the bus may nest. Deeper is not a message. */
export const BUS_DEPTH = 32;

/** A command or event by its full name: `<owner>.<name>`, lower case letters, digits, dots and dashes. */
const FULL_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/;
export const isFullName = (v: unknown): v is string => typeof v === 'string' && FULL_RE.test(v);

export interface PluginBus {
  readonly frame: typeof BUS_FRAME;
  /** the plugin it belongs to */
  readonly id: string;
  run(command: string, args?: Record<string, unknown>): Promise<ShellResult>;
  on(event: string, fn: (data: unknown) => void): () => void;
  emit(event: string, data?: unknown): void;
  /** false once its plugin was turned off */
  isOpen(): boolean;
  /** the events it listens to now */
  listening(): string[];
  /** remove every listener and stop answering; called by the loader when the plugin leaves */
  close(): void;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * A copy of `value` as plain data. Strict (the way out): what is not data is refused, with where it sits. Not strict
 * (the way in): what is not data is left out. Pure.
 */
export function plainData(value: unknown, o: { strict?: boolean; what?: string } = {}): unknown {
  const strict = o.strict !== false;
  const refuse = (path: string, why: string): never => { throw new ShellError('invalid', `${o.what ?? 'data'}${path ? ` (${path})` : ''} ${why}; only plain data crosses between plugins`); };
  const DROP = Symbol('drop');
  const copy = (v: unknown, path: string, depth: number, seen: Set<object>): unknown => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : strict ? refuse(path, 'is not a finite number') : DROP;
    if (v === undefined) return DROP;
    if (typeof v !== 'object') return strict ? refuse(path, `is a ${typeof v}`) : DROP;
    if (depth >= BUS_DEPTH) return strict ? refuse(path, 'nests too deep') : DROP;
    if (seen.has(v)) return strict ? refuse(path, 'holds itself') : DROP;
    if (!Array.isArray(v) && !isPlainObject(v)) return strict ? refuse(path, 'is not a plain object') : DROP;
    seen.add(v);
    let out: unknown;
    if (Array.isArray(v)) {
      out = v.map((x, i) => { const c = copy(x, `${path}[${i}]`, depth + 1, seen); return c === DROP ? null : c; });
    } else {
      const obj: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) { const c = copy(x, path ? `${path}.${k}` : k, depth + 1, seen); if (c !== DROP) obj[k] = c; }
      out = obj;
    }
    seen.delete(v);
    return out;
  };
  const c = copy(value, '', 0, new Set());
  return c === DROP ? undefined : c;
}

/**
 * One plugin's bus over what the shell gave it. `events` is the list of event ids its manifest names; with none
 * named (undefined) any well-formed event of its own may be emitted.
 */
export function createPluginBus(o: { id: string; shell: Pick<ShellContext, 'run' | 'on' | 'emit'>; events?: readonly string[] }): PluginBus {
  if (!isPluginId(o.id)) throw new ShellError('invalid', `"${String(o.id)}" is not a plugin id`);
  const { id, shell } = o;
  const named = o.events ? new Set(o.events) : null;
  const heard = new Map<() => void, string>();
  let open = true;

  async function run(command: string, args?: Record<string, unknown>): Promise<ShellResult> {
    const name = typeof command === 'string' ? command : String(command);
    if (!open) return shellFailure('not_available', `"${id}" is turned off and runs nothing`, name);
    if (!isFullName(command)) return shellFailure('invalid', `"${name}" is not a command: a command is named <owner>.<command>`, name);
    let given: Record<string, unknown>;
    try {
      const c = plainData(args ?? {}, { what: `what "${name}" is given` });
      if (!isPlainObject(c)) throw new ShellError('invalid', `what "${name}" is given is an object`);
      given = c;
    } catch (e) { return shellFailure('invalid', e instanceof Error ? e.message : String(e), name); }
    let r: ShellResult;
    try { r = await shell.run(command, given); } catch (e) { return shellFailure('failed', e instanceof Error ? e.message : String(e), name); }
    if (!r || typeof r !== 'object') return shellFailure('failed', `"${name}" answered nothing`, name);
    // the answer is data too: nothing of the other side's code comes back with it
    return plainData(r, { strict: false }) as ShellResult;
  }

  function on(event: string, fn: (data: unknown) => void): () => void {
    if (!isFullName(event)) throw new ShellError('invalid', `"${String(event)}" is not an event: an event is named <owner>.<event>`);
    if (typeof fn !== 'function') throw new ShellError('invalid', `listening to "${event}" needs something to call`);
    if (!open) return () => undefined;
    const off = shell.on(event, (data) => {
      if (!open) return;
      try { fn(plainData(data, { strict: false })); } catch { /* a listener's own trouble */ }
    });
    const stop = () => { if (heard.delete(stop)) off(); };
    heard.set(stop, event);
    return stop;
  }

  function emit(event: string, data?: unknown): void {
    if (!isLocalId(event)) throw new ShellError('invalid', `"${String(event)}" is not an event id: lower case letters, digits, dots and dashes`);
    if (event === SETTINGS_COMMANDS.show || event.startsWith(`${SETTINGS_COMMANDS.show}.`)) throw new ShellError('invalid', `"${event}": "${SETTINGS_COMMANDS.show}" events are the shell's to send`);
    if (named && !named.has(event)) throw new ShellError('invalid', `"${id}" has no event "${event}" in its manifest`);
    const carried = plainData(data, { what: `what "${id}.${event}" carries` });
    if (!open) return;
    shell.emit(event, carried);
  }

  return Object.freeze({
    frame: BUS_FRAME,
    id,
    run, on, emit,
    isOpen: () => open,
    listening: () => [...new Set(heard.values())].sort(),
    close: () => {
      open = false;
      for (const stop of [...heard.keys()]) stop();
    },
  });
}
