/**
 * The plugins this host ships, as the shell's plugin loader takes them (amberx-plugin@1, `PluginSource`).
 *
 * `files.ts` reads each folder's manifest and the text of its code, so the loader checks the contract before anything
 * runs. The code itself is the folder's `index.ts`, bundled into the image by esbuild (the import below names every
 * `plugins/<folder>/index.ts` at build time) and imported as it is from a checkout. This file names no plugin: a new
 * folder in `apps/devconsole/plugins` is all it takes.
 *
 * A plugin may keep its code in sub-folders (`build-studio/screen/plans.ts`): `index.ts` imports them as it imports any
 * file of its own, esbuild follows those imports into the bundle, and `files.ts` hands the loader every file of the
 * folder, sub-folders included, so the contract checks them all.
 *
 * Every plugin's context answers `amberx.claude.ask` (claude-ask.ts): Claude on Brett's subscription, never an API
 * key. The shell itself is made in main.ts; the ask is hooked in here, where every plugin's code is loaded, so each
 * command and `start` of a plugin gets a context whose `run` answers it and hands every other command to the shell.
 */
import type { PluginContext, PluginModule, PluginSource } from '../../../framework/core/amberx-plugin-contract';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { HostPluginFiles } from './files';
import { createClaudeAsk, withClaudeAsk, type ClaudeAsk } from './claude-ask';

const FOLDER_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ENTRY = 'index.ts';

/**
 * Load one folder's code. Only `index.ts`: an `entry` naming another file is refused, never guessed at. `root` is for
 * tests only (a plugin made for a test, outside this app's plugins folder); the host never passes it.
 */
async function loadFolder(f: HostPluginFiles, root: string | undefined, claude: () => ClaudeAsk): Promise<PluginModule> {
  if (!FOLDER_RE.test(f.folder)) throw new Error(`"${f.folder}" is not a plugin folder name`);
  const entry = f.manifest && typeof f.manifest === 'object' ? (f.manifest as { entry?: unknown }).entry : undefined;
  if (entry !== undefined && entry !== ENTRY) throw new Error(`${f.folder}: this host loads a plugin from ${ENTRY} only (its manifest names ${String(entry)})`);
  const mod = (root ? await import(pathToFileURL(join(root, f.folder, ENTRY)).href) : await import(`../plugins/${f.folder}/index.ts`)) as Record<string, unknown>;
  const out: PluginModule = {};
  if (mod.commands && typeof mod.commands === 'object') {
    out.commands = Object.fromEntries(Object.entries(mod.commands as NonNullable<PluginModule['commands']>)
      .map(([k, fn]) => [k, typeof fn === 'function' ? (args: Record<string, unknown>, ctx: PluginContext) => fn(args, withClaudeAsk(ctx, claude)) : fn]));
  }
  if (typeof mod.start === 'function') { const start = mod.start as NonNullable<PluginModule['start']>; out.start = (ctx) => start(withClaudeAsk(ctx, claude)); }
  if (typeof mod.stop === 'function') out.stop = mod.stop as PluginModule['stop'];
  return out;
}

/**
 * `claude` is for tests only (a made-up Claude); the host passes none and gets the host's Claude sign-ins, made on the
 * first ask and shared by every plugin. `log` gets the ask's plain lines (never a sign-in).
 */
export function pluginSource(folders: readonly HostPluginFiles[], o: { root?: string; claude?: ClaudeAsk; log?: (line: string) => void } = {}): PluginSource {
  let made: ClaudeAsk | null = o.claude ?? null;
  const claude = () => (made ??= createClaudeAsk({ log: o.log ?? ((line) => console.log(line)) }));
  return () => folders.map((f) => ({ folder: f.folder, manifest: f.manifest, files: { ...f.files }, load: () => loadFolder(f, o.root, claude) }));
}

/** The folders of the plugins that stand on their own: a valid-looking manifest that names no app. Each is its own app on the desktop. */
export function standaloneFolders(folders: readonly HostPluginFiles[]): string[] {
  return folders.filter((f) => FOLDER_RE.test(f.folder) && !!f.manifest && typeof f.manifest === 'object' && (f.manifest as { app?: unknown }).app === undefined).map((f) => f.folder).sort();
}
