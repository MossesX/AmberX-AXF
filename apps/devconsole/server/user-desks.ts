/**
 * Every user's own desktop on this host (amberx-users@1, `framework/core/amberx-users.ts`).
 *
 * The owner (Brett, a hub admin) has the console's own shell, made in `main.ts`. Every other signed-in account gets a
 * shell of its own, made here on its first request: the app registry with only the apps a user may have (the shipped
 * apps that say they are for everyone, then the ones Brett shared), their settings screens and pages, and the skin
 * preview. What it saves goes to Postgres under the account's own user id (the database reads who is asking for every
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
import type { LookAssets } from '../../../framework/core/amberx-look';
import { createPluginLoader } from '../../../framework/core/amberx-plugin-loader';
import { createAppSettings } from '../../../framework/core/amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell, type AmberxShell, type ShellCommandSpec } from '../../../framework/core/amberx-shell';
import { createSkinPreview } from '../../../framework/core/amberx-skins';
import { createUserDesks, createUsersPolicy, starterOf, userCatalog, usersCommands, type AccountApps, type UserDesks, type UserWorld, type UsersPolicyStore } from '../../../framework/core/amberx-users';
import { createSettingsPages, type SettingsOwner, type SettingsPages } from '../../../framework/core/settings-page';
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
  idleMs?: number;
  max?: number;
}): UserHost {
  const { db } = o;
  const asConsole = <T>(run: () => Promise<T>) => o.as(CONSOLE_PERSON, run);
  const policy = createUsersPolicy({ store: () => (db ? db.store(SHELL_STORE_OWNER) : null), asConsole });
  const userApps = () => userCatalog(o.apps, policy.last());
  const manifestOf = (folder: string) => o.plugins.find((f) => f.folder === folder)?.manifest as Record<string, unknown> | undefined;
  /** the plugin folders of apps for everyone: the only code a user's shell ever loads */
  const userPluginFolders = () => {
    const open = userApps();
    return o.plugins.filter((f) => { const app = (f.manifest as { app?: unknown } | null)?.app; return typeof app === 'string' && open.some((m) => m.id === app && m.plugins.includes(f.folder)); });
  };

  const desks = createUserDesks({
    idleMs: o.idleMs, max: o.max,
    make: async (): Promise<UserWorld> => {
      await policy.get();
      const shell: AmberxShell = createAmberxShell({ db, files: o.files });
      shell.extend(pageErrorCommands());
      const loader = createPluginLoader({ shell, source: pluginSource(userPluginFolders()) });
      let apps: ReturnType<typeof createAppRegistry> | null = null;
      let pages: SettingsPages | null = null;
      const defaults = createAppSettings({
        shell, assets: o.assets, info: (id) => apps?.apps().find((a) => a.id === id) ?? null, build: o.build,
        sections: async (app, shown) => (pages ? pages.sections(app, shown) : []),
        listed: { changed: async (id) => (pages ? pages.listed.changed(id) : false), reset: async (id) => { await pages?.listed.reset(id); } },
      });
      const reg = createAppRegistry({ shell, catalog: userApps, loader, starter: () => starterOf(policy.last(), userApps()) });
      apps = reg;
      pages = createSettingsPages({
        shell, settings: defaults,
        owners: (): SettingsOwner[] => [
          ...reg.apps().map((a): SettingsOwner => ({ id: a.id, label: a.name, ...(a.icon ? { icon: a.icon } : {}), kind: 'app', manifest: a })),
          ...loader.plugins().map((p): SettingsOwner => ({ id: p.id, label: p.label, kind: 'plugin', ...(p.app ? { app: p.app } : {}), manifest: manifestOf(p.folder) ?? {} })),
        ],
      });
      const skins = createSkinPreview({ shell, assets: o.assets });
      const r = await reg.restore();
      if (!r.ok) { pages.dispose(); skins.dispose(); reg.dispose(); loader.dispose(); shell.dispose(); throw new Error(r.message); }
      const ownPages = pages;
      const world: HostWorld & UserWorld = {
        shell, apps: reg, settings: ownPages, skins,
        dispose: () => { reg.dispose(); skins.dispose(); ownPages.dispose(); loader.dispose(); shell.dispose(); },
      };
      return world;
    },
  });

  const commands = usersCommands({
    policy, catalog: () => o.apps, desks,
    // every open user account and the apps on its desktop, read from that account's own rows
    accounts: () => asConsole(async (): Promise<AccountApps[]> => {
      if (!db) return [];
      const out: AccountApps[] = [];
      for (const a of await o.accounts.list()) {
        if (a.closed || a.role !== 'user') continue;
        let doc: unknown = null;
        try { doc = await db.for(a.id).store(SHELL_STORE_OWNER).value(APPS_DOC, null); } catch { doc = null; }
        const list = doc && typeof doc === 'object' && Array.isArray((doc as { apps?: unknown }).apps) ? (doc as { apps: AppManifest[] }).apps : [];
        out.push({ account: a.id, name: a.username, apps: list.filter((m) => !!m && typeof m.id === 'string' && typeof m.name === 'string') });
      }
      return out;
    }),
  });

  const users: HostUsers = {
    open: async () => (await policy.get()).open,
    world: (account) => desks.world(account) as Promise<HostWorld & UserWorld>,
    openApps: () => new Set(userApps().map((m) => m.id)),
  };
  return { policy, desks, users, commands, userApps };
}
