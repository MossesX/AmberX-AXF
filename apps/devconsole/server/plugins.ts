/**
 * The plugins this host ships, as the shell's plugin loader takes them (amberx-plugin@1, `PluginSource`).
 *
 * `files.ts` reads each folder's manifest and the text of its code, so the loader checks the contract before anything
 * runs. The code itself is the folder's `index.ts`, bundled into the image by esbuild (the import below names every
 * `plugins/<folder>/index.ts` at build time) and imported as it is from a checkout. This file names no plugin: a new
 * folder in `apps/devconsole/plugins` is all it takes.
 */
import type { PluginModule, PluginSource } from '../../../framework/core/amberx-plugin-contract';
import type { HostPluginFiles } from './files';

const FOLDER_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ENTRY = 'index.ts';

/** Load one folder's code. Only `index.ts`: an `entry` naming another file is refused, never guessed at. */
async function loadFolder(f: HostPluginFiles): Promise<PluginModule> {
  if (!FOLDER_RE.test(f.folder)) throw new Error(`"${f.folder}" is not a plugin folder name`);
  const entry = f.manifest && typeof f.manifest === 'object' ? (f.manifest as { entry?: unknown }).entry : undefined;
  if (entry !== undefined && entry !== ENTRY) throw new Error(`${f.folder}: this host loads a plugin from ${ENTRY} only (its manifest names ${String(entry)})`);
  const mod = (await import(`../plugins/${f.folder}/index.ts`)) as Record<string, unknown>;
  const out: PluginModule = {};
  if (mod.commands && typeof mod.commands === 'object') out.commands = { ...(mod.commands as PluginModule['commands']) };
  if (typeof mod.start === 'function') out.start = mod.start as PluginModule['start'];
  if (typeof mod.stop === 'function') out.stop = mod.stop as PluginModule['stop'];
  return out;
}

export function pluginSource(folders: readonly HostPluginFiles[]): PluginSource {
  return () => folders.map((f) => ({ folder: f.folder, manifest: f.manifest, files: { ...f.files }, load: () => loadFolder(f) }));
}

/** The folders of the plugins that stand on their own: a valid-looking manifest that names no app. Each is its own app on the desktop. */
export function standaloneFolders(folders: readonly HostPluginFiles[]): string[] {
  return folders.filter((f) => FOLDER_RE.test(f.folder) && !!f.manifest && typeof f.manifest === 'object' && (f.manifest as { app?: unknown }).app === undefined).map((f) => f.folder).sort();
}
