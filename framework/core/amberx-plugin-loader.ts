/**
 * amberx-plugin-loader@1: the AmberX shell's plugin loader. It loads plugins the way the plugin contract says, and
 * no other way.
 *
 * The contract (amberx-plugin@1) is written in `AMBERX-PLUGIN-CONTRACT.md` and checked by
 * `amberx-plugin-contract.ts`: one folder per plugin, a manifest (`plugin.json`) that says everything it adds (its
 * nav entry, commands, settings, data tables, events), no code from outside its folder, nothing stored by itself.
 * A plugin talks to the rest only through its bus (`amberx-plugin-bus.ts`): the shell's registered commands and
 * events, carrying data only. A command of a plugin that is not there answers `not_available` and breaks nothing.
 *
 * What the loader does with it:
 *   load       checks the contract first; a refused or failed load adds nothing. One plugin failing to load never
 *              stops the others
 *   context    hands the plugin everything it gets (`PluginContext`): the engines, its settings, its tables and its
 *              bus. Its settings and tables live under its own owner (`plugins/<id>`) in Postgres on axHub: the
 *              shell's database (`shell.db`: a row per setting, a row per table row), or the view of axHub's
 *              Postgres the host gives instead (`store`). No file is ever written. The loader makes the commands
 *              that show, change and reset its settings, so every setting works by voice too
 *   unload     turns it off: its commands, listeners, nav entry and tile go and its bus closes; its data stays for
 *              when it comes back
 *   uninstall  removes it: all of the above, and every setting and table row it ever saved
 *   leftovers  says what of a plugin is still there (the test of an uninstall is that this comes back empty)
 *
 * Pure: no DOM, no React, no file system. The host hands the loader the folders it found (`PluginSource`): each
 * folder's parsed manifest, the text of its files (so the contract can be checked) and a way to load its code.
 * Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import {
  SHELL_FRAME, ShellError, shellFailure,
  type AmberxShell, type ShellAppSpec, type ShellCommandSpec, type ShellContext, type ShellResult, type ShellStore,
} from './amberx-shell';
import { createPluginBus, type PluginBus } from './amberx-plugin-bus';
import {
  PLUGIN_MANIFEST, PLUGIN_SETTINGS_DOC, PLUGIN_TABLES_DIR, SETTINGS_COMMANDS, SETTINGS_EVENT,
  checkPlugin, coerceSettingValue, isPluginId, pluginModuleProblems, settingValueProblem,
  type AllowImport, type PluginContext, type PluginFolder, type PluginManifest, type PluginModule, type PluginRun, type PluginSettings,
  type PluginSource, type PluginTable,
} from './amberx-plugin-contract';
import { sameSettingValue, type SettingValue } from './settings-list';

/** The shell's command that opens the settings page of an app or a plugin (settings-page@1), where the host has it. */
export const SETTINGS_PAGE_COMMAND = 'amberx.settings.show';

// The contract is its own file; the loader hands it on, so a host needs one import.
export * from './amberx-plugin-contract';
export { BUS_FRAME, createPluginBus, plainData, type PluginBus } from './amberx-plugin-bus';

export const LOADER_FRAME = 'amberx-plugin-loader@1';

const ROW_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** One owner's view of the store on axHub, with the listing an uninstall needs (data-store@1 `ownerStore`). */
export interface PluginStore extends ShellStore {
  list(opts?: { prefix?: string; after?: string }): Promise<{ items: Array<{ path: string }>; next?: string }>;
}
export type PluginStoreSource = (owner: string) => PluginStore | null | undefined;

export interface PluginNavEntry { plugin: string; app?: string; label: string; icon?: string; group?: string; command: string; address: string }
export interface LoadedPlugin { id: string; folder: string; label: string; version: string; app?: string }
export interface PluginReport { folder: string; id: string | null; ok: boolean; loaded: boolean; problems: string[] }
export interface PluginLeftovers { id: string; clean: boolean; loaded: boolean; installed: boolean; commands: string[]; nav: boolean; data: string[] | null }

export interface PluginLoader {
  readonly frame: typeof LOADER_FRAME;
  /** every folder the host has, with what is wrong with it (nothing is loaded) */
  scan(): Promise<PluginReport[]>;
  load(folder: string): Promise<ShellResult>;
  /** load every folder; one that is refused or fails is reported and the others still load */
  loadAll(): Promise<ShellResult>;
  /** turn a plugin off: everything it added goes, its saved data stays */
  unload(id: string): Promise<ShellResult>;
  /** remove a plugin: everything it added and everything it saved */
  uninstall(id: string): Promise<ShellResult>;
  plugins(): LoadedPlugin[];
  /** the navigation entries of the loaded plugins, optionally one app's */
  nav(app?: string): PluginNavEntry[];
  leftovers(id: string): Promise<PluginLeftovers>;
  /** resolves once nothing is being cleaned up (a plugin that left with its app has its data removed in the background) */
  idle(): Promise<void>;
  /** stop listening to the shell */
  dispose(): void;
}

/* ================================================================== the loader */

interface Loaded { manifest: PluginManifest; folder: string; module: PluginModule }

export function createPluginLoader(o: { shell: AmberxShell; source: PluginSource; store?: PluginStoreSource; allowImports?: readonly AllowImport[] }): PluginLoader {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const loaded = new Map<string, Loaded>();
  const contexts = new Map<string, { ctx: PluginContext; bus: PluginBus }>();
  /** ids the loader itself is taking out of the shell right now */
  const leaving = new Set<string>();
  let cleaning: Promise<void> = Promise.resolve();

  const ok = (data: Record<string, unknown>): ShellResult => ({ ...data, $axf: SHELL_FRAME, ok: true });
  const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const storeOf = (id: string): PluginStore => {
    // the host's own view when it gives one, else the shell's database: Postgres on axHub either way
    const s = o.store ? o.store(`plugins/${id}`) : shell.db ? shell.db.store(`plugins/${id}`) : null;
    if (!s) throw new ShellError('not_available', `plugins/${id}: the store on axHub is not available here`);
    return s;
  };

  /** Every key in a plugin's part of the store. */
  const keysOf = async (id: string, prefix = ''): Promise<string[]> => {
    const store = storeOf(id);
    const out: string[] = [];
    let after = '';
    for (;;) {
      const page = await store.list({ prefix, ...(after ? { after } : {}) });
      for (const i of page.items) out.push(i.path);
      if (!page.next || page.next === after) break;
      after = page.next;
    }
    return out;
  };
  /** Remove everything a plugin saved; answers how many keys went, or null where there is no store to hold any. */
  const purge = async (id: string): Promise<number | null> => {
    let keys: string[];
    try { keys = await keysOf(id); } catch (e) {
      if (e instanceof ShellError && e.code === 'not_available') return null;
      throw e;
    }
    // The shell's own database: the plugin's schema and role go, after a backup that can be restored (amberx-db@1).
    // Only its own: its app's schema and every other plugin's stay as they are.
    if (!o.store && typeof shell.db?.uninstall === 'function') { await shell.db.uninstall(`plugins/${id}`); return keys.length; }
    const store = storeOf(id);
    for (const k of keys) await store.delete(k);
    return keys.length;
  };

  /** Drop what a plugin was handed: its bus closes, so code that kept it can do nothing with it. */
  const forget = (id: string) => {
    contexts.get(id)?.bus.close();
    contexts.delete(id);
  };

  /* ---------------------------------------------------------------- what a plugin gets */

  const settingsOf = (m: PluginManifest, emit: (event: string, data?: unknown) => void): PluginSettings => {
    const specs = m.settings ?? [];
    const spec = (key: string) => {
      const s = specs.find((x) => x.key === key);
      if (!s) throw new ShellError('invalid', `"${m.id}" has no setting "${key}"`);
      return s;
    };
    const saved = async (): Promise<Record<string, unknown>> => {
      const doc = await storeOf(m.id).value(PLUGIN_SETTINGS_DOC, null);
      return isObj(doc) ? doc : {};
    };
    // only what the manifest names, of the right type, and different from the default is ever kept
    const kept = (doc: Record<string, unknown>) => Object.fromEntries(specs.filter((s) => s.key in doc && !settingValueProblem(s, doc[s.key]) && !sameSettingValue(doc[s.key], s.default)).map((s) => [s.key, doc[s.key]]));
    const write = async (doc: Record<string, unknown>) => {
      const next = kept(doc);
      if (Object.keys(next).length) await storeOf(m.id).set(PLUGIN_SETTINGS_DOC, next);
      else if ((await storeOf(m.id).value(PLUGIN_SETTINGS_DOC, null)) !== null) await storeOf(m.id).delete(PLUGIN_SETTINGS_DOC);
    };
    const all = async () => {
      const doc = kept(await saved());
      return Object.fromEntries(specs.map((s) => [s.key, (s.key in doc ? doc[s.key] : s.default) as SettingValue]));
    };
    return Object.freeze({
      all,
      get: async (key: string) => { spec(key); return (await all())[key] as SettingValue; },
      set: async (key: string, value: unknown) => {
        const s = spec(key);
        const v = coerceSettingValue(s, value);
        const problem = settingValueProblem(s, v);
        if (problem) throw new ShellError('invalid', problem);
        await write({ ...(await saved()), [key]: v });
        emit(SETTINGS_EVENT, { key, value: v });
        return v as SettingValue;
      },
      reset: async (key?: string) => {
        if (key !== undefined) spec(key);
        const doc = key === undefined ? {} : await saved();
        if (key !== undefined) delete doc[key];
        await write(doc);
        emit(SETTINGS_EVENT, key === undefined ? {} : { key, value: spec(key).default });
      },
    });
  };

  const tableOf = (m: PluginManifest, id: string): PluginTable => {
    if (!(m.tables ?? []).some((t) => t.id === id)) throw new ShellError('invalid', `"${m.id}" has no table "${id}" in its ${PLUGIN_MANIFEST}`);
    const dir = `${PLUGIN_TABLES_DIR}/${id}/`;
    const key = (row: string) => {
      if (typeof row !== 'string' || !ROW_RE.test(row)) throw new ShellError('invalid', `row id "${String(row)}" must be letters, digits, dashes and underscores`);
      return `${dir}${row}.json`;
    };
    return Object.freeze({
      get: async (row: string) => storeOf(m.id).value(key(row), null),
      put: async (row: string, data: unknown) => { await storeOf(m.id).set(key(row), data); },
      delete: async (row: string) => { const k = key(row); if ((await storeOf(m.id).value(k, null)) !== null) await storeOf(m.id).delete(k); },
      rows: async () => (await keysOf(m.id, dir)).map((p) => p.slice(dir.length).replace(/\.json$/, '')),
    });
  };

  const contextOf = (m: PluginManifest, sctx: ShellContext): PluginContext => {
    const have = contexts.get(m.id);
    if (have) return have.ctx;
    const tables = new Map<string, PluginTable>();
    // the plugin's only way to anything that is not its own
    const bus = createPluginBus({ id: m.id, shell: sctx, ...(m.events ? { events: m.events.map((e) => e.id) } : {}) });
    const ctx: PluginContext = Object.freeze({
      id: m.id,
      engines: sctx.engines,
      settings: settingsOf(m, sctx.emit),
      table: (id: string) => {
        let t = tables.get(id);
        if (!t) tables.set(id, (t = tableOf(m, id)));
        return t;
      },
      files: sctx.files,
      run: bus.run, on: bus.on, emit: bus.emit,
    });
    contexts.set(m.id, { ctx, bus });
    return ctx;
  };

  /** The commands the loader makes for a plugin's settings: show, change (by key or by saying it), reset. */
  const settingsCommands = (m: PluginManifest, ctxOf: (sctx: ShellContext) => PluginContext): ShellCommandSpec[] => {
    const specs = m.settings ?? [];
    // a plugin that lists none has nothing to show, change or reset by key; its page (Appearance where it is opened on its own, Show on desktop) is the shell's
    if (!specs.length) return [];
    const name = m.label.trim();
    const find = (words: unknown) => {
      const w = cleanPhrase(words);
      return specs.find((s) => s.key === words) ?? specs.find((s) => cleanPhrase(s.label) === w || cleanPhrase(s.key) === w);
    };
    return [
      {
        id: SETTINGS_COMMANDS.show, label: `${name} settings`, group: 'Settings', phrases: [`${name} settings`, `show ${name} settings`, `open ${name} settings`],
        effect: 'read', takes: '{ quiet?: true } (quiet: answer the list without opening the settings page)',
        run: async (args, sctx) => {
          const values = await ctxOf(sctx).settings.all();
          // its settings page (settings-page@1) opens where the shell makes one; a shell without it answers the list alone
          // (`quiet`: the page itself asking for the values)
          const page = args.quiet === true ? shellFailure('not_available', 'not asked') : await sctx.run(SETTINGS_PAGE_COMMAND, { owner: m.id });
          // a key kept on axHub is never sent to a screen: only whether one is set
          // (no levels: a level an old manifest still names is left out of the answer, and every setting is in it)
          return {
            plugin: m.id, ...(page.ok ? { page: true, app: page.app } : {}),
            settings: specs.map(({ level: _retired, ...s }) => ({ ...s, value: s.type === 'secret' ? '' : values[s.key], ...(s.type === 'secret' ? { set: values[s.key] !== '' } : {}) })),
          };
        },
      },
      {
        id: SETTINGS_COMMANDS.set, label: `Change a ${name} setting`, group: 'Settings', phrases: [`set ${name} *`, `change ${name} *`],
        effect: 'change', takes: '{ key, value }',
        run: async (args, sctx) => {
          let key = args.key, value = args.value;
          if (key === undefined && typeof args.words === 'string') {
            // "<the setting> to <the value>"
            const at = args.words.lastIndexOf(' to ');
            if (at > 0) { key = args.words.slice(0, at); value = args.words.slice(at + 4); }
          }
          const s = find(key);
          if (!s) throw new ShellError('not_available', `"${m.id}" has no setting "${String(key ?? args.words ?? '')}"`);
          const now = await ctxOf(sctx).settings.set(s.key, value);
          return { plugin: m.id, key: s.key, value: s.type === 'secret' ? '' : now, ...(s.type === 'secret' ? { set: now !== '' } : {}) };
        },
      },
      {
        id: SETTINGS_COMMANDS.reset, label: `Reset ${name} settings`, group: 'Settings', phrases: [`reset ${name} settings`],
        effect: 'change', takes: '{ key? } (no key: every setting of it goes back to its default)',
        run: async (args, sctx) => {
          const s = args.key === undefined ? undefined : find(args.key);
          if (args.key !== undefined && !s) throw new ShellError('not_available', `"${m.id}" has no setting "${String(args.key)}"`);
          await ctxOf(sctx).settings.reset(s?.key);
          const now = await ctxOf(sctx).settings.all();
          return { plugin: m.id, settings: Object.fromEntries(specs.map((x) => [x.key, x.type === 'secret' ? '' : now[x.key]])) };
        },
      },
    ];
  };

  /* ---------------------------------------------------------------- folders */

  const folders = async (): Promise<PluginFolder[]> => [...(await o.source())].sort((a, b) => String(a.folder).localeCompare(String(b.folder)));
  const problemsOf = (f: PluginFolder, all: PluginFolder[]): string[] => [
    ...(all.filter((x) => x.folder === f.folder).length > 1 ? [`folder "${f.folder}" is there twice: one instance per plugin`] : []),
    ...checkPlugin(f, { allow: o.allowImports }).findings.map((x) => x.message),
  ];

  async function scan(): Promise<PluginReport[]> {
    const all = await folders();
    return all.map((f) => {
      const problems = problemsOf(f, all);
      const id = isObj(f.manifest) && typeof f.manifest.id === 'string' ? f.manifest.id : null;
      return { folder: f.folder, id, ok: !problems.length, loaded: id !== null && loaded.get(id)?.folder === f.folder, problems };
    });
  }

  async function loadFolder(f: PluginFolder, all: PluginFolder[]): Promise<ShellResult> {
    const problems = problemsOf(f, all);
    if (problems.length) return shellFailure('invalid', `plugin "${f.folder}" breaks the plugin contract: ${problems.join('; ')}`);
    const m = f.manifest as PluginManifest;
    if (loaded.has(m.id)) return shellFailure('invalid', `"${m.id}" is already loaded: one instance per plugin`);
    let mod: PluginModule;
    try { mod = await f.load(); } catch (e) { return shellFailure('failed', `plugin "${m.id}" could not be loaded: ${said(e)}`); }
    const wrong = pluginModuleProblems(m, mod);
    if (wrong.length) return shellFailure('invalid', `plugin "${m.id}" breaks the plugin contract: ${wrong.join('; ')}`);
    if (loaded.has(m.id)) return shellFailure('invalid', `"${m.id}" is already loaded: one instance per plugin`);

    const ctxOf = (sctx: ShellContext) => contextOf(m, sctx);
    const spec: ShellAppSpec = {
      id: m.id, label: m.label, ...(m.icon ? { icon: m.icon } : {}),
      ...(m.app ? { kind: 'plugin' as const, app: m.app, ...(m.desktop !== undefined ? { desktop: m.desktop } : {}) } : { kind: 'app' as const }),
      ...(m.single === true ? { single: true } : {}),
      ...(m.titleBar && typeof m.titleBar === 'object' ? { titleBar: m.titleBar as unknown as Record<string, unknown> } : {}),
      ...(m.layout && typeof m.layout === 'object' ? { layout: m.layout as unknown as Record<string, unknown> } : {}),
      commands: [
        ...(m.commands ?? []).map((c): ShellCommandSpec => {
          const runIt = (mod.commands ?? {})[c.id] as PluginRun;
          return { id: c.id, label: c.label, ...(c.phrases ? { phrases: c.phrases } : {}), ...(c.address ? { address: c.address } : {}), ...(c.group ? { group: c.group } : {}), ...(c.effect ? { effect: c.effect } : {}), ...(c.takes ? { takes: c.takes } : {}), run: (args, sctx) => runIt(args, ctxOf(sctx)) };
        }),
        ...settingsCommands(m, ctxOf),
      ],
      start: (sctx) => { mod.start?.(ctxOf(sctx)); },
      stop: () => { mod.stop?.(); },
    };
    const r = shell.install(spec);
    if (!r.ok) { forget(m.id); return r; }
    loaded.set(m.id, { manifest: m, folder: f.folder, module: mod });
    return ok({ plugin: m.id, commands: r.commands, nav: nav().filter((n) => n.plugin === m.id) });
  }

  async function load(folder: string): Promise<ShellResult> {
    const all = await folders();
    const f = all.find((x) => x.folder === folder);
    if (!f) return shellFailure('not_available', `there is no plugin folder "${String(folder)}"`);
    return loadFolder(f, all);
  }

  async function loadAll(): Promise<ShellResult> {
    const all = await folders();
    // a plugin that belongs to an app waits for the apps; nothing else orders them, since none needs another
    const belongs = (f: PluginFolder) => Number(isObj(f.manifest) && f.manifest.app !== undefined);
    const done: string[] = [];
    const refused: Array<{ folder: string; code: string; message: string }> = [];
    for (const f of [...all].sort((a, b) => belongs(a) - belongs(b))) {
      if (isObj(f.manifest) && typeof f.manifest.id === 'string' && loaded.get(f.manifest.id)?.folder === f.folder) continue;
      let r: ShellResult;
      try { r = await loadFolder(f, all); } catch (e) { r = shellFailure('failed', said(e)); }
      if (r.ok) done.push(String(r.plugin)); else refused.push({ folder: f.folder, code: r.code, message: r.message });
    }
    return ok({ loaded: done, refused });
  }

  /** Take a plugin (and the plugins that leave with it) out of the shell; answers what the shell said and who left. */
  const takeOut = async (id: string): Promise<{ r: ShellResult; gone: string[] }> => {
    const gone = [...[...loaded.values()].filter((l) => l.manifest.app === id).map((l) => l.manifest.id), id];
    for (const g of gone) leaving.add(g);
    let r: ShellResult;
    try { r = await shell.uninstall(id); } finally { for (const g of gone) leaving.delete(g); }
    // gone from the shell, or never in it: either way the loader holds it no longer
    for (const g of gone) { loaded.delete(g); forget(g); }
    return { r, gone };
  };

  async function unload(id: string): Promise<ShellResult> {
    if (!loaded.has(id)) return shellFailure('not_available', `plugin "${String(id)}" is not loaded`);
    const { r, gone } = await takeOut(id);
    if (!r.ok && r.code !== 'not_available') return r;
    return ok({ unloaded: gone, data: 'kept' });
  }

  async function uninstall(id: string): Promise<ShellResult> {
    if (!isPluginId(id)) return shellFailure('invalid', `"${String(id)}" is not a plugin id`);
    await cleaning;
    let removed: string[] = [];
    let trouble: ShellResult | null = null;
    if (loaded.has(id)) {
      const { r, gone } = await takeOut(id);
      removed = gone;
      if (!r.ok && r.code !== 'not_available') trouble = r;
    } else if (shell.apps().some((a) => a.id === id)) {
      return shellFailure('invalid', `"${id}" was not installed by the plugin loader`);
    }
    // what it saved goes too, also for a plugin that was only turned off
    let keys: number | null = 0;
    try {
      for (const x of new Set([id, ...removed])) { const n = await purge(x); keys = n === null || keys === null ? null : keys + n; }
    } catch (e) {
      return shellFailure('failed', `"${id}" was removed, but its saved data could not be cleared: ${said(e)}`);
    }
    if (trouble) return trouble;
    if (!removed.length && !keys) return shellFailure('not_available', `plugin "${id}" is not installed`);
    return ok({ removed: removed.length ? removed : [id], data: keys === null ? 'no store here' : 'removed', keys: keys ?? 0 });
  }

  function nav(app?: string): PluginNavEntry[] {
    const out: PluginNavEntry[] = [];
    for (const { manifest: m } of loaded.values()) {
      if (!m.nav || (app !== undefined && (m.app ?? m.id) !== app)) continue;
      const command = `${m.id}.${m.nav.command}`;
      const address = shell.commands(m.id).find((c) => c.id === command)?.address;
      if (!address) continue;
      out.push({ plugin: m.id, ...(m.app ? { app: m.app } : {}), label: m.nav.label, ...(m.nav.icon ? { icon: m.nav.icon } : {}), ...(m.nav.group ? { group: m.nav.group } : {}), command, address });
    }
    return out.sort((a, b) => a.label.localeCompare(b.label) || a.plugin.localeCompare(b.plugin));
  }

  async function leftovers(id: string): Promise<PluginLeftovers> {
    await cleaning;
    const commands = shell.commands(id).map((c) => c.id);
    const installed = shell.apps().some((a) => a.id === id);
    const hasNav = nav().some((n) => n.plugin === id);
    let data: string[] | null;
    try { data = await keysOf(id); } catch (e) {
      if (!(e instanceof ShellError && e.code === 'not_available')) throw e;
      data = null;
    }
    return { id, clean: !loaded.has(id) && !installed && !commands.length && !hasNav && !(data ?? []).length, loaded: loaded.has(id), installed, commands, nav: hasNav, data };
  }

  // A plugin the shell removed without the loader asking (its app was uninstalled, or the shell was told directly) is
  // gone for good: the loader forgets it and clears what it saved.
  const off = shell.on('app.uninstalled', (d) => {
    const id = isObj(d) && typeof d.id === 'string' ? d.id : '';
    if (!loaded.has(id)) return;
    if (leaving.has(id)) return; // the loader's own doing: whoever asked finishes it
    loaded.delete(id);
    forget(id);
    cleaning = cleaning.then(() => purge(id)).then(() => undefined, () => undefined);
  });

  return Object.freeze({
    frame: LOADER_FRAME,
    scan, load, loadAll, unload, uninstall,
    plugins: (): LoadedPlugin[] => [...loaded.values()].map(({ manifest: m, folder }) => ({ id: m.id, folder, label: m.label, version: m.version, ...(m.app ? { app: m.app } : {}) })).sort((a, b) => a.id.localeCompare(b.id)),
    nav, leftovers,
    idle: async () => { await cleaning; },
    dispose: () => off(),
  });
}
