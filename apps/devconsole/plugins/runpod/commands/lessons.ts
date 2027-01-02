/**
 * The Lessons tab's commands (local ids, run as `runpod.<id>`): next, back, repeat and why, by a tap, by voice from
 * the phone, by REST and by MCP alike. They run at once, with no yes: none of them spends money or changes RunPod.
 *
 * Exported as a list (`LESSON_COMMANDS`): each entry is how it is declared in plugin.json (id, label, effect, takes,
 * phrases, group) and what it runs (`run(args, ctx)`). The app registers every tab's commands in one place.
 *
 * The place of each person is kept by the lessons store on axHub (`../lessons/store.ts`, the plugin's `lessons`
 * table); the engine is made once per plugin context and handed to the Lessons tab (`useLessons`).
 *
 * The button to go there (`lessons.go`) opens the Website at the step's page, or the Pods tab or Connect, where
 * Brett does the step himself: it never presses anything on the page it opens, and a step that costs money only
 * opens the page where he pays or says yes. Words in a step are shown and read out, never run.
 */
import type { PluginContext, PluginRun } from '../../../../../framework/core/amberx-plugin-contract';
import { createLessonEngine, currentLessons, useLessons, type GoTarget, type LessonAnswer, type LessonEngine } from '../lessons/engine';
import { createLessonStore, EDITABLE_FIELDS } from '../lessons/store';
import { openWebsiteAt } from '../website/viewer';
import { lessonBlocks } from '../tabs/lessons';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Args = Record<string, unknown>;

const APP = 'runpod';

/** The Lessons commands' local ids. */
export const LESSON_COMMAND_IDS = Object.freeze({
  view: 'lessons.view', next: 'lessons.next', back: 'lessons.back', repeat: 'lessons.repeat', why: 'lessons.why',
  step: 'lessons.step', restart: 'lessons.restart', go: 'lessons.go', edit: 'lessons.edit', reset: 'lessons.reset-step',
} as const);

const engines = new WeakMap<PluginContext, LessonEngine>();
/** The lessons engine of a plugin context, on its own `lessons` table; the Lessons tab is handed the same one. */
export function lessonsOf(ctx: PluginContext): LessonEngine {
  let e = engines.get(ctx);
  if (!e) { e = createLessonEngine({ store: createLessonStore(ctx) }); engines.set(ctx, e); }
  if (currentLessons() !== e) useLessons(e);
  return e;
}

const str = (v: unknown, cap = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
/** Who is learning: the app is the owner's, so it is his place unless another person is named. */
const personOf = (args: Args): string => str(args.person, 120) || 'owner';
const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

/** An answer as the shell takes it: a "no" is the shell's failure, with its plain words. */
const answered = (r: LessonAnswer): Record<string, unknown> => {
  if (!r.ok) throw fail(r.code, r.said);
  const { ok: _ok, ...rest } = r;
  return { screen: APP, tab: 'lessons', ...rest };
};

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, last: 7 };
/** "step 4", "four", "the api key" → a step number or a step's name. */
function stepOf(args: Args): number | string {
  if (typeof args.n === 'number') return args.n;
  const w = str(args.step ?? args.words, 80).toLowerCase().replace(/^(?:go to |show )?(?:the )?(?:lesson |step )?/, '').replace(/^number /, '');
  const d = w.match(/^\d+$/)?.[0];
  if (d) return Number(d);
  if (w in WORD_NUMBERS) return WORD_NUMBERS[w]!;
  return w;
}

/** Go where a step is done: the Website at its page, the Pods tab, or Connect. Nothing on that page is pressed. */
async function goTo(target: GoTarget, ctx: PluginContext): Promise<{ said: string; openUrl?: string; opened: string }> {
  if (target.kind === 'website') {
    const r = await openWebsiteAt(target.address, { run: ctx.run as any });
    const openUrl = (r as any).openUrl as string | undefined;
    return { opened: `website:${target.address}`, ...(openUrl ? { openUrl } : {}), said: r.ok ? `The Website is open at ${target.address}. Do this step there yourself; nothing is pressed for you.` : str((r as any).said, 300) || `Open ${target.address} in the phone's own browser.` };
  }
  if (target.kind === 'tab') {
    await ctx.run(`${APP}.tab.show`, { tab: target.tab }).catch(() => undefined);
    return { opened: `tab:${target.tab}`, said: `The ${target.tab === 'pods' ? 'Pods' : 'Website'} tab is open. Nothing starts until you say yes.` };
  }
  await ctx.run(`${APP}.connect.show`, {}).catch(() => undefined);
  return { opened: 'connect', said: 'Connect is open. Paste the key there: it goes straight into axHub\'s secret store and is never shown again.' };
}

export interface LessonCommand {
  id: string;
  label: string;
  effect: 'read' | 'change' | 'host';
  takes?: string;
  phrases: string[];
  group: 'Lessons';
  run: PluginRun;
}

const I = LESSON_COMMAND_IDS;

/** Every Lessons command: how it is declared in plugin.json and what it runs. */
export const LESSON_COMMANDS: readonly LessonCommand[] = Object.freeze([
  { id: I.view, label: 'The Lessons tab', effect: 'host', takes: '{ width? }', phrases: ['draw the lessons tab'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => ({ screen: APP, tab: 'lessons', blocks: await lessonBlocks(lessonsOf(ctx), { narrow: typeof args.width === 'number' && args.width < 720, person: personOf(args) }) }) },
  { id: I.next, label: 'Next step', effect: 'read', phrases: ['next', 'next step', 'next lesson', 'lesson next', 'lessons next'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => answered(await lessonsOf(ctx).next(personOf(args))) },
  { id: I.back, label: 'Step back', effect: 'read', phrases: ['back', 'step back', 'previous step', 'lesson back', 'lessons back', 'go back a step'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => answered(await lessonsOf(ctx).back(personOf(args))) },
  { id: I.repeat, label: 'Say the step again', effect: 'read', phrases: ['repeat', 'repeat the step', 'lesson repeat', 'lessons repeat', 'say that again', 'where am i in the lessons'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => answered(await lessonsOf(ctx).repeat(personOf(args))) },
  { id: I.why, label: 'Why this step', effect: 'read', phrases: ['why', 'why this step', 'lesson why', 'lessons why', 'why do i do this'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => answered(await lessonsOf(ctx).why(personOf(args))) },
  { id: I.step, label: 'Go to a step', effect: 'read', takes: '{ n } or { words: "step 4" }', phrases: ['lesson step *', 'go to lesson step *', 'show lesson *'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => answered(await lessonsOf(ctx).jump(personOf(args), stepOf(args))) },
  { id: I.restart, label: 'Start the lessons again', effect: 'read', phrases: ['start the lessons again', 'lessons from the start', 'start the runpod lessons'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => answered(await lessonsOf(ctx).restart(personOf(args))) },
  { id: I.go, label: 'Go there', effect: 'read', takes: '{ which?: 1 | 2 } (which of the step\'s places; none = the first)', phrases: ['go there', 'take me there', 'lesson go there', 'open this step'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => {
      const r = await lessonsOf(ctx).here(personOf(args));
      if (!r.ok) throw fail(r.code, r.said);
      const w = Math.trunc(Number(args.which ?? (/second|two|2/.test(str(args.words)) ? 2 : 1))) || 1;
      const target = r.step.go[Math.max(0, Math.min(r.step.go.length - 1, w - 1))]!;
      const went = await goTo(target, ctx);
      return { screen: APP, tab: 'lessons', step: r.step.id, n: r.n, total: r.total, ...went };
    } },
  { id: I.edit, label: 'Change a step', effect: 'change', takes: `{ step, ${Object.keys(EDITABLE_FIELDS).join('?, ')}?, go? } (RunPod changed its site; shows at once)`, phrases: ['change lesson step *', 'edit lesson step *'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => {
      const e = lessonsOf(ctx);
      const list = await e.steps();
      const s = stepOf({ step: args.step ?? args.words });
      const id = typeof s === 'number' ? list[s - 1]?.id ?? '' : list.find((x) => x.id === s || x.title.toLowerCase() === s)?.id ?? s;
      const patch: Record<string, any> = {};
      for (const k of Object.keys(EDITABLE_FIELDS)) if (typeof args[k] === 'string') patch[k] = args[k];
      if (Array.isArray(args.go)) patch.go = args.go;
      return answered(await e.edit(id, patch, str(args.by, 120) || personOf(args)));
    } },
  { id: I.reset, label: 'Put a step back as it shipped', effect: 'change', takes: '{ step }', phrases: ['put lesson step * back', 'reset lesson step *'], group: 'Lessons',
    run: async (args: Args, ctx: PluginContext) => {
      const e = lessonsOf(ctx);
      const list = await e.steps();
      const s = stepOf({ step: args.step ?? args.words });
      const id = typeof s === 'number' ? list[s - 1]?.id ?? '' : s;
      return answered(await e.reset(id));
    } },
].map((c) => Object.freeze(c as LessonCommand)));

/** How the Lessons commands are declared in plugin.json (the list without what they run). */
export const LESSON_MANIFEST = Object.freeze(LESSON_COMMANDS.map(({ run: _run, ...m }) => Object.freeze(m)));

/** The Lessons commands by local id, for the app's `commands`. */
export const lessonCommandRuns = (): Record<string, PluginRun> => Object.fromEntries(LESSON_COMMANDS.map((c) => [c.id, c.run]));
