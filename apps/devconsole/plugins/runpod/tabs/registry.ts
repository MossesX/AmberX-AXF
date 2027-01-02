/**
 * The tab plugins of the RunPod app: found through the shell, checked, and listed for Add tab (runpod-tab@1).
 *
 * A tab plugin is its own build, from its own plan. Once its folder is there the host loads it like any plugin, and
 * it shows under Add tab with no change to this app: nothing here names a plugin. How one is found:
 *
 *   1. the registry asks the shell which apps are installed (`amberx.apps`: a plugin that stands on its own is one),
 *      and adds whoever said hello (`hello`, for a plugin that is part of an app);
 *   2. it runs `<id>.tab` of each, which answers `{ manifest }`. One that has no such command is not a tab plugin and is passed over in silence;
 *   3. what a plugin answers is checked (`tabManifestProblems`). A good one is listed; a bad one is refused and kept
 *      with its plain reasons (`refused()`), so the app can say why it is not under Add tab.
 *
 * There is no limit on how many plugins there are, or on how many tabs of one are open: the list is only what can
 * be added. The open tabs and their pods are the app's, not the registry's.
 *
 * Pure: no DOM, no file system, nothing stored. It imports its own contract only.
 */
import { APP_COMMANDS, APP_ID, TAB_COMMANDS, normalizeTabManifest, tabManifestProblems, tabNeedsLine, type BusRun, type TabManifest } from './contract';

/** The shell's command that lists the installed apps. */
export const APPS_COMMAND = 'amberx.apps';

/** One line of Add tab. Pressing it runs `command` with `args`. */
export interface AddTabEntry {
  plugin: string;
  label: string;
  description?: string;
  icon?: string;
  /** how many pods a tab of it asks for */
  pods: number;
  /** what they need, in one plain line */
  needs: string;
  command: string;
  args: { plugin: string };
}

/** A plugin that answered a tab manifest the contract refuses. */
export interface TabRefusal { plugin: string; reasons: string[] }

export interface TabRegistry {
  /** a plugin says it is there (one that is part of an app, which `amberx.apps` does not list); it is asked on the next `find` */
  hello(plugin: string): boolean;
  /** ask every installed plugin again; answers what Add tab lists and what was refused */
  find(): Promise<{ tabs: AddTabEntry[]; refused: TabRefusal[] }>;
  /** what Add tab lists, as of the last `find`: every good tab plugin, by name */
  addTab(): AddTabEntry[];
  /** the checked manifest of one listed plugin; null when it is not listed */
  manifest(plugin: string): TabManifest | null;
  /** the plugins that were refused at the last `find`, each with why */
  refused(): TabRefusal[];
}

const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The manifest inside a command's answer. It is answered as `{ manifest }`: the shell puts its own frame name on
 * every answer, so a manifest answered bare would lose its own. Pure.
 */
const answered = (r: Record<string, unknown>): unknown => r.manifest;

export function createTabRegistry(o: { run: BusRun; self?: string }): TabRegistry {
  const self = o.self ?? APP_ID;
  const hellos = new Set<string>();
  let good = new Map<string, TabManifest>();
  let bad: TabRefusal[] = [];

  const entry = (m: TabManifest): AddTabEntry => ({
    plugin: m.plugin, label: m.label, ...(m.description ? { description: m.description } : {}), ...(m.icon ? { icon: m.icon } : {}),
    pods: m.pods.length, needs: tabNeedsLine(m), command: `${self}.${APP_COMMANDS.addTab}`, args: { plugin: m.plugin },
  });
  const listed = () => [...good.values()].map(entry).sort((a, b) => a.label.localeCompare(b.label) || a.plugin.localeCompare(b.plugin));

  return {
    hello(plugin) {
      if (typeof plugin !== 'string' || !ID_RE.test(plugin) || plugin === self) return false;
      hellos.add(plugin);
      return true;
    },
    async find() {
      const ids = new Set<string>(hellos);
      const apps = await o.run(APPS_COMMAND).catch(() => ({ ok: false }) as { ok: boolean; [k: string]: unknown });
      if (apps.ok && Array.isArray(apps.apps)) for (const a of apps.apps) if (isObj(a) && typeof a.id === 'string' && ID_RE.test(a.id)) ids.add(a.id);
      ids.delete(self);
      const nextGood = new Map<string, TabManifest>();
      const nextBad: TabRefusal[] = [];
      for (const id of [...ids].sort()) {
        let r: { ok: boolean; [k: string]: unknown };
        try { r = await o.run(`${id}.${TAB_COMMANDS.manifest}`); } catch (e) { r = { ok: false, code: 'failed', message: e instanceof Error ? e.message : String(e) }; }
        if (!isObj(r)) continue;
        if (!r.ok) {
          // no such command (or the plugin is off): not a tab plugin, and nothing to say about it
          if (r.code === 'not_available') { hellos.delete(id); continue; }
          nextBad.push({ plugin: id, reasons: [`It could not say what its pods need: ${typeof r.message === 'string' && r.message ? r.message : 'its "tab" command failed'}`] });
          continue;
        }
        const raw = answered(r);
        const reasons = tabManifestProblems(raw, { plugin: id });
        if (reasons.length) nextBad.push({ plugin: id, reasons });
        else nextGood.set(id, normalizeTabManifest(raw as TabManifest));
      }
      good = nextGood;
      bad = nextBad;
      return { tabs: listed(), refused: bad.map((b) => ({ plugin: b.plugin, reasons: [...b.reasons] })) };
    },
    addTab: listed,
    manifest: (plugin) => good.get(plugin) ?? null,
    refused: () => bad.map((b) => ({ plugin: b.plugin, reasons: [...b.reasons] })),
  };
}
