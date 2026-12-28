/**
 * Every user's own desktop on this host (amberx-users@1, `framework/core/amberx-users.ts`).
 *
 * The owner (Brett, a hub admin) has the console's own shell, made in `main.ts`. Every other signed-in account gets a
 * shell of its own, made here on its first request: the app registry with only the apps a user may have (the shipped
 * apps that say they are for everyone, then the ones Brett shared), their settings screens and pages, and the skin
 * preview, and the files of their own. What it saves goes to Postgres under the account's own user id (the database reads who is asking for every
 * statement), so its apps, tiles, dock, look and settings are its own. Its plugins are only the folders of apps for
 * everyone: none of Brett's tools is ever loaded into a user's shell.
 *
 * Brett's say over it (open or closed, the starter set, what is shared) is the `amberx.users.*` commands, added to
 * the console's shell only.
 */
import { CONSOLE_PERSON, type Accounts, type Person } from '../../../framework/core/amberx-accounts';
import { APPS_DOC, createAppRegistry, type AppManifest } from '../../../framework/core/amberx-apps';
import type { AmberxDb } from '../../../framework/core/amberx-db';
import type { AmberxFiles } from '../../../framework/core/amberx-files';
import { createFilesCommands } from '../../../framework/core/amberx-files-commands';
import type { LookAssets } from '../../../framework/core/amberx-look';
import type { PeopleDesks } from '../../../framework/core/amberx-people';
import { createPluginLoader } from '../../../framework/core/amberx-plugin-loader';
import { createAppSettings } from '../../../framework/core/amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type AmberxShell, type ShellCommandSpec } from '../../../framework/core/amberx-shell';
import { createSkinPreview } from '../../../framework/core/amberx-skins';
import { createSharedSkins, createSkinLibrary } from '../../../framework/core/amberx-skin-library';
import { createUserDesks, createUsersPolicy, starterOf, userCatalog, usersCommands, type AccountApps, type UserDesks, type UserWorld, type UsersPolicyStore } from '../../../framework/core/amberx-users';
import { createSettingsPages, type SettingsOwner, type SettingsPages } from '../../../framework/core/settings-page';
import type { TipsPolicy } from '../../../framework/core/desktop-tips';
import type { DesktopWidget } from '../../../framework/core/desktop-widgets';
import { pageErrorCommands } from '../page-errors.mjs';
import type { HostPluginFiles } from './files';
import type { HostUsers, HostWorld } from './host';
import { pluginSource } from './plugins';

export interface UserHost {
  policy: UsersPolicyStore;
  desks: UserDesks;
  /** what the host is handed (`createHost({ users })`) */
  users: HostUsers;
  /** Brett's commands (`amberx.users.*`), for the console's own shell */
  commands: ShellCommandSpec[];
  /** the apps a user may have, as of the last read of Brett's decision */
  userApps(): AppManifest[];
  /** one account's desktop and rows, for the owner's work on it (amberx-people@1) */
  peopleDesks: PeopleDesks;
}

export function createUserHost(o: {
  db: AmberxDb | null;
  /** the file store, asked when it is used */
  files?: () => AmberxFiles | null | undefined;
  /** the manifests and plugin folders the host ships, and the assets a look is compiled from */
  apps: readonly unknown[];
  plugins: readonly HostPluginFiles[];
  assets?: LookAssets;
  /** the build the host runs (About) */
  build?: () => string;
  accounts: Pick<Accounts, 'list'>;
  /** runs a part of the console's own work as the console */
  as: <T>(person: Person, run: () => Promise<T>) => Promise<T>;
  /** the owner's Tips for users (desktop-tips@1): a user's desktop only reads it */
  tips?: Pick<TipsPolicy, 'get'>;
  /** the desktop's own widgets (desktop-widget@1), the same for every desktop; which are on is each person's own */
  widgets?: () => DesktopWidget[];
  /** axHub's address: where a person changes their password */
  hub?: () => string;
  idleMs?: number;
  max?: number;
}): UserHost {
  const { db } = o;
  const asConsole = <T>(run: () => Promise<T>) => o.as(CONSOLE_PERSON, run);
  const policy = createUsersPolicy({ store: () => (db ? db.store(SHELL_STORE_OWNER) : null), asConsole });
  const userApps = () => userCatalog(o.apps, policy.last());
  const manifestOf = (folder: string) => o.plugins.find((f) => f.folder === folder)?.manifest as Record<string, unknown> | undefined;
  /** the plugin folders of apps for everyone, and the plugins on their own that are for everyone: the only code a user's shell ever loads */
  const userPluginFolders = () => {
    const open = userApps();
    return o.plugins.filter((f) => {
      const m = f.manifest as { app?: unknown; audience?: unknown } | null;
      if (m && m.app === undefined) return m.audience === 'everyone';
      return typeof m?.app === 'string' && open.some((x) => x.id === m.app && x.plugins.includes(f.folder));
    });
  };
  /** the plugins on their own for everyone (the Skin Manager): each its own icon and window on every user's desktop */
  const userDeskPlugins = () => userPluginFolders().filter((f) => (f.manifest as { app?: unknown } | null)?.app === undefined).map((f) => f.folder);

  const desks = createUserDesks({
    idleMs: o.idleMs, max: o.max,
    make: async (): Promise<UserWorld> => {
      await policy.get();
      const shell: AmberxShell = createAmberxShell({ db, files: o.files });
      shell.extend(pageErrorCommands());
      // the files of their own (amberx-files@1): every record and every byte carries their user id, and none of the
      // store's housekeeping is in a user's shell
      const store = o.files?.();
      const filesUi = store ? createFilesCommands({ shell, files: store, mine: true }) : null;
      if (filesUi) shell.extend(filesUi.specs);
      const loader = createPluginLoader({ shell, source: pluginSource(userPluginFolders()) });
      let apps: ReturnType<typeof createAppRegistry> | null = null;
      let pages: SettingsPages | null = null;
      // (a user's desktop is a desktop too: no app or plugin of theirs has Appearance, their look is their own box's)
      const defaults = createAppSettings({
        shell, desktop: true, assets: o.assets, info: (id) => apps?.apps().find((a) => a.id === id) ?? null, build: o.build,
        sections: async (app, shown) => [...(pages ? await pages.sections(app, shown) : []), ...(filesUi ? [await filesUi.section(app, shown)] : [])],
        listed: { changed: async (id) => (pages ? pages.listed.changed(id) : false), reset: async (id) => { await pages?.listed.reset(id); } },
      });
      const reg = createAppRegistry({ shell, catalog: userApps, loader, starter: () => starterOf(policy.last(), userApps()) });
      apps = reg;
      let skinsOf: ReturnType<typeof createSkinPreview> | null = null;
      pages = createSettingsPages({
        shell, settings: defaults,
        // the Appearance box at the top of Settings picks this user's own skin and side
        skins: () => skinsOf,
        // their own tips switch; whether tips come up at all for users is the owner's say, read here and never set
        tips: { who: 'user', ...(o.tips ? { policy: { get: () => o.tips!.get() } } : {}), ...(o.hub ? { hub: o.hub } : {}) },
        ...(o.widgets ? { widgets: { own: o.widgets } } : {}),
        owners: (): SettingsOwner[] => [
          ...reg.apps().map((a): SettingsOwner => ({ id: a.id, label: a.name, ...(a.icon ? { icon: a.icon } : {}), kind: 'app', manifest: a })),
          ...loader.plugins().map((p): SettingsOwner => ({ id: p.id, label: p.label, kind: 'plugin', ...(p.app ? { app: p.app } : {}), manifest: manifestOf(p.folder) ?? {} })),
        ],
      });
      // their own skins (amberx-skin-library@1): copies, favorites, hidden skins, a skin tried on; what the owner offers
      // everybody and the skin a new account starts with are read from the console's own rows, never written here
      const skinLibrary = o.assets ? createSkinLibrary({
        shell, assets: o.assets,
        shared: createSharedSkins({ store: () => (db ? db.store(SHELL_STORE_OWNER) : null), asConsole, owner: false }),
      }) : undefined;
      const skins = createSkinPreview({ shell, assets: o.assets, ...(skinLibrary ? { library: skinLibrary } : {}) });
      skinsOf = skins;
      const r = await reg.restore();
      if (!r.ok) { pages.dispose(); skins.dispose(); skinLibrary?.dispose(); reg.dispose(); loader.dispose(); shell.dispose(); throw new Error(r.message); }
      for (const folder of userDeskPlugins()) if (!loader.plugins().some((p) => p.folder === folder)) await loader.load(folder);
      const ownPages = pages;
      const world: HostWorld & UserWorld = {
        shell, apps: reg, settings: ownPages, skins, ...(skinLibrary ? { skinLibrary } : {}),
        dispose: () => { reg.dispose(); skins.dispose(); skinLibrary?.dispose(); ownPages.dispose(); loader.dispose(); shell.dispose(); },
      };
      return world;
    },
  });

  /** the apps on one account's desktop, read from that account's own rows */
  const appsOf = async (account: string): Promise<AppManifest[]> => {
    if (!db) return [];
    let doc: unknown = null;
    try { doc = await db.for(account).store(SHELL_STORE_OWNER).value(APPS_DOC, null); } catch { doc = null; }
    const list = doc && typeof doc === 'object' && Array.isArray((doc as { apps?: unknown }).apps) ? (doc as { apps: AppManifest[] }).apps : [];
    return list.filter((m) => !!m && typeof m.id === 'string' && typeof m.name === 'string');
  };

  const commands = usersCommands({
    policy, catalog: () => o.apps, desks,
    // every open user account and the apps on its desktop, read from that account's own rows
    accounts: () => asConsole(async (): Promise<AccountApps[]> => {
      const out: AccountApps[] = [];
      for (const a of db ? await o.accounts.list() : []) {
        if (a.closed || a.role !== 'user') continue;
        out.push({ account: a.id, name: a.username, apps: await appsOf(a.id) });
      }
      return out;
    }),
  });

  // The owner's work on one account (amberx-people@1). What changes a desktop runs as that account, on its own
  // shell, so it lands in its own rows and its open page shows it; what reads or removes its rows names the account.
  const onDesk = (person: Person, what: 'install' | 'uninstall', app: string) => o.as(person, async () => {
    await policy.get();
    const w = await desks.world(person.account);
    const m = userApps().find((x) => x.id === app);
    if (!m) return { ok: false, message: 'that app is not one a user may have' };
    const r = what === 'install' ? await w.apps.install(m) : await w.apps.uninstall(app);
    await w.apps.idle();
    return r.ok ? { ok: true } : { ok: false, message: r.message };
  });
  const peopleDesks: PeopleDesks = {
    apps: appsOf,
    install: (person, app) => onDesk(person, 'install', app),
    uninstall: (person, app) => onDesk(person, 'uninstall', app),
    offered: userApps,
    drop: (account) => desks.drop(account),
    async export(account) {
      const out: Record<string, Record<string, unknown>> = {};
      if (!db) return out;
      const theirs = db.for(account);
      for (const owner of await db.owners()) {
        const rows: Record<string, unknown> = {};
        try { for (const { path } of (await theirs.store(owner).list()).items) rows[path] = await theirs.store(owner).value(path, null); } catch { continue; }
        if (Object.keys(rows).length) out[owner] = rows;
      }
      return out;
    },
    async wipe(account) {
      if (!db) return 0;
      let n = 0;
      // owner by owner: the database backs each up before it goes, and the file store takes the files with it
      for (const owner of await db.owners()) { try { n += await db.for(account).uninstall(owner); } catch { /* nothing of theirs under this owner */ } }
      return n;
    },
  };

  const users: HostUsers = {
    open: async () => (await policy.get()).open,
    world: (account) => desks.world(account) as Promise<HostWorld & UserWorld>,
    openApps: () => new Set(userApps().map((m) => m.id)),
  };
  return { policy, desks, users, commands, userApps, peopleDesks };
}
