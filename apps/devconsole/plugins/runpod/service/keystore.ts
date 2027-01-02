/**
 * The RunPod key, kept in axHub's secret store and nowhere else.
 *
 * Where it lives: the plugin's own `secret` setting (default key `apiKey`) in its settings on axHub's Postgres. The
 * loader never shows a `secret` setting's value (the settings list answers it empty, with `set: true`), so the one
 * place the key is read back is `keyGetter()` below, handed to the RunPod client, which puts it in the
 * Authorization header of one call and drops it.
 *
 * What the Connect screen calls: put, test, replace, remove and has. None of them answers the key, and no message,
 * error or log line holds it (everything said is passed through `scrub`).
 */
import { createRunpodClient, fail, scrub, type FetchLike, type RunpodClient, type RunpodResult } from './client';

/** The setting the key is kept under (a `secret` setting in the plugin's manifest). */
export const KEY_SETTING = 'apiKey';

/** Where the key is kept: axHub's secret store, reached through the plugin's settings. */
export interface KeyVault {
  read(): Promise<string>;
  write(value: string): Promise<void>;
  clear(): Promise<void>;
}

/** The part of a plugin's settings (PluginSettings) the vault uses. */
export interface SettingsLike {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<unknown>;
  reset(key?: string): Promise<void>;
}

/** The vault over the plugin's settings on axHub: the key is its `secret` setting. */
export function vaultFromSettings(settings: SettingsLike, key = KEY_SETTING): KeyVault {
  return Object.freeze({
    read: async () => { const v = await settings.get(key); return typeof v === 'string' ? v : ''; },
    write: async (value: string) => { await settings.set(key, value); },
    clear: async () => { await settings.reset(key); },
  });
}

export interface KeyState { has: boolean }
export interface KeyTest { works: boolean; said: string }

export interface RunpodKeyStore {
  /** is there a key (never the key itself) */
  has(): Promise<RunpodResult<KeyState>>;
  /** keep a first key, once RunPod has taken it */
  put(key: string): Promise<RunpodResult<KeyTest>>;
  /** try the kept key on RunPod */
  test(): Promise<RunpodResult<KeyTest>>;
  /** put a new key in place of the kept one, once RunPod has taken it */
  replace(key: string): Promise<RunpodResult<KeyTest>>;
  /** take the key away */
  remove(): Promise<RunpodResult<KeyState>>;
  /** the key for one call, for the RunPod client only (see guard.ts). Not for anything that answers or logs. */
  keyGetter(): () => Promise<string>;
}

export interface KeyStoreOptions {
  vault: KeyVault;
  fetch?: FetchLike;
  base?: string;
  timeoutMs?: number;
  log?: (line: string) => void;
}

const KEY_RE = /^[A-Za-z0-9_\-.]{16,200}$/;

export function createKeyStore(o: KeyStoreOptions): RunpodKeyStore {
  const log = (line: string, key?: string) => { try { o.log?.(scrub(line, key)); } catch { /* never stops a call */ } };
  const clientFor = (key: () => Promise<string> | string): RunpodClient =>
    createRunpodClient({ key, fetch: o.fetch, base: o.base, timeoutMs: o.timeoutMs, log: o.log });
  const stored = async (): Promise<string> => { try { return (await o.vault.read()).trim(); } catch { return ''; } };

  /** A cheap read RunPod answers for any working key: the account's limits. */
  const tryKey = async (key: string): Promise<RunpodResult<KeyTest>> => {
    const r = await clientFor(() => key).limits();
    if (r.ok) return { ok: true, data: { works: true, said: 'RunPod took the key.' } };
    // a key that may not read limits still works for what it is allowed
    if (r.code === 'not_allowed') return { ok: true, data: { works: true, said: 'RunPod took the key, but it cannot read everything. A key with read and write access works best.' } };
    return { ...r, message: scrub(r.message, key) };
  };

  const shapeProblem = (key: unknown) => (typeof key === 'string' && KEY_RE.test(key.trim()) ? null
    : fail('invalid', 'That does not look like a RunPod key. Copy it from RunPod, Settings, API Keys.'));

  const keep = async (key: string, verb: 'kept' | 'replaced'): Promise<RunpodResult<KeyTest>> => {
    const k = key.trim();
    const t = await tryKey(k);
    if (!t.ok) { log(`runpod key not ${verb}: ${t.code}`, k); return t; }
    try { await o.vault.write(k); } catch (e) {
      log(`runpod key not ${verb}: the store refused`, k);
      return fail('failed', scrub(`axHub did not keep the key: ${String((e as Error)?.message ?? e)}`, k));
    }
    log(`runpod key ${verb}`, k);
    return { ok: true, data: { works: true, said: `${t.data.said} It is kept on axHub and will not be shown again.` } };
  };

  return Object.freeze({
    has: async () => ({ ok: true as const, data: { has: (await stored()) !== '' } }),
    put: async (key: string) => {
      const bad = shapeProblem(key); if (bad) return bad;
      if (await stored()) return fail('invalid', 'A RunPod key is already kept. Replace it instead.');
      return keep(key, 'kept');
    },
    test: async () => {
      const k = await stored();
      if (!k) return fail('no_key');
      const t = await tryKey(k);
      log(`runpod key test: ${t.ok ? 'works' : t.code}`, k);
      return t;
    },
    replace: async (key: string) => {
      const bad = shapeProblem(key); if (bad) return bad;
      return keep(key, 'replaced');
    },
    remove: async (): Promise<RunpodResult<KeyState>> => {
      const had = (await stored()) !== '';
      try { await o.vault.clear(); } catch (e) { return fail('failed', `axHub did not remove the key: ${scrub(String((e as Error)?.message ?? e))}`); }
      log(had ? 'runpod key removed' : 'runpod key remove: there was none');
      return { ok: true, data: { has: false } };
    },
    keyGetter: () => stored,
  });
}
