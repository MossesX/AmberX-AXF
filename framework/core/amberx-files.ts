/**
 * amberx-files@1: one place for photos, videos and files, for every app and plugin of the AmberX shell.
 *
 * A file is two things, kept apart:
 *
 *   the record   a row in Postgres on axHub, in the owner's own schema (`amberx_files`, amberx-db@1): name, type,
 *                size, checksum, who, when, folder, tags. It is walled off the way the owner's other rows are.
 *   the bytes    on a storage volume of their own on the server, behind the file service (`amberx-files-service.ts`)
 *                on the internal network. Never in Postgres, never in the console's container (it has no volume).
 *
 * `files.of(owner)` is one owner's files and nothing else: put (in pieces that carry on after a lost connection),
 * get, list, delete (to a trash kept 30 days), a preview, and a link that runs out. An app or plugin is handed its
 * own (`ctx.files`) and has no way to name another owner.
 *
 * The wall is held twice. Here: every call is for the owner it was made for. In the service: every request carries an
 * access this file signs for one owner, one user, one file and one kind of use, good for minutes; the service works
 * out where the bytes are from that access alone and refuses a request that names another owner's file. A file's name
 * or folder is words in the record; it is never a path on a disk (the service names bytes by owner, user and id only).
 *
 * Sharing is a grant: `of(a).grant(id, b)` lets `b` read that one file through `of(b).shared(a)`, until
 * `of(a).revoke(id, b)`. Nothing is shared by default.
 *
 * The type of a file is what its content is (`sniffType`), never what its name says. A file that says it is a photo,
 * a video, sound or a PDF and is not is refused. Nothing uploaded is ever sent out as a page or a script: only
 * pictures, video and sound are shown; everything else is a download.
 *
 * Room: every owner has a limit (10 GB until Brett sets another), the server keeps room free (20 GB until he sets
 * another) and an upload that would break either is refused with the reason. A warning is told once when an owner or
 * the whole store passes the level he sets (80 % until he sets another).
 *
 * Whose a file is: a record carries the user id of the person it belongs to, like every row (amberx-db@1), and
 * Postgres shows a person only their own. Everything `of(owner)` does is for whoever is asking. The store's own
 * settings, limits and warnings are the console's. Only the housekeeping (the sweep, the list of bytes with no
 * record, the count of the room each user takes) looks at every user's records, user by user, and never answers
 * them to anybody but the owner.
 *
 * The bytes are a user's too. Every access names the user it was made for (signed, so it cannot be changed to name
 * another), and opens that user's file and nothing else: the service keeps each user's bytes in a place of their
 * own (worked out from the access), and the host hands a link only to the user it was made for. A file id that was
 * guessed, or another user's id that is known, finds no record here and no bytes there.
 *
 * Room by user: `files.mine()` is what the asking user takes, over every app and plugin; `admin.users()` is every
 * user's, the biggest first. Both count what `usage()` counts (files, the trash, uploads under way).
 *
 * Leaving: an uninstall takes the owner's files with it, after the backup its uninstall makes (the records are in
 * that backup; the bytes are set aside for the same 14 days and come back with `db.restore`). Bytes with no record
 * are listed (`admin.orphans`), never silently deleted.
 *
 * Nothing here opens a connection, a file or a credential store: the host hands in the database, the way to the
 * service (`FilesTransport`) and the secret the two share (from the installer's env file, like the wall's).
 *
 * Pure: no DOM, no React, no Node. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DB_CONSOLE_USER, DB_USER_RE, type AmberxDb } from './amberx-db';

export const FILES_FRAME = 'amberx-files@1';
/** The owner that holds the store's own settings (limits, the warning level, the room kept free) and its warnings. */
export const FILES_OWNER = 'shared/files';
/** How long a deleted file stays in the trash. */
export const FILES_TRASH_DAYS = 30;
/** How long the bytes of an uninstalled owner are set aside (the same as its backup in Postgres, amberx-db@1). */
export const FILES_RETIRED_DAYS = 14;
/** An upload that was never finished is removed after this long. */
export const FILES_STALE_UPLOAD_HOURS = 24;
/** The size of one piece of an upload. */
export const FILES_CHUNK_BYTES = 4 * 1024 * 1024;
/** The biggest file the store takes. */
export const FILES_MAX_BYTES = 20 * 1024 * 1024 * 1024;
const GB = 1024 * 1024 * 1024;
export const FILES_DEFAULTS = Object.freeze({ limitBytes: 10 * GB, reserveBytes: 20 * GB, warnAtPercent: 80, userLimitBytes: 2 * GB } as const);
/** How long an access is good for, in seconds. */
export const FILES_ACCESS = Object.freeze({ upload: 60 * 60, link: 5 * 60, linkMax: 7 * 24 * 60 * 60, service: 2 * 60 } as const);
export const FILES_VERSIONS = Object.freeze(['small', 'large'] as const);
export type FileVersion = (typeof FILES_VERSIONS)[number];
/** The longest side of each small version, in pixels. A video's are stills. */
export const FILES_VERSION_SIDE: Readonly<Record<FileVersion, number>> = Object.freeze({ small: 320, large: 1600 });
export const FILES_KINDS = Object.freeze(['image', 'video', 'audio', 'document', 'text', 'other'] as const);
export type FileKind = (typeof FILES_KINDS)[number];
/** The setting a user's own limit is kept under, before the user id. */
const USER_LIMIT_KEY = 'userLimit.';
export const FILES_CODES = Object.freeze(['not_available', 'invalid', 'refused', 'not_found', 'over_limit', 'no_room', 'wrong_type', 'corrupt', 'busy', 'failed'] as const);
export type FilesCode = (typeof FILES_CODES)[number];
/** Where the console's host serves a link (`<base>/<access>`). */
export const FILES_LINK_BASE = '/api/files';

export class AmberxFilesError extends Error {
  code: FilesCode;
  constructor(code: FilesCode, message: string) { super(message); this.name = 'AmberxFilesError'; this.code = code; }
}
const fail = (code: FilesCode, message: string): never => { throw new AmberxFilesError(code, message); };

/* ================================================================== names (words in a record, never a path) */

const OWNER_RE = /^[a-z][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;
const ID_RE = /^[a-z0-9]{20,40}$/;
/* eslint-disable no-control-regex */
const CONTROL_RE = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/g;

export const isFileOwner = (v: unknown): v is string => typeof v === 'string' && v.length <= 60 && OWNER_RE.test(v);
export const isFileId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);
/** A user id as every row carries it (amberx-db@1): an account id, or the console's own. */
export const isFileUser = (v: unknown): v is string => typeof v === 'string' && DB_USER_RE.test(v);
const ownerOf = (v: unknown): string => (isFileOwner(v) ? v : fail('invalid', `"${String(v)}" is not an owner of files (apps/<id> or plugins/<id>)`));
const idOf = (v: unknown): string => (isFileId(v) ? v : fail('invalid', `"${String(v).slice(0, 60)}" is not a file id`));

/**
 * A file's name as it is kept: the last part of what was given, with nothing that cannot be shown. It is a label only;
 * no disk path is ever made from it. Pure.
 */
export function cleanFileName(raw: unknown): string {
  if (typeof raw !== 'string') return fail('invalid', 'a file has a name');
  const last = raw.normalize('NFC').replace(/\\/g, '/').split('/').pop() ?? '';
  const name = last.replace(CONTROL_RE, '').trim();
  if (!name || name === '.' || name === '..') return fail('invalid', 'that is not a file name');
  if (name.length > 255) return fail('invalid', 'a file name is 255 characters at most');
  return name;
}

/** A folder as it is kept: '' or words separated by "/". One that tries to climb (`..`) is refused, not cleaned. Pure. */
export function cleanFolder(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string' || raw.length > 512) return fail('invalid', 'a folder is words separated by "/"');
  const parts = raw.normalize('NFC').split('/');
  if (parts.length > 8) return fail('invalid', 'a folder is 8 deep at most');
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || p.length > 64 || p !== p.trim() || !/^[\p{L}\p{N} _.-]+$/u.test(p)) return fail('invalid', `"${raw.slice(0, 80)}" is not a folder (letters, digits, spaces, dashes and dots, separated by "/")`);
  }
  return parts.join('/');
}

function cleanTags(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 32) return fail('invalid', 'tags are a list of 32 words at most');
  const out = new Set<string>();
  for (const t of raw) {
    const tag = typeof t === 'string' ? t.normalize('NFC').replace(CONTROL_RE, '').trim() : '';
    if (!tag || tag.length > 48) return fail('invalid', 'a tag is 1 to 48 characters');
    out.add(tag);
  }
  return [...out];
}

/** Sizes in plain words. Pure. */
export function sayBytes(n: number): string {
  const v = Math.max(0, Number(n) || 0);
  if (v < 1024) return `${v} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return `${x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)} ${units[i]}`;
}

/* ================================================================== the type is what the content is */

export interface SniffedType { type: string; kind: FileKind; /** content a browser would run or draw as a page if it were sent as what it is */ active: boolean }

const has = (b: Uint8Array, at: number, sig: readonly number[]) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, Math.min(b.length, at + n)));

/** What a file is, from its first bytes (4 KB is enough). Pure. */
export function sniffType(head: Uint8Array): SniffedType {
  const t = (type: string, kind: FileKind, active = false): SniffedType => ({ type, kind, active });
  if (has(head, 0, [0xff, 0xd8, 0xff])) return t('image/jpeg', 'image');
  if (has(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return t('image/png', 'image');
  if (ascii(head, 0, 4) === 'GIF8') return t('image/gif', 'image');
  if (ascii(head, 0, 4) === 'RIFF') {
    const what = ascii(head, 8, 4);
    if (what === 'WEBP') return t('image/webp', 'image');
    if (what === 'WAVE') return t('audio/wav', 'audio');
    if (what === 'AVI ') return t('video/x-msvideo', 'video');
  }
  if (ascii(head, 4, 4) === 'ftyp') {
    const brand = ascii(head, 8, 4).toLowerCase();
    if (['heic', 'heix', 'hevc', 'mif1', 'msf1', 'heim', 'heis'].includes(brand)) return t('image/heic', 'image');
    if (brand === 'avif' || brand === 'avis') return t('image/avif', 'image');
    if (brand.startsWith('qt')) return t('video/quicktime', 'video');
    if (brand.startsWith('m4a') || brand.startsWith('m4b')) return t('audio/mp4', 'audio');
    return t('video/mp4', 'video');
  }
  if (has(head, 0, [0x1a, 0x45, 0xdf, 0xa3])) return ascii(head, 0, 64).includes('webm') ? t('video/webm', 'video') : t('video/x-matroska', 'video');
  if (ascii(head, 0, 4) === 'OggS') return t('audio/ogg', 'audio');
  if (ascii(head, 0, 4) === 'fLaC') return t('audio/flac', 'audio');
  if (ascii(head, 0, 3) === 'ID3' || (head.length > 2 && head[0] === 0xff && (head[1]! & 0xe6) === 0xe2)) return t('audio/mpeg', 'audio');
  if (ascii(head, 0, 5) === '%PDF-') return t('application/pdf', 'document');
  if (has(head, 0, [0x50, 0x4b, 0x03, 0x04])) return t('application/zip', 'other');
  if (has(head, 0, [0x1f, 0x8b])) return t('application/gzip', 'other');
  if (ascii(head, 0, 2) === 'BM' && head.length > 26) return t('image/bmp', 'image');
  // words: valid UTF-8 with no NUL in it
  // (the last character may be cut where the head ends: up to three bytes are left off to find out)
  let text: string | null = null;
  for (let cut = 0; cut <= 3 && text === null && cut <= head.length; cut++) {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, head.length - cut)); } catch { text = null; }
  }
  if (text === null) return t('application/octet-stream', 'other');
  if (text.includes('\u0000')) return t('application/octet-stream', 'other');
  const low = text.replace(/^﻿/, '').trimStart().toLowerCase();
  if (/^<svg[\s>]/.test(low) || (low.startsWith('<?xml') && low.includes('<svg'))) return t('image/svg+xml', 'text', true);
  if (/^<!doctype html|^<html[\s>]|<script[\s>]|<iframe[\s>]|<body[\s>]|<head[\s>]/.test(low)) return t('text/html', 'text', true);
  return t('text/plain', 'text');
}

const EXT_KIND: Readonly<Record<string, FileKind>> = Object.freeze({
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image', heic: 'image', heif: 'image', avif: 'image', bmp: 'image',
  mp4: 'video', m4v: 'video', mov: 'video', webm: 'video', mkv: 'video', avi: 'video',
  mp3: 'audio', m4a: 'audio', wav: 'audio', ogg: 'audio', flac: 'audio',
  pdf: 'document',
});

/** What a file says it is, by the type it was sent with and by its name's ending: photo, video, sound, PDF, or nothing we check. Pure. */
export function claimedKind(name: string, type?: string): FileKind | null {
  const said = String(type ?? '').toLowerCase().split(';')[0]!.trim();
  if (said.startsWith('image/') && said !== 'image/svg+xml') return 'image';
  if (said.startsWith('video/')) return 'video';
  if (said.startsWith('audio/')) return 'audio';
  if (said === 'application/pdf') return 'document';
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1]?.toLowerCase() ?? '';
  return EXT_KIND[ext] ?? null;
}

/** Why a file is refused for not being what it says, or '' when it is what it says (or says nothing we check). Pure. */
export function typeProblem(name: string, type: string | undefined, is: SniffedType): string {
  const claim = claimedKind(name, type);
  if (!claim) return '';
  if (claim === 'document') return is.type === 'application/pdf' ? '' : `"${name}" says it is a PDF and its content is ${is.type}`;
  // sound is often kept in a video's wrapper (an .m4a, an .ogg): either is fine for the other
  if (claim === is.kind || (claim === 'audio' && is.kind === 'video') || (claim === 'video' && is.kind === 'audio')) return '';
  const word = claim === 'image' ? 'a photo' : claim === 'video' ? 'a video' : 'sound';
  return `"${name}" says it is ${word} and its content is ${is.type}`;
}

/** The type a file is sent out as. Only pictures, video and sound go out as what they are; the rest is a download. Pure. */
export function servedType(is: SniffedType): { type: string; inline: boolean } {
  if (!is.active && (is.kind === 'image' || is.kind === 'video' || is.kind === 'audio')) return { type: is.type, inline: true };
  if (is.type === 'text/plain') return { type: 'text/plain; charset=utf-8', inline: false };
  return { type: 'application/octet-stream', inline: false };
}

/* ================================================================== an access: one owner, one file, one use, minutes */

export const FILES_ACTS = Object.freeze(['put', 'get', 'del', 'adm'] as const);
export type FileAct = (typeof FILES_ACTS)[number];
/** The owner an access for the store itself (space, set aside, bring back) is signed for. No app or plugin can be it. */
export const FILES_ADMIN = '*';
export interface FileAccess {
  /** the owner whose area it opens */
  o: string;
  /** the user whose file it is, and the only one it is for (every access but the store's own names one) */
  u?: string;
  /** the one file ('*' only for the store's own access) */
  f: string;
  a: FileAct;
  /** when it runs out (seconds since 1970) */
  x: number;
  /** put: the size of the whole file */
  n?: number;
  /** get: the name it is saved as when it is a download (words, signed here; the service never makes a path of it) */
  d?: string;
  /** get: who it was made for when that is not the owner (a grant) */
  g?: string;
}
export const FILES_MIN_SECRET = 32;

/* eslint-disable @typescript-eslint/no-explicit-any */
const subtle = (): any => (globalThis as any).crypto?.subtle ?? fail('not_available', 'this runtime cannot sign an access');
const utf8 = (s: string) => new TextEncoder().encode(s);
const b64u = (b: Uint8Array): string => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = (s: string): Uint8Array => { const t = atob(s.replace(/-/g, '+').replace(/_/g, '/')); const b = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i); return b; };
const hmac = async (key: Uint8Array, data: Uint8Array): Promise<Uint8Array> => {
  const k = await subtle().importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', k, data));
};
/** Each owner's accesses are signed with a key of its own, made from the shared secret and the owner. The user is in what is signed. */
const ownerKey = (secret: string, owner: string) => hmac(utf8(secret), utf8(`${FILES_FRAME} ${owner}`));

export async function signAccess(secret: string, access: FileAccess): Promise<string> {
  if (typeof secret !== 'string' || secret.length < FILES_MIN_SECRET) return fail('not_available', 'the file store has no secret to sign an access with');
  const body = b64u(utf8(JSON.stringify(access)));
  return `v1.${body}.${b64u(await hmac(await ownerKey(secret, access.o), utf8(body)))}`;
}

/** The access a token carries, or null: not ours, changed, or run out. `now` in seconds. */
export async function readAccess(secret: string, token: unknown, now: number): Promise<FileAccess | null> {
  if (typeof secret !== 'string' || secret.length < FILES_MIN_SECRET || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !/^[A-Za-z0-9_-]+$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2]!)) return null;
  let a: FileAccess;
  try { a = JSON.parse(new TextDecoder().decode(unb64u(parts[1]!))) as FileAccess; } catch { return null; }
  if (!a || typeof a !== 'object' || typeof a.o !== 'string' || typeof a.f !== 'string' || !(FILES_ACTS as readonly string[]).includes(a.a) || !Number.isFinite(a.x)) return null;
  // a file's access names its user; the store's own names none
  if (a.a === 'adm' ? a.o !== FILES_ADMIN || a.f !== '*' || a.u !== undefined : !isFileOwner(a.o) || !isFileId(a.f) || !isFileUser(a.u)) return null;
  const want = await hmac(await ownerKey(secret, a.o), utf8(parts[1]!));
  const got = unb64u(parts[2]!);
  let diff = want.length ^ got.length;
  for (let i = 0; i < want.length; i++) diff |= want[i]! ^ (got[i] ?? 0);
  if (diff !== 0 || a.x <= now) return null;
  return a;
}

/* ================================================================== the way to the service */

export interface FilesServiceRequest {
  method: 'GET' | 'PUT' | 'POST' | 'DELETE';
  /** `/v1/…`, each part URL-encoded */
  path: string;
  query?: Record<string, string>;
  /** the access (sent as `Authorization: Bearer …`) */
  token?: string;
  /** `bytes=a-b` */
  range?: string;
  /** a piece of a file */
  body?: Uint8Array | AsyncIterable<Uint8Array>;
  json?: unknown;
}
export interface FilesServiceResponse {
  status: number;
  headers: Record<string, string>;
  json?: any;
  body?: AsyncIterable<Uint8Array>;
}
/** How this file asks the service: over HTTP on the internal network (the host), or straight (a test). */
export type FilesTransport = (req: FilesServiceRequest) => Promise<FilesServiceResponse>;
export const servicePath = (...parts: string[]) => `/v1/${parts.map((p) => encodeURIComponent(p)).join('/')}`;

/* ================================================================== types */

export interface FileRecord {
  id: string;
  owner: string;
  name: string;
  folder: string;
  /** what the content is (`sniffType`); '' until the upload is finished */
  type: string;
  kind: FileKind;
  size: number;
  /** SHA-256 of the bytes, in hex */
  checksum: string;
  /** who put it there */
  by: string;
  at: string;
  tags: string[];
  state: 'uploading' | 'ready' | 'trashed';
  /** in the trash since, and when it goes for good */
  trashedAt?: string;
  goesAt?: string;
  /** the small versions that were made (a photo's, or a video's stills) */
  versions: FileVersion[];
  width?: number;
  height?: number;
  /** seconds */
  duration?: number;
}

export interface FileUpload { id: string; /** the access each piece is sent with */ token: string; expires: number; /** bytes the service has */ received: number; size: number; chunk: number }
export interface FileLink { url: string; token: string; expires: number }
/** What an owner's files take up: the asking user's (`of(owner).usage()`), or every user's together (`admin.usage()`, which says how many users). */
export interface FileUsage { users?: number; owner: string; files: number; bytes: number; trashFiles: number; trashBytes: number; uploadingBytes: number; /** everything it takes up */ total: number; limit: number; percent: number }
export interface FilesSettings {
  limitBytes: number; reserveBytes: number; warnAtPercent: number; limits: Record<string, number>;
  /** what one user's files may take over every app and plugin, unless Brett gave that user a limit of their own (`userLimits`, by user id); the console's own files have no such limit */
  userLimitBytes: number; userLimits: Record<string, number>;
}
export interface FilesSpace { free: number; total: number; /** kept free: an upload may not go below it */ reserve: number; used: number; /** set aside after an uninstall */ retired: number; hold: boolean }
export interface FilesWarning { id: string; at: string; owner: string; message: string }
/** The room one user takes, over every app and plugin. `total` is everything: files, the trash and uploads under way. */
export interface FileUserUsage { user: string; files: number; bytes: number; trashFiles: number; trashBytes: number; uploadingBytes: number; total: number; /** where it is, the biggest first */ owners: Array<{ owner: string; total: number }> }
export interface FileOrphan { owner: string; /** whose place on the volume the bytes are in */ user: string; id: string; bytes: number; why: 'no record' | 'the owner is gone' }
export interface FileMissing { owner: string; user: string; id: string; name: string }

export interface FilesPut { name: string; size: number; type?: string; folder?: string; tags?: string[]; by?: string }

export interface OwnerFiles {
  readonly owner: string;
  /** start an upload: the record is made, the room is checked, and an access for the pieces comes back */
  begin(put: FilesPut): Promise<FileUpload>;
  /** carry on after a lost connection: how much arrived, and a fresh access */
  resume(id: string): Promise<FileUpload>;
  /** send one piece from here (a plugin's own code; a page sends its pieces through the host) */
  send(id: string, offset: number, bytes: Uint8Array): Promise<number>;
  /** the upload is whole: the service checks size, checksum and type, makes the small versions, and the record is ready */
  finish(id: string, o?: { checksum?: string }): Promise<FileRecord>;
  /** a small file in one call: begin, send, finish */
  put(put: Omit<FilesPut, 'size'> & { bytes: Uint8Array }): Promise<FileRecord>;
  get(id: string): Promise<FileRecord | null>;
  list(o?: { folder?: string; tag?: string; kind?: FileKind; trash?: boolean }): Promise<FileRecord[]>;
  /** name, folder and tags only: the original is never changed */
  update(id: string, patch: { name?: string; folder?: string; tags?: string[] }): Promise<FileRecord>;
  /** the bytes, or a part of them (a video is played from a part) */
  bytes(id: string, o?: { range?: string; version?: FileVersion }): Promise<{ type: string; status: number; headers: Record<string, string>; body: AsyncIterable<Uint8Array> }>;
  /** a link that runs out (5 minutes unless said, 7 days at most) */
  link(id: string, o?: { seconds?: number; version?: FileVersion; download?: boolean }): Promise<FileLink>;
  /** a link to a small version, or null when the file has none */
  preview(id: string, version?: FileVersion, o?: { seconds?: number }): Promise<FileLink | null>;
  /** to the trash, for 30 days */
  delete(id: string): Promise<FileRecord>;
  /** back out of the trash */
  restore(id: string): Promise<FileRecord>;
  /** gone for good; only a file in the trash */
  purge(id: string): Promise<void>;
  emptyTrash(): Promise<number>;
  /** let another owner read one file, until it is taken back */
  grant(id: string, to: string, by?: string): Promise<void>;
  revoke(id: string, to: string): Promise<void>;
  grants(): Promise<Array<{ file: string; to: string; by: string; at: string }>>;
  /** another owner's files, through what that owner granted this one and nothing else */
  shared(from: string): { get(id: string): Promise<FileRecord>; link(id: string, o?: { seconds?: number; version?: FileVersion }): Promise<FileLink>; bytes(id: string, o?: { range?: string; version?: FileVersion }): ReturnType<OwnerFiles['bytes']> };
  usage(): Promise<FileUsage>;
}

export interface FilesAdmin {
  settings(): Promise<FilesSettings>;
  /** an owner's limit in bytes; null = the default again */
  limit(owner: string, bytes: number | null): Promise<FilesSettings>;
  /** one user's limit in bytes over every app and plugin; null = the default for users again */
  userLimit(user: string, bytes: number | null): Promise<FilesSettings>;
  set(patch: { limitBytes?: number; reserveBytes?: number; warnAtPercent?: number; userLimitBytes?: number }): Promise<FilesSettings>;
  space(): Promise<FilesSpace>;
  /** every owner that keeps files, the biggest first: what all its users take together */
  usage(): Promise<FileUsage[]>;
  /** the room each user takes over every owner, the biggest first */
  users(): Promise<FileUserUsage[]>;
  /** bytes nobody has a record of, and records whose bytes are not there: listed, never removed here */
  orphans(): Promise<{ orphans: FileOrphan[]; missing: FileMissing[] }>;
  /** remove one listed orphan's bytes, by name (the user it is listed under; the console's when none is said) */
  removeOrphan(owner: string, id: string, user?: string): Promise<void>;
  warnings(): Promise<FilesWarning[]>;
  clearWarnings(): Promise<void>;
  /** what time takes away: trash past 30 days, uploads never finished, bytes set aside past 14 days; and the warnings due */
  sweep(): Promise<{ purged: number; stale: number; retired: number; expired: number; warned: number }>;
}

export interface AmberxFiles {
  readonly frame: typeof FILES_FRAME;
  of(owner: string): OwnerFiles;
  readonly admin: FilesAdmin;
  /** the room the asking user takes, over every app and plugin */
  mine(): Promise<FileUserUsage>;
  /** the access a link carries, checked the way the service checks it (the host's relay refuses early with it) */
  access(token: unknown): Promise<FileAccess | null>;
  /** stop taking part in uninstalls and restores */
  dispose(): void;
}

export interface FilesOptions {
  db: AmberxDb;
  service: FilesTransport;
  /** shared with the service; from the installer's env file, never from code */
  secret: string;
  /** milliseconds since 1970 */
  now?: () => number;
  /** told once when an owner or the store passes the warning level */
  warn?: (w: FilesWarning) => void;
  linkBase?: string;
  /**
   * The owners that share one limit: an app and its plugins (the app first). None given = every owner has its own.
   * The limit Brett sets for an app is the family's; each member's files stay walled off from the others'.
   */
  family?: (owner: string) => string[];
}

/* ================================================================== the store */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : typeof v === 'string' && v ? new Date(v).toISOString() : '');
const keyOf = (owner: string) => owner.replace(/\//g, '.');

function newId(): string {
  const bytes = new Uint8Array(26);
  (globalThis as any).crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36];
  return s;
}

export function createAmberxFiles(o: FilesOptions): AmberxFiles {
  const { db, service, secret } = o;
  if (!db || typeof db.files?.read !== 'function') throw new AmberxFilesError('not_available', 'the file store needs Postgres on axHub for its records');
  if (typeof service !== 'function') throw new AmberxFilesError('not_available', 'the file store needs the file service for the bytes');
  if (typeof secret !== 'string' || secret.length < FILES_MIN_SECRET) throw new AmberxFilesError('not_available', 'the file store has no secret to sign an access with');
  const nowMs = o.now ?? (() => Date.now());
  const nowS = () => Math.floor(nowMs() / 1000);
  const base = (o.linkBase ?? FILES_LINK_BASE).replace(/\/+$/, '');

  /* ---------------- the service ---------------- */

  const said = (r: FilesServiceResponse): string => (isObj(r.json) && typeof r.json.message === 'string' ? r.json.message : `the file service answered ${r.status}`);
  const codeOf = (r: FilesServiceResponse): FilesCode => {
    const c = isObj(r.json) ? String(r.json.code ?? '') : '';
    return (FILES_CODES as readonly string[]).includes(c) ? (c as FilesCode) : r.status === 404 ? 'not_found' : r.status === 403 || r.status === 401 ? 'refused' : r.status === 423 ? 'busy' : r.status === 507 ? 'no_room' : 'failed';
  };
  const ask = async (req: FilesServiceRequest, okToo: number[] = []): Promise<FilesServiceResponse> => {
    let r: FilesServiceResponse;
    try { r = await service(req); } catch (e) { return fail('not_available', `the file service did not answer: ${e instanceof Error ? e.message : String(e)}`); }
    if ((r.status >= 200 && r.status < 300) || okToo.includes(r.status)) return r;
    return fail(codeOf(r), said(r));
  };
  /** who is asking, as the access names them; nobody asking gets no access */
  const userOf = (via: AmberxDb): string => { let u: unknown; try { u = via.user(); } catch { u = null; } return isFileUser(u) ? u : fail('refused', 'nobody is asking, so there is no file to open'); };
  /** an access to one file of one owner, for the user `via` reads and saves for (who is asking, unless the housekeeping names one) */
  const access = (owner: string, f: string, a: Exclude<FileAct, 'adm'>, seconds: number, more: Partial<FileAccess> = {}, via: AmberxDb = db) => signAccess(secret, { o: owner, u: userOf(via), f, a, x: nowS() + seconds, ...more });
  const adminAccess = () => signAccess(secret, { o: FILES_ADMIN, f: '*', a: 'adm', x: nowS() + FILES_ACCESS.service });
  const adminAsk = async (method: FilesServiceRequest['method'], path: string, json?: unknown) =>
    ask({ method, path, token: await adminAccess(), ...(json !== undefined ? { json } : {}) });

  /* ---------------- records ---------------- */

  const recordOf = (owner: string, r: Record<string, unknown>): FileRecord => {
    const meta = isObj(r.meta) ? r.meta : {};
    const trashedAt = iso(r.trashed_at);
    return {
      id: String(r.id), owner, name: String(r.name), folder: String(r.folder ?? ''), type: String(r.mime ?? ''), kind: ((FILES_KINDS as readonly string[]).includes(String(r.kind)) ? r.kind : 'other') as FileKind,
      size: Number(r.size) || 0, checksum: String(r.sha256 ?? ''), by: String(r.who ?? ''), at: iso(r.created_at), tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
      state: r.state === 'ready' || r.state === 'trashed' ? r.state : 'uploading',
      ...(r.state === 'trashed' && trashedAt ? { trashedAt, goesAt: new Date(Date.parse(trashedAt) + FILES_TRASH_DAYS * 86_400_000).toISOString() } : {}),
      versions: (Array.isArray(meta.versions) ? meta.versions : []).filter((v): v is FileVersion => (FILES_VERSIONS as readonly unknown[]).includes(v)),
      ...(Number(meta.width) > 0 ? { width: Number(meta.width) } : {}), ...(Number(meta.height) > 0 ? { height: Number(meta.height) } : {}), ...(Number(meta.duration) > 0 ? { duration: Number(meta.duration) } : {}),
    };
  };
  const rowOf = (f: FileRecord, extra: Record<string, unknown> = {}): string => JSON.stringify({
    id: f.id, name: f.name, folder: f.folder, mime: f.type, kind: f.kind, size: f.size, sha256: f.checksum, who: f.by, tags: f.tags, state: f.state,
    meta: { versions: f.versions, ...(f.width ? { width: f.width } : {}), ...(f.height ? { height: f.height } : {}), ...(f.duration ? { duration: f.duration } : {}), ...extra },
    created_at: f.at, trashed_at: f.trashedAt ?? null,
  });
  const dbFail = (e: unknown): never => fail((e as { code?: string })?.code === 'not_available' ? 'not_available' : 'failed', `the file's record could not be read or saved: ${e instanceof Error ? e.message : String(e)}`);
  // `via` is whose records: the asking user's (the default), or one named user's for the store's own housekeeping
  const readRow = async (owner: string, id: string, via: AmberxDb = db): Promise<Record<string, unknown> | null> => { try { return (await via.files.read(owner, 'fileGet', [id]))[0] ?? null; } catch (e) { return dbFail(e); } };
  const save = async (f: FileRecord, extra?: Record<string, unknown>, via: AmberxDb = db): Promise<void> => { try { await via.files.write(f.owner, 'filePut', [rowOf(f, extra), '']); } catch (e) { dbFail(e); } };
  const drop = async (owner: string, id: string, via: AmberxDb = db): Promise<void> => { try { await via.files.read(owner, 'fileDelete', [id]); } catch (e) { dbFail(e); } };
  const all = async (owner: string, via: AmberxDb = db): Promise<FileRecord[]> => { try { return (await via.files.read(owner, 'filesAll', [])).map((r) => recordOf(owner, r)); } catch (e) { return dbFail(e); } };
  /** the store's own rows (settings, limits, warnings) are the console's, whoever is asking */
  const house = db.for(DB_CONSOLE_USER);
  /** every user's records of an owner, user by user: for the housekeeping only */
  const everyUser = async (owner: string): Promise<AmberxDb[]> => (await db.users(owner)).map((u) => db.for(u));
  const must = async (owner: string, id: string): Promise<FileRecord> => {
    const r = await readRow(owner, idOf(id));
    // a file that is being removed for good is as gone as one that is
    if (!r || (isObj(r.meta) && r.meta.gone === true)) return fail('not_found', 'there is no such file here');
    return recordOf(owner, r);
  };

  /* ---------------- settings, room and warnings ---------------- */

  const conf = house.settings(FILES_OWNER);
  const num = (v: unknown, fallback: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.floor(v) : fallback);
  const settings = async (): Promise<FilesSettings> => {
    let saved: Record<string, unknown> = {};
    try { saved = await conf.all(); } catch (e) { dbFail(e); }
    const limits: Record<string, number> = {};
    for (const [k, v] of Object.entries(saved)) if (k.startsWith('limit.') && typeof v === 'number' && v >= 0) limits[k.slice(6)] = Math.floor(v);
    const userLimits: Record<string, number> = {};
    for (const [k, v] of Object.entries(saved)) if (k.startsWith(USER_LIMIT_KEY) && typeof v === 'number' && v >= 0) userLimits[k.slice(USER_LIMIT_KEY.length)] = Math.floor(v);
    return {
      userLimitBytes: num(saved.userLimitBytes, FILES_DEFAULTS.userLimitBytes, 0, Number.MAX_SAFE_INTEGER), userLimits,
      limitBytes: num(saved.limitBytes, FILES_DEFAULTS.limitBytes, 0, Number.MAX_SAFE_INTEGER), reserveBytes: num(saved.reserveBytes, FILES_DEFAULTS.reserveBytes, 0, Number.MAX_SAFE_INTEGER),
      warnAtPercent: num(saved.warnAtPercent, FILES_DEFAULTS.warnAtPercent, 1, 100), limits,
    };
  };
  /** the owners one limit covers (an app and its plugins), the one the limit is kept under first */
  const familyOf = (owner: string): string[] => {
    let fam: string[] = [];
    try { fam = (o.family?.(owner) ?? []).filter(isFileOwner); } catch { fam = []; }
    return fam.includes(owner) ? [...new Set(fam)] : [owner];
  };
  const limitOf = (s: FilesSettings, owner: string) => s.limits[keyOf(familyOf(owner)[0]!)] ?? s.limitBytes;

  /** what one user's files of one owner take up (the asking user's unless `via` names another) */
  const usageOf = async (owner: string, s: FilesSettings, via: AmberxDb = db): Promise<FileUsage> => {
    let rows: Array<Record<string, unknown>> = [];
    try { rows = await via.files.read(owner, 'fileUsage', []); } catch (e) { dbFail(e); }
    const u: FileUsage = { owner, files: 0, bytes: 0, trashFiles: 0, trashBytes: 0, uploadingBytes: 0, total: 0, limit: limitOf(s, owner), percent: 0 };
    for (const r of rows) {
      const files = Number(r.files) || 0;
      const bytes = Number(r.bytes) || 0;
      if (r.state === 'ready') { u.files = files; u.bytes = bytes; } else if (r.state === 'trashed') { u.trashFiles = files; u.trashBytes = bytes; } else u.uploadingBytes = bytes;
    }
    u.total = u.bytes + u.trashBytes + u.uploadingBytes;
    u.percent = u.limit > 0 ? Math.round((u.total / u.limit) * 100) : u.total > 0 ? 100 : 0;
    return u;
  };
  /** the room users take, counted from their records: one user's (`only`), or every user's */
  const userUse = async (only?: string): Promise<FileUserUsage[]> => {
    const s = await settings();
    const by = new Map<string, FileUserUsage>();
    for (const owner of await fileOwners()) {
      let users: string[] = [];
      try { users = only === undefined ? await db.users(owner) : [only]; } catch (e) { dbFail(e); }
      for (const user of users) {
        const u = await usageOf(owner, s, db.for(user));
        if (u.total <= 0) continue;
        const sum = by.get(user) ?? { user, files: 0, bytes: 0, trashFiles: 0, trashBytes: 0, uploadingBytes: 0, total: 0, owners: [] };
        sum.files += u.files; sum.bytes += u.bytes; sum.trashFiles += u.trashFiles; sum.trashBytes += u.trashBytes; sum.uploadingBytes += u.uploadingBytes; sum.total += u.total;
        sum.owners.push({ owner, total: u.total });
        by.set(user, sum);
      }
    }
    for (const sum of by.values()) sum.owners.sort((a, b) => b.total - a.total || a.owner.localeCompare(b.owner));
    return [...by.values()].sort((a, b) => b.total - a.total || a.user.localeCompare(b.user));
  };
  /** what an owner's whole family takes up, against the one limit they share */
  const familyUse = async (owner: string, s: FilesSettings): Promise<{ head: string; total: number; trash: number; limit: number; percent: number }> => {
    const fam = familyOf(owner);
    let total = 0;
    let trash = 0;
    for (const m of fam) { const u = await usageOf(m, s); total += u.total; trash += u.trashBytes; }
    const limit = limitOf(s, owner);
    return { head: fam[0]!, total, trash, limit, percent: limit > 0 ? Math.round((total / limit) * 100) : total > 0 ? 100 : 0 };
  };

  const space = async (s?: FilesSettings): Promise<FilesSpace> => {
    const r = (await adminAsk('GET', servicePath('admin', 'space'))).json ?? {};
    const sum = (list: unknown) => (Array.isArray(list) ? list.reduce((n: number, x: any) => n + (Number(x?.bytes) || 0), 0) : 0);
    return { free: Number(r.free) || 0, total: Number(r.total) || 0, reserve: (s ?? await settings()).reserveBytes, used: sum(r.areas), retired: sum(r.retired), hold: r.hold === true };
  };

  const warnings = house.table(FILES_OWNER, 'warnings');
  /** Tell once when a level is passed; forget it when use is back under, so the next time is told again. */
  const warnAt = async (key: string, owner: string, over: boolean, message: string): Promise<boolean> => {
    const flag = `warned.${key}`;
    const was = (await conf.get(flag, false)) === true;
    if (over && !was) {
      const w: FilesWarning = { id: `w${nowMs().toString(36)}${newId().slice(0, 6)}`, at: new Date(nowMs()).toISOString(), owner, message };
      await conf.set(flag, true);
      await warnings.put(w.id, w);
      try { o.warn?.(w); } catch { /* the one that listens failed; the warning is saved all the same */ }
      return true;
    }
    if (!over && was) await conf.delete(flag);
    return false;
  };
  const checkWarnings = async (owners: string[]): Promise<number> => {
    let told = 0;
    try {
      const s = await settings();
      for (const owner of new Set(owners.map((x) => familyOf(x)[0]!))) {
        const u = await familyUse(owner, s);
        if (await warnAt(keyOf(owner), owner, u.limit > 0 && u.percent >= s.warnAtPercent, `${owner} uses ${sayBytes(u.total)} of its ${sayBytes(u.limit)} for files (${u.percent} %; the warning is at ${s.warnAtPercent} %).`)) told++;
      }
      const sp = await space(s);
      // the room the store may take: what it uses now and what is free above the room kept free
      const room = sp.used + sp.retired + Math.max(0, sp.free - sp.reserve);
      const pct = room > 0 ? Math.round(((sp.used + sp.retired) / room) * 100) : 100;
      if (await warnAt('store', FILES_OWNER, pct >= s.warnAtPercent, `Files take ${sayBytes(sp.used + sp.retired)} and the server has ${sayBytes(sp.free)} free, of which ${sayBytes(sp.reserve)} is kept free (${pct} % of the room for files; the warning is at ${s.warnAtPercent} %).`)) told++;
    } catch { /* a warning that could not be worked out now is worked out by the next sweep */ }
    return told;
  };

  /* ---------------- one owner's files ---------------- */

  const upload = async (f: FileRecord): Promise<FileUpload> => {
    const token = await access(f.owner, f.id, 'put', FILES_ACCESS.upload, { n: f.size });
    const state = await ask({ method: 'GET', path: servicePath('files', f.owner, f.id, 'state'), token });
    return { id: f.id, token, expires: nowS() + FILES_ACCESS.upload, received: Number(state.json?.received) || 0, size: f.size, chunk: FILES_CHUNK_BYTES };
  };
  const linkOf = async (owner: string, f: FileRecord, opts: { seconds?: number; version?: FileVersion; download?: boolean } = {}, grantee?: string): Promise<FileLink> => {
    if (f.state !== 'ready') return fail('not_found', f.state === 'trashed' ? `"${f.name}" is in the trash` : `"${f.name}" is not uploaded yet`);
    if (opts.version !== undefined && !f.versions.includes(opts.version)) return fail('not_found', `"${f.name}" has no ${String(opts.version)} version`);
    const seconds = Math.min(FILES_ACCESS.linkMax, Math.max(10, Math.floor(Number(opts.seconds) || FILES_ACCESS.link)));
    const token = await access(owner, f.id, 'get', seconds, { ...(opts.download ? { d: f.name } : {}), ...(grantee ? { g: grantee } : {}) });
    return { url: `${base}/${token}${opts.version ? `?v=${opts.version}` : ''}`, token, expires: nowS() + seconds };
  };
  const bytesOf = async (owner: string, f: FileRecord, opts: { range?: string; version?: FileVersion } = {}, grantee?: string) => {
    const link = await linkOf(owner, f, { seconds: FILES_ACCESS.service, version: opts.version }, grantee);
    const r = await ask({ method: 'GET', path: servicePath('files', owner, f.id), token: link.token, ...(opts.version ? { query: { v: opts.version } } : {}), ...(opts.range ? { range: opts.range } : {}) });
    return { type: r.headers['content-type'] ?? 'application/octet-stream', status: r.status, headers: r.headers, body: r.body ?? (async function* () { /* nothing */ })() };
  };
  /** Bytes gone for good, then the record. A record marked `gone` is never served, so nothing is ever a record without bytes. */
  const purgeNow = async (f: FileRecord, via: AmberxDb = db): Promise<void> => {
    await save({ ...f, state: 'uploading' }, { gone: true }, via);
    try { await ask({ method: 'DELETE', path: servicePath('files', f.owner, f.id), token: await access(f.owner, f.id, 'del', FILES_ACCESS.service, {}, via) }, [404]); } catch (e) {
      // the service is taking a backup, or away: the file is as it was, and the sweep tries again
      await save(f, undefined, via);
      throw e;
    }
    await drop(f.owner, f.id, via);
  };

  const of = (ownerIn: string): OwnerFiles => {
    const owner = ownerOf(ownerIn);
    if (owner === FILES_OWNER) return fail('invalid', `"${FILES_OWNER}" is the store's own settings, not an owner of files`);

    const begin = async (put: FilesPut): Promise<FileUpload> => {
      if (!isObj(put)) return fail('invalid', 'an upload names the file and its size');
      const name = cleanFileName(put.name);
      const folder = cleanFolder(put.folder);
      const tags = cleanTags(put.tags);
      const size = put.size;
      if (!Number.isInteger(size) || size < 1) return fail('invalid', 'a file has a size in bytes (an empty file is not kept)');
      if (size > FILES_MAX_BYTES) return fail('over_limit', `"${name}" is ${sayBytes(size)}; one file is ${sayBytes(FILES_MAX_BYTES)} at most.`);
      const s = await settings();
      const u = await familyUse(owner, s);
      if (u.total + size > u.limit) {
        return fail('over_limit', `"${name}" (${sayBytes(size)}) does not fit: ${u.head} uses ${sayBytes(u.total)} of its ${sayBytes(u.limit)} limit${u.trash ? `, ${sayBytes(u.trash)} of it in the trash` : ''}. Raise its limit in Settings, Files, or make room.`);
      }
      // a user's own limit, over every app and plugin (the console's own files have none)
      const asking = userOf(db);
      if (asking !== DB_CONSOLE_USER) {
        const taken = (await userUse(asking))[0]?.total ?? 0;
        const mine = s.userLimits[asking] ?? s.userLimitBytes;
        if (taken + size > mine) return fail('over_limit', `"${name}" (${sayBytes(size)}) does not fit: your files use ${sayBytes(taken)} of the ${sayBytes(mine)} your account has. Make room, or ask Brett for more.`);
      }
      const sp = await space(s);
      if (sp.free - size < sp.reserve) {
        return fail('no_room', `"${name}" (${sayBytes(size)}) was not taken: the server has ${sayBytes(sp.free)} free and ${sayBytes(sp.reserve)} of that is kept free, which leaves ${sayBytes(Math.max(0, sp.free - sp.reserve))} for files.`);
      }
      const f: FileRecord = { id: newId(), owner, name, folder, type: '', kind: 'other', size, checksum: '', by: typeof put.by === 'string' ? put.by.slice(0, 64) : '', at: new Date(nowMs()).toISOString(), tags, state: 'uploading', versions: [] };
      await save(f, { said: typeof put.type === 'string' ? put.type.slice(0, 100) : '' });
      return upload(f);
    };

    const uploading = async (id: string): Promise<{ f: FileRecord; said: string }> => {
      const row = await readRow(owner, idOf(id));
      if (!row || (isObj(row.meta) && row.meta.gone === true)) return fail('not_found', 'there is no such upload here');
      return { f: recordOf(owner, row), said: isObj(row.meta) && typeof row.meta.said === 'string' ? row.meta.said : '' };
    };

    const finish = async (id: string, opts: { checksum?: string } = {}): Promise<FileRecord> => {
      const { f, said: type } = await uploading(id);
      if (f.state !== 'uploading') return f;
      if (opts.checksum !== undefined && !/^[0-9a-f]{64}$/.test(String(opts.checksum))) return fail('invalid', 'a checksum is the SHA-256 of the file, in hex');
      const token = await access(owner, f.id, 'put', FILES_ACCESS.service, { n: f.size });
      let r: FilesServiceResponse;
      try { r = await ask({ method: 'POST', path: servicePath('files', owner, f.id, 'finish'), token, json: { size: f.size, name: f.name, ...(type ? { type } : {}), ...(opts.checksum ? { sha256: opts.checksum } : {}) } }); } catch (e) {
        // not what it says it is, or not what was sent: the service dropped the bytes, so the record goes too
        if (e instanceof AmberxFilesError && (e.code === 'wrong_type' || e.code === 'corrupt')) await drop(owner, f.id);
        throw e;
      }
      const j = r.json ?? {};
      const done: FileRecord = {
        ...f, state: 'ready', type: String(j.type ?? 'application/octet-stream'), kind: ((FILES_KINDS as readonly string[]).includes(j.kind) ? j.kind : 'other') as FileKind, checksum: String(j.sha256 ?? ''),
        versions: (Array.isArray(j.versions) ? j.versions : []).filter((v: unknown): v is FileVersion => (FILES_VERSIONS as readonly unknown[]).includes(v)),
        ...(Number(j.width) > 0 ? { width: Number(j.width) } : {}), ...(Number(j.height) > 0 ? { height: Number(j.height) } : {}), ...(Number(j.duration) > 0 ? { duration: Number(j.duration) } : {}),
      };
      await save(done);
      await checkWarnings([owner]);
      return done;
    };

    const send = async (id: string, offset: number, bytes: Uint8Array): Promise<number> => {
      const { f } = await uploading(id);
      if (f.state !== 'uploading') return fail('invalid', `"${f.name}" is already uploaded`);
      const token = await access(owner, f.id, 'put', FILES_ACCESS.service, { n: f.size });
      const r = await ask({ method: 'PUT', path: servicePath('files', owner, f.id), query: { offset: String(offset) }, token, body: bytes });
      return Number(r.json?.received) || 0;
    };

    const change = async (id: string, to: (f: FileRecord) => FileRecord): Promise<FileRecord> => { await save(to(await must(owner, id))); return must(owner, id); };

    return Object.freeze({
      owner,
      begin,
      resume: async (id: string) => { const { f } = await uploading(id); return f.state === 'uploading' ? upload(f) : fail('invalid', `"${f.name}" is already uploaded`); },
      send,
      finish,
      put: async (put: Omit<FilesPut, 'size'> & { bytes: Uint8Array }) => {
        if (!(put?.bytes instanceof Uint8Array)) return fail('invalid', 'put takes the bytes of a file');
        const up = await begin({ ...put, size: put.bytes.length });
        for (let at = 0; at < put.bytes.length; at += FILES_CHUNK_BYTES) await send(up.id, at, put.bytes.subarray(at, at + FILES_CHUNK_BYTES));
        return finish(up.id);
      },
      get: async (id: string) => { const r = await readRow(owner, idOf(id)); return r && !(isObj(r.meta) && r.meta.gone === true) ? recordOf(owner, r) : null; },
      list: async (q: { folder?: string; tag?: string; kind?: FileKind; trash?: boolean } = {}) => {
        const folder = q.folder === undefined ? undefined : cleanFolder(q.folder);
        return (await all(owner)).filter((f) => f.state === (q.trash ? 'trashed' : 'ready')
          && (folder === undefined || f.folder === folder || f.folder.startsWith(`${folder}/`)) && (q.tag === undefined || f.tags.includes(q.tag)) && (q.kind === undefined || f.kind === q.kind));
      },
      update: (id: string, patch: { name?: string; folder?: string; tags?: string[] }) => change(id, (f) => ({
        ...f, ...(patch?.name !== undefined ? { name: cleanFileName(patch.name) } : {}), ...(patch?.folder !== undefined ? { folder: cleanFolder(patch.folder) } : {}), ...(patch?.tags !== undefined ? { tags: cleanTags(patch.tags) } : {}),
      })),
      bytes: async (id: string, opts?: { range?: string; version?: FileVersion }) => bytesOf(owner, await must(owner, id), opts),
      link: async (id: string, opts?: { seconds?: number; version?: FileVersion; download?: boolean }) => linkOf(owner, await must(owner, id), opts),
      preview: async (id: string, version: FileVersion = 'small', opts: { seconds?: number } = {}) => { const f = await must(owner, id); return f.versions.includes(version) ? linkOf(owner, f, { ...opts, version }) : null; },
      delete: (id: string) => change(id, (f) => (f.state === 'ready' ? { ...f, state: 'trashed', trashedAt: new Date(nowMs()).toISOString() } : f.state === 'trashed' ? f : fail('invalid', `"${f.name}" is not uploaded yet`))),
      restore: (id: string) => change(id, (f) => { if (f.state !== 'trashed') return fail('invalid', `"${f.name}" is not in the trash`); const { trashedAt: _t, goesAt: _g, ...rest } = f; return { ...rest, state: 'ready' }; }),
      purge: async (id: string) => { const f = await must(owner, id); if (f.state === 'ready') return fail('invalid', `"${f.name}" goes to the trash first (delete), then for good`); await purgeNow(f); },
      emptyTrash: async () => { let n = 0; for (const f of (await all(owner)).filter((x) => x.state === 'trashed')) { await purgeNow(f); n++; } return n; },
      grant: async (id: string, to: string, by = '') => {
        const f = await must(owner, id);
        const grantee = ownerOf(to);
        if (grantee === owner) return fail('invalid', 'a file is shared with another owner');
        if (f.state !== 'ready') return fail('invalid', `"${f.name}" is not a file that can be shared now`);
        try { await db.files.write(owner, 'grantPut', [f.id, grantee, String(by).slice(0, 64)]); } catch (e) { dbFail(e); }
      },
      revoke: async (id: string, to: string) => { try { await db.files.read(owner, 'grantDelete', [idOf(id), ownerOf(to)]); } catch (e) { dbFail(e); } },
      grants: async () => { try { return (await db.files.read(owner, 'grantsOf', [])).map((r) => ({ file: String(r.file), to: String(r.grantee), by: String(r.who ?? ''), at: iso(r.at) })); } catch (e) { return dbFail(e); } },
      shared: (fromIn: string) => {
        const from = ownerOf(fromIn);
        const granted = async (id: string): Promise<FileRecord> => {
          let rows: unknown[] = [];
          try { rows = await db.files.read(from, 'grantGet', [idOf(id), owner]); } catch (e) { dbFail(e); }
          if (!rows.length) return fail('refused', `"${from}" has not shared that file with "${owner}"`);
          const f = await must(from, id);
          return f.state === 'ready' ? f : fail('not_found', 'that file is not there now');
        };
        return Object.freeze({
          get: granted,
          link: async (id: string, opts?: { seconds?: number; version?: FileVersion }) => linkOf(from, await granted(id), opts, owner),
          bytes: async (id: string, opts?: { range?: string; version?: FileVersion }) => bytesOf(from, await granted(id), opts, owner),
        });
      },
      usage: async () => usageOf(owner, await settings()),
    });
  };

  /* ---------------- the store as a whole ---------------- */

  const fileOwners = async (): Promise<string[]> => (await db.owners()).filter((x) => x !== FILES_OWNER && isFileOwner(x));
  const setNum = async (key: string, v: number | null | undefined, min: number, max: number, what: string): Promise<void> => {
    if (v === undefined) return;
    if (v === null) { await conf.delete(key); return; }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) return fail('invalid', what);
    await conf.set(key, Math.floor(v));
  };
  const areaOf = async (owner: string): Promise<Array<{ id: string; user: string; bytes: number; part: boolean }>> =>
    ((await adminAsk('GET', servicePath('admin', 'area', owner))).json?.files ?? []).map((x: any) => ({ id: String(x.id), user: String(x.user ?? DB_CONSOLE_USER), bytes: Number(x.bytes) || 0, part: x.part === true }));

  const admin: FilesAdmin = Object.freeze({
    settings,
    limit: async (owner: string, bytes: number | null) => { await setNum(`limit.${keyOf(ownerOf(owner))}`, bytes, 0, Number.MAX_SAFE_INTEGER, 'a limit is a number of bytes'); return settings(); },
    userLimit: async (user: string, bytes: number | null) => {
      if (typeof user !== 'string' || !DB_USER_RE.test(user) || user === DB_CONSOLE_USER) return fail('invalid', 'a user limit is for one user account (the console itself has none)');
      await setNum(`${USER_LIMIT_KEY}${user}`, bytes, 0, Number.MAX_SAFE_INTEGER, 'a limit is a number of bytes');
      return settings();
    },
    set: async (patch: { limitBytes?: number; reserveBytes?: number; warnAtPercent?: number; userLimitBytes?: number }) => {
      await setNum('userLimitBytes', patch?.userLimitBytes, 0, Number.MAX_SAFE_INTEGER, 'a limit is a number of bytes');
      await setNum('limitBytes', patch?.limitBytes, 0, Number.MAX_SAFE_INTEGER, 'a limit is a number of bytes');
      await setNum('reserveBytes', patch?.reserveBytes, 0, Number.MAX_SAFE_INTEGER, 'the room kept free is a number of bytes');
      await setNum('warnAtPercent', patch?.warnAtPercent, 1, 100, 'the warning level is 1 to 100 percent');
      return settings();
    },
    space: () => space(),
    usage: async () => {
      const s = await settings();
      const out: FileUsage[] = [];
      for (const owner of await fileOwners()) {
        // every user's files of the owner count: each is read under its own user and added up
        const u: FileUsage = { users: 0, owner, files: 0, bytes: 0, trashFiles: 0, trashBytes: 0, uploadingBytes: 0, total: 0, limit: limitOf(s, owner), percent: 0 };
        for (const via of await everyUser(owner)) {
          const one = await usageOf(owner, s, via);
          if (one.total <= 0) continue;
          u.users!++; u.files += one.files; u.bytes += one.bytes; u.trashFiles += one.trashFiles; u.trashBytes += one.trashBytes; u.uploadingBytes += one.uploadingBytes; u.total += one.total;
        }
        u.percent = u.limit > 0 ? Math.round((u.total / u.limit) * 100) : u.total > 0 ? 100 : 0;
        if (u.total > 0 || s.limits[keyOf(owner)] !== undefined) out.push(u);
      }
      return out.sort((a, b) => b.total - a.total || a.owner.localeCompare(b.owner));
    },
    users: () => userUse(),
    orphans: async () => {
      // bytes are in their user's own place: they are an orphan when that user has no record for them
      const allUsers = async (owner: string): Promise<Array<FileRecord & { user: string }>> => { const out: Array<FileRecord & { user: string }> = []; for (const via of await everyUser(owner)) { const user = via.user(); for (const f of await all(owner, via)) out.push({ ...f, user }); } return out; };
      const key = (user: string, id: string) => `${user} ${id}`;
      const r = (await adminAsk('GET', servicePath('admin', 'space'))).json ?? {};
      const have = new Set(await fileOwners());
      const orphans: FileOrphan[] = [];
      const missing: FileMissing[] = [];
      const seen = new Set<string>();
      for (const a of Array.isArray(r.areas) ? r.areas : []) {
        const owner = String(a?.owner ?? '');
        if (!isFileOwner(owner)) continue;
        seen.add(owner);
        const onDisk = await areaOf(owner);
        const records = have.has(owner) ? await allUsers(owner) : [];
        const ids = new Set(records.map((f) => key(f.user, f.id)));
        for (const x of onDisk) if (!ids.has(key(x.user, x.id))) orphans.push({ owner, user: x.user, id: x.id, bytes: x.bytes, why: have.has(owner) ? 'no record' : 'the owner is gone' });
        const there = new Set(onDisk.filter((x) => !x.part).map((x) => key(x.user, x.id)));
        for (const f of records) if (f.state !== 'uploading' && !there.has(key(f.user, f.id))) missing.push({ owner, user: f.user, id: f.id, name: f.name });
      }
      for (const owner of have) if (!seen.has(owner)) for (const f of await allUsers(owner)) if (f.state !== 'uploading') missing.push({ owner, user: f.user, id: f.id, name: f.name });
      return { orphans, missing };
    },
    removeOrphan: async (ownerIn: string, idIn: string, userIn: string = DB_CONSOLE_USER) => {
      const owner = ownerOf(ownerIn);
      const id = idOf(idIn);
      const user = isFileUser(userIn) ? userIn : fail('invalid', 'an orphan is named by its owner, its user and its id');
      const via = db.for(user);
      if ((await db.owners()).includes(owner) && await readRow(owner, id, via)) return fail('refused', 'that file has a record: it is not an orphan (delete it, then empty the trash)');
      await ask({ method: 'DELETE', path: servicePath('files', owner, id), token: await access(owner, id, 'del', FILES_ACCESS.service, {}, via) }, [404]);
    },
    warnings: async () => {
      const out: FilesWarning[] = [];
      for (const id of await warnings.ids()) { const w = await warnings.get(id, null); if (isObj(w)) out.push(w as unknown as FilesWarning); }
      return out.sort((a, b) => b.at.localeCompare(a.at));
    },
    clearWarnings: async () => { for (const id of await warnings.ids()) await warnings.delete(id); },
    sweep: async () => {
      const done = { purged: 0, stale: 0, retired: 0, expired: 0, warned: 0 };
      const owners = await fileOwners();
      const trashEnd = nowMs() - FILES_TRASH_DAYS * 86_400_000;
      const staleEnd = nowMs() - FILES_STALE_UPLOAD_HOURS * 3_600_000;
      for (const owner of owners) {
        // time takes away every user's trash and unfinished uploads, each under its own user
        let views: AmberxDb[] = [];
        try { views = await everyUser(owner); } catch { continue; }
        for (const via of views) {
          let rows: Array<Record<string, unknown>> = [];
          try { rows = await via.files.read(owner, 'filesAll', []); } catch { continue; }
          for (const row of rows) {
            const f = recordOf(owner, row);
            const gone = isObj(row.meta) && row.meta.gone === true;
            try {
              if (f.state === 'trashed' && Date.parse(f.trashedAt ?? '') < trashEnd) { await purgeNow(f, via); done.purged++; }
              else if (f.state === 'uploading' && (gone || Date.parse(f.at) < staleEnd)) { await purgeNow(f, via); done.stale++; }
            } catch { /* the service is away or taking a backup: the next sweep does it */ }
          }
        }
      }
      // bytes of an owner that was uninstalled while the service was away: set aside now, like the uninstall would have
      try {
        const r = (await adminAsk('GET', servicePath('admin', 'space'))).json ?? {};
        const have = new Set(await db.owners());
        for (const a of Array.isArray(r.areas) ? r.areas : []) {
          const owner = String(a?.owner ?? '');
          if (isFileOwner(owner) && !have.has(owner)) { try { await adminAsk('POST', servicePath('admin', 'retire', owner)); done.retired++; } catch { /* next sweep */ } }
        }
        done.expired = Number((await adminAsk('POST', servicePath('admin', 'expire'), { before: nowMs() - FILES_RETIRED_DAYS * 86_400_000 })).json?.removed) || 0;
      } catch { /* the service is away: the next sweep does it */ }
      done.warned = await checkWarnings(owners);
      return done;
    },
  });

  // an owner that leaves takes its files with it, after its backup; one that is restored gets them back
  const offs = [
    // only when the whole schema went or came back: one user's uninstall in a schema that stays puts that user's
    // files in its trash (their records stay, so the sweep removes the bytes with them, or a restore brings them back)
    db.after('uninstall', async (owner, info) => { if (info.whole && isFileOwner(owner)) await adminAsk('POST', servicePath('admin', 'retire', owner)); }),
    db.after('restore', async (owner, info) => { if (info.whole && isFileOwner(owner)) await adminAsk('POST', servicePath('admin', 'revive', owner)); }),
  ];

  return Object.freeze({
    frame: FILES_FRAME,
    of,
    admin,
    mine: async () => { const user = userOf(db); return (await userUse(user))[0] ?? { user, files: 0, bytes: 0, trashFiles: 0, trashBytes: 0, uploadingBytes: 0, total: 0, owners: [] }; },
    access: (token: unknown) => readAccess(secret, token, nowS()),
    dispose: () => { for (const off of offs) off(); },
  });
}
