/**
 * Every voice command of the RunPod app, registered in one place: the Pods commands (`pods.ts`), the Lessons
 * commands (`lessons.ts`) and the Website commands (`website.ts`). "Stop" (the Pods group's `voice.halt`) also ends
 * whatever Website command is running, so one word stops Claude everywhere in the app.
 *
 * Each list gives how its commands are declared in plugin.json (`RUNPOD_COMMAND_MANIFEST`: id, label, effect, takes,
 * phrases, group) and what they run (`runpodCommandRuns()`, for the app's `commands`), the same way every other app
 * registers its commands (apps/devconsole/plugins/build-studio/screen/commands.ts), so each one works from a voice
 * call through axHub, by REST, by MCP and by a tap alike. An id is never registered twice.
 */
import type { PluginRun } from '../../../../../framework/core/amberx-plugin-contract';
import { LESSON_COMMANDS, LESSON_MANIFEST } from './lessons';
import { POD_COMMANDS, POD_COMMAND_IDS, POD_DESCRIPTIONS, POD_MANIFEST } from './pods';
import { stopWebsiteCommands, WEBSITE_VOICE_COMMANDS, WEBSITE_VOICE_DESCRIPTIONS, WEBSITE_VOICE_MANIFEST } from './website';

export { usePodParts, resetPodVoice, API_FIRST, POD_COMMAND_IDS, type PodParts } from './pods';
export { LESSON_COMMAND_IDS, lessonsOf } from './lessons';
export { useWebsiteParts, resetWebsiteVoice, stopWebsiteCommands, httpPageClient, WEBSITE_VOICE_IDS, type WebsiteParts, type PageClient } from './website';

/** The groups in the order they are listed. */
export const COMMAND_GROUPS = Object.freeze([
  Object.freeze({ group: 'Pods by voice', commands: POD_COMMANDS, manifest: POD_MANIFEST }),
  Object.freeze({ group: 'Lessons', commands: LESSON_COMMANDS, manifest: LESSON_MANIFEST }),
  Object.freeze({ group: 'Website by voice', commands: WEBSITE_VOICE_COMMANDS, manifest: WEBSITE_VOICE_MANIFEST }),
]);

/** Every command's plugin.json entry, in group order. */
export const RUNPOD_COMMAND_MANIFEST = Object.freeze(COMMAND_GROUPS.flatMap((g) => g.manifest as readonly Record<string, unknown>[]));

/** What each command does, in one line (the Pods and Website commands say that Claude uses RunPod's API first). */
export const RUNPOD_COMMAND_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({ ...POD_DESCRIPTIONS, ...WEBSITE_VOICE_DESCRIPTIONS });

/** Ids that are registered twice (none, or the registry is broken). */
export function duplicateIds(): string[] {
  const seen = new Set<string>(); const twice = new Set<string>();
  for (const m of RUNPOD_COMMAND_MANIFEST) { const id = String(m.id); if (seen.has(id)) twice.add(id); seen.add(id); }
  return [...twice];
}

/** Every command by local id (run as `runpod.<id>`), for the app's `commands`. */
export function runpodCommandRuns(): Record<string, PluginRun> {
  const out: Record<string, PluginRun> = {};
  for (const g of COMMAND_GROUPS) for (const c of g.commands) {
    if (out[c.id]) throw new Error(`The command "${c.id}" is registered twice.`);
    out[c.id] = c.run;
  }
  // "stop" ends the Website's running commands too, then whatever Pods command is running
  const halt = out[POD_COMMAND_IDS.halt];
  if (halt) {
    out[POD_COMMAND_IDS.halt] = async (args, ctx) => {
      const web = stopWebsiteCommands(ctx);
      const r = (await halt(args, ctx)) as Record<string, unknown>;
      if (!web.length) return r;
      const pods = Array.isArray(r?.stopped) ? (r.stopped as string[]) : [];
      const all = [...pods, ...web.map((l) => `${l} on the website`)];
      return { ...r, stopped: all, said: `Stopped ${all.map((l) => `"${l}"`).join(', ')}.` };
    };
  }
  return out;
}
