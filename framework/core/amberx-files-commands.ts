/**
 * The file store on the AmberX shell (amberx-files@1): its commands and the Files section of every app's settings.
 *
 * Everything that can be done with files is a command of the shell (`amberx.files.*`) with an address and words to
 * say, so it works the same by a tap, by voice, REST (`POST /api/shell/run`) and MCP. Bytes are the one thing a
 * command does not carry: an upload's pieces and a file's bytes go over the host's `/api/files/<access>` with the
 * access a command answered.
 *
 * The Files section (`section(app)`) is data like the rest of a settings screen: how much the app and its plugins
 * use against the limit they share, the limit, the biggest files, the trash; and from the Developer level up the
 * server's room, the room kept free, the warning level, the warnings told and the files nobody refers to.
 *
 * An app's files are the app's (`apps/<id>`) and each of its plugins' (`plugins/<id>`), walled off from each other;
 * the limit Brett sets for an app covers them together (`family`).
 *
 * Pure: no DOM, no React, no Node. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS, findApp } from './amberx-desktop';
import {
  AmberxFilesError, FILES_DEFAULTS, FILES_LINK_BASE, FILES_TRASH_DAYS, isFileId, isFileOwner, isFileUser, sayBytes,
  type AmberxFiles, type FileRecord, type FileVersion, type FilesCode,
} from './amberx-files';
import { settingAddress, settingsButtonAddress, settingsPart, type SettingsAction, type SettingsItem, type SettingsSection } from './amberx-settings';
import { ShellError, type AmberxShell, type ShellApp, type ShellCode, type ShellCommandSpec } from './amberx-shell';
import type { SettingsLevel } from './engines/settingsui';

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;
export const FILES_SECTION = 'files';
/** The limits, warning levels and room kept free the settings screen offers by a tap (any number works by voice, REST and MCP). */
export const FILES_CHOICES = Object.freeze({ limitGb: [1, 5, 10, 25, 50, 100], warnAtPercent: [50, 70, 80, 90, 95], reserveGb: [10, 20, 40, 60] } as const);
export const FILES_COMMANDS = Object.freeze({
  usage: 'files.usage', list: 'files.list', trash: 'files.trash', get: 'files.get', link: 'files.link',
  begin: 'files.upload.begin', resume: 'files.upload.resume', finish: 'files.upload.finish',
  update: 'files.update', delete: 'files.delete', restore: 'files.restore', purge: 'files.purge', empty: 'files.trash.empty',
  share: 'files.share', unshare: 'files.unshare', shares: 'files.shares',
  limit: 'files.limit', warn: 'files.warn', reserve: 'files.reserve',
  orphans: 'files.orphans', orphanRemove: 'files.orphans.remove', warnings: 'files.warnings', warningsClear: 'files.warnings.clear', sweep: 'files.sweep',
} as const);
const CONFIRM = ['confirm', 'yes', 'really'];
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20, 'twenty five': 25, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, 'a hundred': 100, 'one hundred': 100 };

const SHELL_CODE: Record<FilesCode, ShellCode> = { not_available: 'not_available', failed: 'failed', invalid: 'invalid', refused: 'invalid', not_found: 'not_available', over_limit: 'invalid', no_room: 'invalid', wrong_type: 'invalid', corrupt: 'invalid', busy: 'invalid' };
const command = (id: string) => `amberx.${id}`;

/** The first number in what was said ("5", "2.5", "twenty five"), or null. Pure. */
export function numberIn(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const text = String(v ?? '').toLowerCase();
  const digits = /\d+(?:\.\d+)?/.exec(text);
  if (digits) return Number(digits[0]);
  for (const [w, n] of Object.entries(NUMBER_WORDS).sort((a, b) => b[0].length - a[0].length)) if (new RegExp(`\\b${w}\\b`).test(text)) return n;
  return null;
}

/** The owners one limit covers, the app first: an app and its plugins. For `createAmberxFiles({ family })`. */
export function filesFamily(shell: AmberxShell): (owner: string) => string[] {
  return (owner) => {
    const all = shell.apps();
    const [kind, id] = owner.split('/');
    const app = kind === 'apps' ? id : kind === 'plugins' ? all.find((a) => a.kind === 'plugin' && a.id === id)?.app : undefined;
    if (!app || !all.some((a) => a.kind === 'app' && a.id === app)) return [owner];
    return [`apps/${app}`, ...all.filter((a) => a.kind === 'plugin' && a.app === app).map((a) => `plugins/${a.id}`)];
  };
}

export interface FilesCommands {
  specs: ShellCommandSpec[];
  /** the Files section of an app's settings screen */
  section(app: ShellApp, shown: (level: SettingsLevel) => boolean): Promise<SettingsSection>;
}

/** The commands a user has for the files of their own (amberx-access@1): the rest is the store's housekeeping, the owner's. */
export const FILES_USER_COMMANDS: readonly string[] = Object.freeze([
  FILES_COMMANDS.list, FILES_COMMANDS.trash, FILES_COMMANDS.get, FILES_COMMANDS.link, FILES_COMMANDS.begin, FILES_COMMANDS.resume, FILES_COMMANDS.finish,
  FILES_COMMANDS.update, FILES_COMMANDS.delete, FILES_COMMANDS.restore, FILES_COMMANDS.purge, FILES_COMMANDS.empty,
]);

/**
 * `mine`: the commands and the section of a user's own desktop. Only the files of their own apps, counted against the
 * room their account has; nothing of the store's housekeeping (limits, the server's room, warnings, orphans).
 */
export function createFilesCommands(o: { shell: AmberxShell; files: AmberxFiles; linkBase?: string; mine?: boolean }): FilesCommands {
  const { shell, files } = o;
  const base = (o.linkBase ?? FILES_LINK_BASE).replace(/\/+$/, '');
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const family = filesFamily(shell);
  const apps = () => shell.apps().filter((a) => a.kind === 'app');
  const who = () => shell.auth?.person()?.name ?? '';

  /** Run something of the store; what it refuses is said as the shell says things. */
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) {
      if (e instanceof AmberxFilesError) throw new ShellError(SHELL_CODE[e.code] ?? 'failed', e.message);
      throw e;
    }
  };
  /** The app a command is about: the one named, else the one on top. */
  const appOf = (named: unknown): ShellApp => {
    if (named !== undefined && named !== null && String(named).trim()) {
      const app = findApp(apps(), named);
      if (!app) throw new ShellError('not_available', `no app called "${String(named)}" is installed`);
      return app;
    }
    const top = shell.state().app;
    const app = top ? apps().find((a) => a.id === top) : undefined;
    if (!app) throw new ShellError('invalid', 'Say which app: no app is open on top.');
    return app;
  };
  /** The owner a command is about: `owner` as it is (an app's or a plugin's), else the app named or on top. */
  const ownerOf = (args: Record<string, unknown>): string => {
    if (args.owner !== undefined) {
      if (!isFileOwner(args.owner)) throw new ShellError('invalid', 'An owner of files is apps/<id> or plugins/<id>.');
      // a user keeps files only with the apps and plugins on their own desktop: no other owner is theirs to name
      if (o.mine) {
        const [kind, id] = args.owner.split('/');
        if (!shell.apps().some((a) => a.id === id && (a.kind === 'plugin') === (kind === 'plugins'))) throw new ShellError('not_available', 'There is no such app on your desktop.');
      }
      return args.owner;
    }
    return `apps/${appOf(args.app).id}`;
  };
  /** The file a command is about: by its id, or by its name among the files of the app and its plugins. */
  const fileOf = async (args: Record<string, unknown>, o2: { trash?: boolean } = {}): Promise<FileRecord> => {
    if (isFileId(args.id)) {
      const f = await guard(() => files.of(ownerOf(args)).get(String(args.id)));
      if (!f) throw new ShellError('not_available', 'There is no such file here.');
      return f;
    }
    const name = cleanPhrase(args.name ?? args.words).replace(/^(?:the )?file /, '');
    if (!name) throw new ShellError('invalid', 'Say which file: its name, or { "id": "…" }.');
    const owners = args.owner !== undefined ? [ownerOf(args)] : family(`apps/${appOf(args.app).id}`);
    const hits: FileRecord[] = [];
    for (const owner of owners) for (const f of await guard(() => files.of(owner).list({ trash: o2.trash }))) if (cleanPhrase(f.name) === name || cleanPhrase(f.name.replace(/\.[A-Za-z0-9]{1,5}$/, '')) === name) hits.push(f);
    if (!hits.length) throw new ShellError('not_available', `No file called "${name}" is ${o2.trash ? 'in the trash' : 'here'}.`);
    if (hits.length > 1) throw new ShellError('invalid', `${hits.length} files are called "${name}". Name it by its id.`);
    return hits[0]!;
  };
  const confirmed = (args: Record<string, unknown>) => args.confirm === true || CONFIRM.includes(cleanPhrase(args.words).split(' ')[0] ?? '');
  const brief = (f: FileRecord) => ({ id: f.id, owner: f.owner, name: f.name, folder: f.folder, type: f.type, kind: f.kind, size: f.size, said: sayBytes(f.size), at: f.at, by: f.by, tags: f.tags, state: f.state, versions: f.versions, ...(f.goesAt ? { goesAt: f.goesAt } : {}) });
  const uploadOf = (owner: string, u: { id: string; token: string; expires: number; received: number; size: number; chunk: number }) => ({ owner, id: u.id, url: `${base}/${u.token}`, expires: u.expires, received: u.received, size: u.size, chunk: u.chunk });
  const familyUse = async (app: ShellApp) => {
    const owners = family(`apps/${app.id}`);
    const each = [];
    for (const owner of owners) each.push(await files.of(owner).usage());
    const total = each.reduce((n, u) => n + u.total, 0);
    const limit = each[0]!.limit;
    return { app: app.id, owners: each, total, trash: each.reduce((n, u) => n + u.trashBytes, 0), files: each.reduce((n, u) => n + u.files, 0), limit, percent: limit > 0 ? Math.round((total / limit) * 100) : total > 0 ? 100 : 0 };
  };
  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:files-${fn}`;

  const specs: ShellCommandSpec[] = [
    {
      id: FILES_COMMANDS.usage, label: 'How much room files take', group: 'Files', address: at('usage'),
      phrases: ['how much space do files use', 'how much room do files take', 'file space', 'files usage', 'how much space does * use'],
      run: async (args) => guard(async () => {
        const sp = await files.admin.space();
        const s = await files.admin.settings();
        const per = [];
        for (const app of args.app !== undefined || args.words ? [appOf(args.app ?? args.words)] : apps()) per.push(await familyUse(app));
        const used = per.reduce((n, u) => n + u.total, 0);
        return {
          apps: per, space: sp, settings: s,
          // the room each user takes over every app and plugin, counted from their own records (the biggest first)
          users: await files.admin.users(),
          said: `${per.length === 1 ? `${per[0]!.app} uses ${sayBytes(per[0]!.total)} of its ${sayBytes(per[0]!.limit)} for files` : `Files take ${sayBytes(used)} across ${per.length} app${per.length === 1 ? '' : 's'}`}. The server has ${sayBytes(sp.free)} free; ${sayBytes(sp.reserve)} of that is kept free.`,
        };
      }),
    },
    {
      id: FILES_COMMANDS.list, label: 'List an app\'s files', group: 'Files', address: at('list'),
      phrases: ['show the files', 'list the files', 'show the files of *', 'list the files of *'],
      run: async (args) => guard(async () => {
        const owners = args.owner !== undefined ? [ownerOf(args)] : family(`apps/${appOf(args.app ?? args.words).id}`);
        const out: FileRecord[] = [];
        for (const owner of owners) out.push(...await files.of(owner).list({ ...(typeof args.folder === 'string' ? { folder: args.folder } : {}), ...(typeof args.tag === 'string' ? { tag: args.tag } : {}), trash: args.trash === true }));
        return { files: out.map(brief), said: `${out.length} file${out.length === 1 ? '' : 's'}${args.trash === true ? ' in the trash' : ''}, ${sayBytes(out.reduce((n, f) => n + f.size, 0))}.` };
      }),
    },
    {
      id: FILES_COMMANDS.trash, label: 'Show the trash', group: 'Files', address: at('trash'),
      phrases: ['show the trash', 'what is in the trash', 'show the trash of *'],
      run: async (args) => shell.run(command(FILES_COMMANDS.list), { ...args, app: args.app ?? args.words, words: undefined, trash: true }).then((r) => { if (!r.ok) throw new ShellError(r.code, r.message); return { files: r.files, said: r.said }; }),
    },
    {
      id: FILES_COMMANDS.get, label: 'A file\'s record', group: 'Files', address: at('get'), phrases: ['show the file *', 'file details of *'],
      run: async (args) => ({ file: brief(await fileOf(args)) }),
    },
    {
      id: FILES_COMMANDS.link, label: 'A link to a file that runs out', group: 'Files', address: at('link'), phrases: ['link to the file *', 'make a link to *'],
      run: async (args) => guard(async () => {
        const f = await fileOf(args);
        const version = args.version === 'small' || args.version === 'large' ? (args.version as FileVersion) : undefined;
        const link = await files.of(f.owner).link(f.id, { ...(numberIn(args.seconds) ? { seconds: numberIn(args.seconds)! } : {}), ...(version ? { version } : {}), download: args.download === true });
        return { file: brief(f), url: link.url, expires: link.expires, said: `A link to "${f.name}", good until ${new Date(link.expires * 1000).toISOString()}.` };
      }),
    },
    {
      id: FILES_COMMANDS.begin, label: 'Start an upload', group: 'Files', address: at('upload-begin'), phrases: ['start a file upload'],
      run: async (args) => guard(async () => {
        const owner = ownerOf(args);
        const u = await files.of(owner).begin({ name: args.name as string, size: Number(args.size), ...(typeof args.type === 'string' ? { type: args.type } : {}), ...(typeof args.folder === 'string' ? { folder: args.folder } : {}), ...(Array.isArray(args.tags) ? { tags: args.tags as string[] } : {}), by: who() });
        return { upload: uploadOf(owner, u) };
      }),
    },
    {
      id: FILES_COMMANDS.resume, label: 'Carry on with an upload', group: 'Files', address: at('upload-resume'), phrases: ['carry on with the file upload'],
      run: async (args) => guard(async () => { const owner = ownerOf(args); return { upload: uploadOf(owner, await files.of(owner).resume(String(args.id ?? ''))) }; }),
    },
    {
      id: FILES_COMMANDS.finish, label: 'Finish an upload', group: 'Files', address: at('upload-finish'), phrases: ['finish the file upload'],
      run: async (args) => guard(async () => {
        const f = await files.of(ownerOf(args)).finish(String(args.id ?? ''), typeof args.checksum === 'string' ? { checksum: args.checksum } : {});
        return { file: brief(f), said: `"${f.name}" is uploaded (${sayBytes(f.size)}).` };
      }),
    },
    {
      id: FILES_COMMANDS.update, label: 'Rename, move or tag a file', group: 'Files', address: at('update'), phrases: ['rename the file *'],
      run: async (args) => guard(async () => {
        const f = await fileOf(args.id ? args : { ...args, name: args.file ?? args.words });
        const next = await files.of(f.owner).update(f.id, { ...(typeof args.to === 'string' ? { name: args.to } : {}), ...(typeof args.folder === 'string' ? { folder: args.folder } : {}), ...(Array.isArray(args.tags) ? { tags: args.tags as string[] } : {}) });
        return { file: brief(next) };
      }),
    },
    {
      id: FILES_COMMANDS.delete, label: 'Delete a file (to the trash)', group: 'Files', address: at('delete'), phrases: ['delete the file *', 'trash the file *', 'move * to the trash'],
      run: async (args) => guard(async () => { const f = await fileOf(args); const t = await files.of(f.owner).delete(f.id); return { file: brief(t), said: `"${f.name}" is in the trash for ${FILES_TRASH_DAYS} days.` }; }),
    },
    {
      id: FILES_COMMANDS.restore, label: 'Restore a file from the trash', group: 'Files', address: at('restore'), phrases: ['restore the file *', 'take * out of the trash'],
      run: async (args) => guard(async () => { const f = await fileOf(args, { trash: true }); return { file: brief(await files.of(f.owner).restore(f.id)), said: `"${f.name}" is back.` }; }),
    },
    {
      id: FILES_COMMANDS.purge, label: 'Delete a file for good', group: 'Files', address: at('purge'), phrases: ['delete * for good', 'delete * forever'],
      run: async (args) => guard(async () => {
        const f = await fileOf(args, { trash: true });
        if (args.confirm !== true) return { file: brief(f), needsConfirm: true, message: `"${f.name}" (${sayBytes(f.size)}) would be gone for good. Run it again with confirm to do it.` };
        await files.of(f.owner).purge(f.id);
        return { removed: f.id, said: `"${f.name}" is gone for good.` };
      }),
    },
    {
      id: FILES_COMMANDS.empty, label: 'Empty the trash', group: 'Files', address: at('trash-empty'), phrases: ['empty the trash', '* empty the trash', 'empty the trash of *'],
      run: async (args) => guard(async () => {
        const named = args.app ?? (CONFIRM.includes(cleanPhrase(args.words).split(' ')[0] ?? '') ? undefined : args.words);
        const app = appOf(named);
        const u = await familyUse(app);
        if (!confirmed(args)) return { app: app.id, needsConfirm: true, message: `Emptying the trash of ${app.label} removes ${sayBytes(u.trash)} for good. Say "confirm empty the trash" to do it.` };
        let n = 0;
        for (const owner of family(`apps/${app.id}`)) n += await files.of(owner).emptyTrash();
        return { app: app.id, removed: n, said: `${n} file${n === 1 ? '' : 's'} removed for good (${sayBytes(u.trash)}).` };
      }),
    },
    {
      id: FILES_COMMANDS.share, label: 'Share a file with another app', group: 'Files', address: at('share'), phrases: ['share a file with another app'],
      run: async (args) => guard(async () => { const f = await fileOf(args); await files.of(f.owner).grant(f.id, String(args.to ?? ''), who()); return { file: brief(f), to: args.to, said: `"${f.name}" can be read by ${String(args.to)} until it is taken back.` }; }),
    },
    {
      id: FILES_COMMANDS.unshare, label: 'Take a shared file back', group: 'Files', address: at('unshare'), phrases: ['stop sharing a file'],
      run: async (args) => guard(async () => { const f = await fileOf(args); await files.of(f.owner).revoke(f.id, String(args.to ?? '')); return { file: brief(f), to: args.to, said: `"${f.name}" is no longer shared with ${String(args.to)}.` }; }),
    },
    {
      id: FILES_COMMANDS.shares, label: 'What an app shares', group: 'Files', address: at('shares'), phrases: ['which files are shared', 'which files does * share'],
      run: async (args) => guard(async () => {
        const out = [];
        for (const owner of args.owner !== undefined ? [ownerOf(args)] : family(`apps/${appOf(args.app ?? args.words).id}`)) for (const g of await files.of(owner).grants()) out.push({ owner, ...g });
        return { shares: out, said: out.length ? `${out.length} file${out.length === 1 ? ' is' : 's are'} shared.` : 'Nothing is shared.' };
      }),
    },
    {
      id: FILES_COMMANDS.limit, label: 'Set an app\'s limit for files', group: 'Files', address: at('limit'), phrases: ['set the file limit to *', 'file limit *', 'set the file limit for *'],
      run: async (args) => guard(async () => {
        const said = cleanPhrase(args.words);
        const named = args.app ?? (/\bfor (.+)$/.exec(said)?.[1]) ?? (/^(.+?) to /.exec(said)?.[1]);
        const app = appOf(named);
        const bytes = args.bytes !== undefined ? Number(args.bytes) : args.default === true ? null : (() => { const n = numberIn(args.gb ?? said); return n === null ? NaN : Math.round(n * (/\b(?:mb|megabytes?)\b/.test(said) ? MB : GB)); })();
        if (bytes !== null && !(bytes >= 0)) throw new ShellError('invalid', 'Say how much: "set the file limit to 5 gigabytes for notes", or { "app": "notes", "gb": 5 }.');
        await files.admin.limit(`apps/${app.id}`, bytes);
        const u = await familyUse(app);
        return { app: app.id, limit: u.limit, said: `${app.label} and its plugins may keep ${sayBytes(u.limit)} of files (they use ${sayBytes(u.total)}).` };
      }),
    },
    {
      id: FILES_COMMANDS.warn, label: 'Set the level files warn at', group: 'Files', address: at('warn'), phrases: ['warn me about files at *', 'file warning at *', 'set the file warning to *'],
      run: async (args) => guard(async () => {
        const n = numberIn(args.percent ?? args.words);
        if (n === null) throw new ShellError('invalid', 'Say a level: "warn me about files at 80 percent", or { "percent": 80 }.');
        const s = await files.admin.set({ warnAtPercent: n });
        return { settings: s, said: `A warning is told when an app passes ${s.warnAtPercent} % of its limit, or files pass ${s.warnAtPercent} % of the room they may take.` };
      }),
    },
    {
      id: FILES_COMMANDS.reserve, label: 'Set the room the server keeps free', group: 'Files', address: at('reserve'), phrases: ['keep * free on the server', 'keep * gigabytes free'],
      run: async (args) => guard(async () => {
        const n = numberIn(args.gb ?? args.words);
        if (n === null) throw new ShellError('invalid', 'Say how much: "keep 20 gigabytes free", or { "gb": 20 }.');
        const s = await files.admin.set({ reserveBytes: Math.round(n * GB) });
        return { settings: s, said: `${sayBytes(s.reserveBytes)} is kept free on the server: an upload that would leave less is refused.` };
      }),
    },
    {
      id: FILES_COMMANDS.orphans, label: 'Files nobody refers to', group: 'Files', address: at('orphans'), phrases: ['which files does nobody refer to', 'show the orphan files', 'files nobody refers to'],
      run: async () => guard(async () => {
        const r = await files.admin.orphans();
        return { ...r, said: `${r.orphans.length} file${r.orphans.length === 1 ? '' : 's'} with no record (${sayBytes(r.orphans.reduce((n, x) => n + x.bytes, 0))}); ${r.missing.length} record${r.missing.length === 1 ? '' : 's'} whose file is not there. Nothing was removed.` };
      }),
    },
    {
      id: FILES_COMMANDS.orphanRemove, label: 'Remove a file nobody refers to', group: 'Files', address: at('orphans-remove'), phrases: ['remove an orphan file'],
      run: async (args) => guard(async () => {
        if (!isFileOwner(args.owner) || !isFileId(args.id) || (args.user !== undefined && !isFileUser(args.user))) throw new ShellError('invalid', 'Name it as it is listed: { "owner": "…", "user": "…", "id": "…" }.');
        if (args.confirm !== true) return { needsConfirm: true, message: 'Those bytes have no record and would be gone for good. Run it again with confirm to do it.' };
        await files.admin.removeOrphan(args.owner, args.id, args.user);
        return { removed: args.id, said: 'Removed.' };
      }),
    },
    {
      id: FILES_COMMANDS.warnings, label: 'The warnings about room for files', group: 'Files', address: at('warnings'), phrases: ['show the file warnings', 'any file warnings'],
      run: async () => guard(async () => { const w = await files.admin.warnings(); return { warnings: w, said: w.length ? w[0]!.message : 'No warnings about room for files.' }; }),
    },
    {
      id: FILES_COMMANDS.warningsClear, label: 'Clear the warnings about files', group: 'Files', address: at('warnings-clear'), phrases: ['clear the file warnings'],
      run: async () => guard(async () => { await files.admin.clearWarnings(); return { said: 'Cleared.' }; }),
    },
    {
      id: FILES_COMMANDS.sweep, label: 'Tidy the file store now', group: 'Files', address: at('sweep'), phrases: ['tidy the files', 'sweep the file store'],
      run: async () => guard(async () => { const r = await files.admin.sweep(); return { ...r, said: `${r.purged} out of the trash for good, ${r.stale} unfinished upload${r.stale === 1 ? '' : 's'} removed, ${r.expired} set aside past its time removed.` }; }),
    },
  ];

  // a user's shell gets the commands for the files of their own and none of the store's housekeeping
  if (o.mine) for (let i = specs.length - 1; i >= 0; i--) if (!FILES_USER_COMMANDS.includes(specs[i]!.id)) specs.splice(i, 1);

  /* ---------------- the Files section of an app's settings ---------------- */

  const section = async (app: ShellApp, shown: (level: SettingsLevel) => boolean): Promise<SettingsSection> => {
    const key = (k: string) => `${FILES_SECTION}.${k}`;
    const button = (id: string) => settingsButtonAddress(app.id, `files-${id}`);
    const act = (id: string, label: string, cmd: string, args: Record<string, unknown>, more: Partial<SettingsAction> = {}): SettingsAction => ({ id, label, command: command(cmd), args, address: button(id), ...more });
    const item = (k: string, label: string, hint: string, kind: SettingsItem['kind'], level: SettingsLevel, value: string): SettingsItem => ({ key: key(k), label, hint, kind, level, shown: shown(level), value, address: settingAddress(app.id, key(k)), part: settingsPart(FILES_SECTION, key(k)) });
    const out: SettingsItem[] = [];
    try {
      const u = await familyUse(app);
      const owners = family(`apps/${app.id}`);
      const all: FileRecord[] = [];
      const trash: FileRecord[] = [];
      for (const owner of owners) { all.push(...await files.of(owner).list()); trash.push(...await files.of(owner).list({ trash: true })); }
      const parts = u.owners.filter((x) => x.total > 0).map((x) => `${x.owner === `apps/${app.id}` ? app.label : x.owner.replace('plugins/', 'plugin ')} ${sayBytes(x.total)}`);
      out.push({
        ...item('use', 'Space used', `${u.files} file${u.files === 1 ? '' : 's'}${parts.length > 1 ? `: ${parts.join(', ')}` : ''}${u.trash ? `. ${sayBytes(u.trash)} of it is in the trash.` : '.'}`, 'info', 'simple', `${sayBytes(u.total)} of ${sayBytes(u.limit)} (${u.percent} %)`),
        actions: [act('upload', 'Upload a file', FILES_COMMANDS.begin, { owner: `apps/${app.id}` }, { hint: `Pick a photo, a video or a file to keep with ${app.label}.`, file: true })],
      });
      out.push({
        ...item('limit', 'Limit', `How much ${app.label} and its plugins may keep together. An upload past it is refused and says why.`, 'select', 'basic', String(u.limit)),
        options: [...new Set([...FILES_CHOICES.limitGb.map((g) => g * GB), u.limit])].sort((a, b) => a - b).map((bytes) => ({ ...act(`limit-${bytes}`, sayBytes(bytes), FILES_COMMANDS.limit, { app: app.id, bytes }), on: bytes === u.limit, ...(bytes === FILES_DEFAULTS.limitBytes ? { hint: 'The default' } : {}) })),
      });
      out.push({
        ...item('biggest', 'Biggest files', all.length ? 'Delete moves a file to the trash.' : 'No files yet.', 'list', 'basic', String(all.length)),
        rows: [...all].sort((a, b) => b.size - a.size).slice(0, 5).map((f) => ({ id: f.id, label: f.name, text: `${sayBytes(f.size)} · ${f.kind} · ${f.at.slice(0, 10)}${f.owner.startsWith('plugins/') ? ` · ${f.owner.replace('plugins/', 'plugin ')}` : ''}`, actions: [act(`delete-${f.id}`, 'Delete', FILES_COMMANDS.delete, { owner: f.owner, id: f.id })] })),
      });
      out.push({
        ...item('trash', 'Trash', trash.length ? `${trash.length} file${trash.length === 1 ? '' : 's'}, ${sayBytes(u.trash)}. A file stays ${FILES_TRASH_DAYS} days, then it is gone for good.` : `Empty. A deleted file stays here ${FILES_TRASH_DAYS} days.`, 'list', 'basic', String(trash.length)),
        rows: [...trash].sort((a, b) => (b.trashedAt ?? '').localeCompare(a.trashedAt ?? '')).slice(0, 10).map((f) => ({
          id: f.id, label: f.name, text: `${sayBytes(f.size)} · goes ${String(f.goesAt ?? '').slice(0, 10)}`,
          actions: [act(`restore-${f.id}`, 'Restore', FILES_COMMANDS.restore, { owner: f.owner, id: f.id }), act(`purge-${f.id}`, 'Delete for good', FILES_COMMANDS.purge, { owner: f.owner, id: f.id }, { confirm: `"${f.name}" would be gone for good.` })],
        })),
        ...(trash.length ? { actions: [act('trash-empty', 'Empty the trash', FILES_COMMANDS.empty, { app: app.id }, { confirm: `Emptying the trash of ${app.label} removes ${sayBytes(u.trash)} for good.` })] } : {}),
      });
      if (o.mine) {
        // a user's own: what their account takes over every app, against the room Brett gave it
        const me = await files.mine();
        const st = await files.admin.settings();
        const room = st.userLimits[me.user] ?? st.userLimitBytes;
        out[0] = { ...out[0]!, value: `${sayBytes(u.total)} here`, hint: `${out[0]!.hint} Your account uses ${sayBytes(me.total)} of its ${sayBytes(room)}.` };
        return { id: FILES_SECTION, label: 'Files', part: settingsPart(FILES_SECTION), settings: [out[0]!, ...out.slice(2)] };
      }
      const s = await files.admin.settings();
      out.push({
        ...item('warn', 'Warn me at', 'A warning is told once when an app passes this much of its limit, or files pass this much of the room they may take on the server.', 'select', 'basic', String(s.warnAtPercent)),
        options: [...new Set([...FILES_CHOICES.warnAtPercent, s.warnAtPercent])].sort((a, b) => a - b).map((p) => ({ ...act(`warn-${p}`, `${p} %`, FILES_COMMANDS.warn, { percent: p }), on: p === s.warnAtPercent })),
      });
      const sp = await files.admin.space();
      out.push(item('server', 'Server', `Files of every app take ${sayBytes(sp.used)}${sp.retired ? `, and ${sayBytes(sp.retired)} is set aside from uninstalled apps` : ''}.${sp.hold ? ' A backup is being taken now.' : ''}`, 'info', 'developer', `${sayBytes(sp.free)} free of ${sayBytes(sp.total)}`));
      out.push({
        ...item('reserve', 'Keep free on the server', 'An upload that would leave the server less room than this is refused and says why.', 'select', 'administrator', String(s.reserveBytes)),
        options: [...new Set([...FILES_CHOICES.reserveGb.map((g) => g * GB), s.reserveBytes])].sort((a, b) => a - b).map((bytes) => ({ ...act(`reserve-${bytes}`, sayBytes(bytes), FILES_COMMANDS.reserve, { gb: bytes / GB }), on: bytes === s.reserveBytes })),
      });
      // (the two lists below ask the service to look through the volume: only when their level shows them)
      const warned = shown('developer') ? await files.admin.warnings() : [];
      out.push({
        ...item('warnings', 'Warnings', warned.length ? 'The newest first.' : 'None.', 'list', 'developer', String(warned.length)),
        rows: warned.slice(0, 5).map((w) => ({ id: w.id, label: w.at.slice(0, 16).replace('T', ' '), text: w.message, actions: [] })),
        ...(warned.length ? { actions: [act('warnings-clear', 'Clear', FILES_COMMANDS.warningsClear, {})] } : {}),
      });
      const lost = shown('administrator') ? await files.admin.orphans() : { orphans: [], missing: [] };
      out.push({
        ...item('orphans', 'Files nobody refers to', lost.orphans.length || lost.missing.length ? `${lost.orphans.length} with no record${lost.missing.length ? `, and ${lost.missing.length} record${lost.missing.length === 1 ? '' : 's'} whose file is not there` : ''}. They are listed, never removed by themselves.` : 'None.', 'list', 'administrator', String(lost.orphans.length)),
        rows: lost.orphans.slice(0, 10).map((x) => ({ id: `${x.owner}/${x.id}`, label: x.id, text: `${sayBytes(x.bytes)} · ${x.owner} · ${x.why}`, actions: [act(`orphan-${x.id}`, 'Remove', FILES_COMMANDS.orphanRemove, { owner: x.owner, user: x.user, id: x.id }, { confirm: 'Those bytes have no record and would be gone for good.' })] })),
      });
    } catch (e) {
      // the store or its service is away: the section says so instead of the screen failing
      return { id: FILES_SECTION, label: 'Files', part: settingsPart(FILES_SECTION), settings: [item('use', 'Space used', e instanceof Error ? e.message : 'The file store did not answer.', 'info', 'simple', 'Not available now')] };
    }
    return { id: FILES_SECTION, label: 'Files', part: settingsPart(FILES_SECTION), settings: out };
  };

  return { specs, section };
}
