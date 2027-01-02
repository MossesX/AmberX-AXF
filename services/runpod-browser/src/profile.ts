/**
 * The sign-in of one person, kept in an encrypted profile for that person only (RunPod app, browser service walls).
 *
 * While a browser runs, Chromium needs its profile as plain files: that copy lives under the profile root, which is
 * a tmpfs (memory) in the container, one folder per person, mode 0700, and nothing else reads it. When the browser
 * ends (stop, sleep, the watchdog, a crash, the service's own stop), the profile is sealed: its sign-in files
 * (cookies, local storage, IndexedDB, preferences; never the caches) are packed, compressed and encrypted, and the
 * plain folder is wiped. The next start opens the sealed copy into a fresh folder.
 *
 *   key       the master key comes from axHub's secret store through the Dev Console's host (`keyFromHost`: asked
 *             over the internal network with the shared secret, held in memory only, never written anywhere). No
 *             key = the sign-in is not kept (the session still runs; the plain folder goes on stop).
 *   sealing   AES-256-GCM. Each seal takes a fresh salt and IV; the key for it is HKDF-SHA256 of the master key with
 *             the person in it, and the person is the additional data too, so one person's sealed profile opens for
 *             that person only, and any change to the file is found (it is then not opened, never half-used).
 *   vault     where the sealed profiles are kept: `hostVault(url, secret)`, on axHub through the Dev Console's
 *             host (asked over the internal network with the shared secret, like the key). The vault holds only
 *             ciphertext; nothing is written in the browser's container. No vault = the sign-in is not kept.
 *   forget    Sign out and forget: the plain folder and the sealed copy are both removed; nothing of the sign-in is
 *             left.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { profileDirOf, removeProfile } from './browser';

const MAGIC = Buffer.from('AXFBP1');
const PACK_MAGIC = Buffer.from('AXFPK1\n');
const INFO = 'axf-browser-profile:v1:';
/** Most plain bytes one profile may hold (a sign-in is a few MB; a bigger one is not kept). */
export const MAX_PROFILE_BYTES = 128 * 1024 * 1024;

/** The master key, or null when there is none. */
export type KeySource = () => Promise<Buffer | null>;

/** A key given in memory (tests, and a host that hands the key over in process). */
export function keyFromValue(key: Buffer | string | null): KeySource {
  const k = key === null ? null : Buffer.isBuffer(key) ? key : Buffer.from(key, 'base64');
  return async () => (k && k.length >= 32 ? k : null);
}

/**
 * The key from axHub's secret store, through the Dev Console's host: `GET <url>` with the shared secret answers
 * `{ key: <base64, at least 32 bytes> }`. Asked once and held in memory; asked again after a failure (not more than
 * once a minute), never written to a file, never logged.
 */
export function keyFromHost(url: string, secret: string, fetchImpl: typeof fetch = fetch): KeySource {
  let held: Buffer | null = null;
  let lastTry = 0;
  let asking: Promise<Buffer | null> | null = null;
  return async () => {
    if (held) return held;
    if (!url || !secret) return null;
    if (asking) return asking;
    if (Date.now() - lastTry < 60_000 && lastTry) return null;
    lastTry = Date.now();
    asking = (async () => {
      try {
        const r = await fetchImpl(url, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(5000) });
        if (!r.ok) return null;
        const body = (await r.json()) as { key?: string };
        const k = Buffer.from(String(body?.key ?? ''), 'base64');
        if (k.length < 32) return null;
        held = k;
        return k;
      } catch { return null; } finally { asking = null; }
    })();
    return asking;
  };
}

// ---- sealing ------------------------------------------------------------------------------------------------------

function personKey(master: Buffer, person: string, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', master, salt, Buffer.from(INFO + person, 'utf8'), 32));
}

/** Encrypts one person's packed profile: MAGIC | salt 16 | iv 12 | tag 16 | ciphertext. */
export function seal(master: Buffer, person: string, plain: Buffer): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', personKey(master, person, salt), iv);
  c.setAAD(Buffer.from(INFO + person, 'utf8'));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}

/** Decrypts a sealed profile for that person; null for a wrong key, another person or any change to it. */
export function unseal(master: Buffer, person: string, blob: Buffer): Buffer | null {
  try {
    if (blob.length < MAGIC.length + 44 || !blob.subarray(0, MAGIC.length).equals(MAGIC)) return null;
    let at = MAGIC.length;
    const salt = blob.subarray(at, (at += 16));
    const iv = blob.subarray(at, (at += 12));
    const tag = blob.subarray(at, (at += 16));
    const d = createDecipheriv('aes-256-gcm', personKey(master, person, salt), iv);
    d.setAAD(Buffer.from(INFO + person, 'utf8'));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(blob.subarray(at)), d.final()]);
  } catch { return null; }
}

// ---- packing: the sign-in files only ----------------------------------------------------------------------------------

/** Folders and files of a Chromium profile that are not the sign-in (caches, crash reports, locks). */
const SKIP = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GrShaderCache',
  'ShaderCache', 'component_crx_cache', 'Crashpad', 'Crash Reports', 'CacheStorage', 'ScriptCache', 'Safe Browsing',
  'BrowserMetrics', 'optimization_guide_model_store', 'segmentation_platform', 'Download Service', 'blob_storage',
  'SingletonLock', 'SingletonSocket', 'SingletonCookie', 'RunningChromeVersion',
]);

function walk(dir: string, root: string, out: string[]) {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names.sort()) {
    if (SKIP.has(n) || n.endsWith('.tmp')) continue;
    const p = join(dir, n);
    let st;
    try { st = lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) walk(p, root, out);
    else if (st.isFile()) out.push(relative(root, p).split(sep).join('/'));
  }
}

/** Packs a profile folder's sign-in files into one gzip buffer; null when it is bigger than `max`. */
export function packDir(dir: string, max = MAX_PROFILE_BYTES): Buffer | null {
  const files: string[] = [];
  walk(dir, dir, files);
  const parts: Buffer[] = [PACK_MAGIC];
  let total = 0;
  for (const f of files) {
    let data: Buffer;
    try { data = readFileSync(join(dir, f)); } catch { continue; }
    total += data.length;
    if (total > max) return null;
    const name = Buffer.from(f, 'utf8');
    const head = Buffer.alloc(10);
    head.writeUInt16BE(name.length, 0);
    head.writeUInt32BE(Math.floor(data.length / 2 ** 32), 2);
    head.writeUInt32BE(data.length >>> 0, 6);
    parts.push(head, name, data);
  }
  return gzipSync(Buffer.concat(parts));
}

/** Unpacks into an empty folder. Every name is checked: nothing lands outside the folder. */
export function unpackTo(packed: Buffer, dir: string): boolean {
  let raw: Buffer;
  try { raw = gunzipSync(packed, { maxOutputLength: MAX_PROFILE_BYTES + 1024 * 1024 }); } catch { return false; }
  if (!raw.subarray(0, PACK_MAGIC.length).equals(PACK_MAGIC)) return false;
  let at = PACK_MAGIC.length;
  while (at < raw.length) {
    if (at + 10 > raw.length) return false;
    const nameLen = raw.readUInt16BE(at);
    const size = raw.readUInt32BE(at + 2) * 2 ** 32 + raw.readUInt32BE(at + 6);
    at += 10;
    const name = raw.subarray(at, at + nameLen).toString('utf8');
    at += nameLen;
    if (at + size > raw.length) return false;
    const norm = posix.normalize(name);
    if (!name || norm !== name || name.startsWith('/') || norm.split('/').includes('..') || name.includes('\0')) return false;
    const target = join(dir, ...norm.split('/'));
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, raw.subarray(at, at + size), { mode: 0o600 }); // axf-data: not data (Chromium's plain working copy on the tmpfs while a browser runs; wiped when it ends)
    at += size;
  }
  return true;
}

// ---- the vault ----------------------------------------------------------------------------------------------------

/** Where sealed profiles are kept (only ciphertext ever reaches it). */
export interface Vault {
  read(id: string): Promise<Buffer | null>;
  write(id: string, blob: Buffer): Promise<void>;
  remove(id: string): Promise<void>;
  has(id: string): Promise<boolean>;
}

/**
 * The vault on axHub: the sealed profiles are kept by the Dev Console's host on axHub (one blob per vault id), asked
 * over the internal network with the shared secret, like the key. `GET <url>/<id>` answers the blob (404 = none),
 * `PUT` stores it whole, `DELETE` removes it. Nothing is written in the browser's container.
 */
export function hostVault(url: string, secret: string, fetchImpl: typeof fetch = fetch): Vault {
  const base = url.replace(/\/+$/, '');
  const at = (id: string) => `${base}/${encodeURIComponent(id)}`;
  const headers = { authorization: `Bearer ${secret}` };
  const ask = (id: string, init: RequestInit = {}) => fetchImpl(at(id), { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) }, signal: AbortSignal.timeout(15_000) });
  return {
    async read(id) {
      const r = await ask(id);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`the vault answered ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    },
    async write(id, blob) {
      const r = await ask(id, { method: 'PUT', body: new Uint8Array(blob), headers: { 'content-type': 'application/octet-stream' } });
      if (!r.ok) throw new Error(`the vault answered ${r.status}`);
    },
    async remove(id) {
      const r = await ask(id, { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw new Error(`the vault answered ${r.status}`);
    },
    async has(id) {
      const r = await ask(id, { method: 'HEAD' });
      if (r.status === 404) return false;
      if (!r.ok) throw new Error(`the vault answered ${r.status}`);
      return true;
    },
  };
}

/** The vault id of a person: a hash, so the vault's file names say nothing about who it is. */
export function vaultId(person: string): string {
  return createHash('sha256').update(`axf-browser-person:${person}`).digest('hex').slice(0, 40);
}

// ---- the profiles of the service ----------------------------------------------------------------------------------

export interface ProfileState {
  /** Whether the sign-in is kept (sealed) when the browser ends. */
  kept: boolean;
  /** Why not, when it is not: `no_key`, `no_vault`, `too_big`, `unreadable` (a sealed copy that did not open). */
  why: string | null;
  /** Whether the last start opened a sealed sign-in. */
  restored: boolean;
}

export interface ProfilesOptions {
  /** The plain profiles while a browser runs (the tmpfs), one folder per person. */
  root: string;
  /** The sealed profiles; none = nothing is kept. */
  vault?: Vault | null;
  /** The master key (axHub's secret store); none = nothing is kept. */
  key?: KeySource;
  maxBytes?: number;
  log?: (line: string) => void;
}

export function createProfiles(o: ProfilesOptions) {
  const vault = o.vault ?? null;
  const key = o.key ?? (async () => null);
  const log = o.log ?? (() => {});
  const states = new Map<string, ProfileState>();
  const stateOf = (person: string): ProfileState => states.get(person) ?? { kept: false, why: vault ? 'no_key' : 'no_vault', restored: false };

  const profiles = {
    /** The person's plain folder while a browser runs. */
    dirFor(person: string): string { return profileDirOf(o.root, person); },

    state(person: string): ProfileState { return { ...stateOf(person) }; },

    /** Opens the person's profile for a browser start: the sealed sign-in, when there is one, into a fresh folder. */
    async open(person: string): Promise<{ dir: string } & ProfileState> {
      const dir = profiles.dirFor(person);
      const master = vault ? await key() : null;
      const st: ProfileState = { kept: !!(vault && master), why: !vault ? 'no_vault' : !master ? 'no_key' : null, restored: false };
      if (vault && master) {
        const blob = await vault.read(vaultId(person)).catch(() => { log('the vault did not answer: starting signed out'); return null; });
        if (blob) {
          // a sealed copy exists: the plain folder is made from it, never from what a crash may have left
          removeProfile(dir);
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          const plain = unseal(master, person, blob);
          if (plain && unpackTo(plain, dir)) st.restored = true;
          else { removeProfile(dir); st.why = 'unreadable'; log('a kept profile did not open (another key, or changed): starting signed out'); }
        }
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { chmodSync(dir, 0o700); } catch { /* ignore */ }
      states.set(person, st);
      return { dir, ...st };
    },

    /**
     * Seals the person's profile after their browser has ended, then wipes the plain folder. With nothing to keep it
     * (no key, no vault) the plain folder stays while the session sleeps, and goes on stop (`wipe`).
     */
    async seal(person: string): Promise<ProfileState> {
      const dir = profiles.dirFor(person);
      const st = stateOf(person);
      const master = vault ? await key() : null;
      if (!vault || !master) { states.set(person, { ...st, kept: false, why: !vault ? 'no_vault' : 'no_key' }); return profiles.state(person); }
      if (!existsSync(dir)) return profiles.state(person);
      const packed = packDir(dir, o.maxBytes ?? MAX_PROFILE_BYTES);
      if (!packed) { states.set(person, { ...st, kept: false, why: 'too_big' }); log('a profile was too big to keep'); removeProfile(dir); return profiles.state(person); }
      await vault.write(vaultId(person), seal(master, person, packed));
      removeProfile(dir);
      states.set(person, { ...st, kept: true, why: null });
      return profiles.state(person);
    },

    /** Removes the plain folder only. */
    wipe(person: string): void { removeProfile(profiles.dirFor(person)); },

    /** Sign out and forget: the plain folder and the sealed copy, both gone. */
    async forget(person: string): Promise<void> {
      removeProfile(profiles.dirFor(person));
      await vault?.remove(vaultId(person));
      states.delete(person);
    },

    /** Whether a sealed sign-in is kept for the person. */
    async hasKept(person: string): Promise<boolean> { return !!vault && (await vault.has(vaultId(person))); },

    /** At start: plain folders a killed service left behind are wiped (the sealed copies are what is kept). */
    sweepPlain(): number {
      let n = 0;
      try { for (const name of readdirSync(o.root)) { removeProfile(join(o.root, name)); n++; } } catch { /* no root yet */ }
      return n;
    },
  };
  return profiles;
}

export type Profiles = ReturnType<typeof createProfiles>;
