/**
 * Build Studio's screen, as a page@1 document (the framework's page engine, taken from the shell: `ctx.engines`).
 *
 * The shell asks for it (`build-studio.screen`, with the window's size) and draws what this answers; nothing here
 * runs in a browser. Every press on it is one of Build Studio's own commands with its arguments, so what a tap does,
 * voice, REST and MCP do too.
 *
 *   navigation   a bar with drop-downs, never tabs: Plans (Plans, By app, App list, New plan), Orchestrator (Builds,
 *                Queue, Step slots, pause and resume), Testing (Test lane, Test runs, Fix Library), Archive, Settings
 *                (the plugin's settings page, where builds at once lives; who drives the builds; the pipeline)
 *   plans        made, edited, sorted, filtered, sent, recalled and archived by a tap; a plan opens in place with its
 *                editor and its steps as rows that open
 *   orchestrator the step slots as badges in one row (free, or what runs there scrolling across, animated as its
 *                build's status), the builds in the order they run, each row opening to everything about it
 *   slots        a tap on a badge opens the dialog: every slot in a grid, the tapped one open, in focus and flashing;
 *                a row opens to everything about that run
 *   testing      the test lane, the test runs, and the Fix Library
 *   archive      search, filter, open, bring back (as a plan, pending or queued), delete for good (asked first)
 *
 * What is kept: the filters and the sort of the lists are one part of Build Studio's document on axHub (`view`).
 * What is open (a plan, a step, a dialog, the section) belongs to the running screen and starts fresh after a restart.
 *
 * This file puts the screen together. Its pieces are in `screen/`: `shared.ts` (what every piece uses), `nav.ts`,
 * `plan-menu.ts`, `plan-detail.ts`, `steps.ts`, `plans.ts`, `orchestrator.ts`, `testing.ts`, `archive.ts`,
 * `settings.ts`, `dialogs.ts` and `commands.ts`.
 */
import type { PluginContext, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import * as D from './driver';
import * as M from './model';
import { KNOBS } from './rows';
import { archiveSection } from './screen/archive';
import { after, screenCommands } from './screen/commands';
import { dialogOf } from './screen/dialogs';
import { nav, notes } from './screen/nav';
import { buildsSection, queueSection } from './screen/orchestrator';
import { appsSection, byAppSection, plansSection } from './screen/plans';
import { driverSection, pipelineSection, slotLimitNow, switchOf, type LimitDeps } from './screen/settings';
import { fixesSection, testRunsSection } from './screen/testing';
import { PLUGIN, PAGE_ADDRESS, PAGE_ASSET, SECTIONS, REFRESH_BUSY, REFRESH_IDLE, CONTAINERS, savedView, liveOf, s, str, isContainerPart, setContainer, containerOpen, containerPlanOf, closeGone, eyebrowOf } from './screen/shared';
import type { Rec, Draw, ContainerPart } from './screen/shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

/* What moved to `screen/shared.ts` and was exported from here is still exported from here, under the same names. */
export { PLUGIN, APP, PAGE_ADDRESS, PAGE_ASSET, VIEW_PART, SECTIONS, COLUMNS, defaultView, savedView, span, planText } from './screen/shared';
export type { Section, SavedView, ScreenDeps } from './screen/shared';

/* ------------------------------------------------------------------ the screen */

/**
 * `deps.slotsSwitch` and `deps.slotLimit` are the pipeline's own switch and slot limit (index.ts hands them over), so
 * the switch, the Orchestrator's slots, the slots dialog and Settings → Pipeline show the numbers the steps really run
 * by: where each step runs, the build pods, the price an hour, what was spent today and why new steps wait.
 */
export function createScreen(deps: LimitDeps) {
  /* ---------------- the page ---------------- */

  const screen: PluginRun = async (args, ctx) => {
    const engine = ctx.engines.get('page');
    const doc = await deps.read(ctx);
    const live = liveOf(ctx);
    const at = Date.now();
    const d: Draw = {
      ctx, doc, live, view: savedView(doc), narrow: engine.pageNarrow(Number(args.width)), at,
      lock: D.drives(doc) ? undefined : 'The old Build Studio drives the builds, so this is changed there. To change it here, switch the driver over (Settings, Who drives the builds).',
      apps: Array.isArray(doc.apps) ? (doc.apps as Rec[]) : [],
    };
    // what was open and is gone (removed, archived, by anyone) closes by itself; nothing else of what is open is
    // changed by a drawing, so a live update never closes or moves anything (the rule is at `Live` in screen/shared.ts)
    if (live.item && !doc.items.some((it) => it.id === live.item)) { live.item = null; live.steps.clear(); }
    if (live.dialog?.id && !doc.items.some((it) => it.id === live.dialog!.id)) live.dialog = null;
    // (and how a person left the containers of a plan that is gone)
    closeGone(live, (rest, kind) => { const plan = containerPlanOf(kind, rest); return plan === null || doc.items.some((it) => it.id === plan); });
    let body: Rec[];
    switch (live.section) {
      case 'by-app': body = byAppSection(d); break;
      case 'apps': body = appsSection(d); break;
      case 'builds': body = await buildsSection(d, 'live', deps); break;
      case 'queue': body = queueSection(d); break;
      case 'test-lane': body = await buildsSection(d, 'test'); break;
      case 'test-runs': body = await testRunsSection(d, deps); break;
      case 'fixes': body = fixesSection(d); break;
      case 'archive': body = await archiveSection(d, deps); break;
      case 'driver': body = driverSection(d, deps); break;
      case 'pipeline': body = await pipelineSection(d, deps); break;
      default: body = plansSection(d);
    }
    // one page header on every section (the shared piece, screen/shared.ts `pageHead`): a section's head that says
    // nothing over its title gets the eyebrow of where he is, and the id the desktop finds the header by
    body = body.map((b) => (b.kind === 'head' ? { ...b, id: b.id ?? 'head', eyebrow: b.eyebrow ?? eyebrowOf(live.section) } : b));
    // the slots dialog shows the same numbers as the switch and the badges: the slot limit on the document, the switch's state
    let dialog: Rec | null;
    if (live.dialog?.kind === 'slots') {
      const sw = await switchOf(deps, ctx).state().catch(() => null);
      const lim = await slotLimitNow(deps, ctx);
      dialog = dialogOf(lim ? { ...d, doc: M.withSlotLimit({ ...d.doc }, lim) } : d, { sw, lim });
    } else dialog = dialogOf(d);
    if (!dialog) live.dialog = null;
    const busy = doc.items.some((it) => M.IN_PIPELINE.has(it.status)) || dialog?.id === 'slots';
    const c = (st: string) => doc.items.filter((it) => it.status === st).length;
    const sectionLabel = SECTIONS.find((x) => x.id === live.section)!.label;
    return {
      $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'Build Studio', address: PAGE_ADDRESS, asset: PAGE_ASSET, section: live.section, narrow: d.narrow,
      refresh: busy ? REFRESH_BUSY : REFRESH_IDLE,
      blocks: [nav(d), ...notes(d), ...body], dialog,
      said: `Build Studio, ${sectionLabel}. ${c('planned') + c('pending')} plan${s(c('planned') + c('pending'))} not sent, ${c('queued')} queued, ${doc.items.filter((it) => M.IN_PIPELINE.has(it.status)).length} building.${dialog ? ` ${dialog.title} is open.` : ''}`,
    };
  };

  /* ---------------- the containers that fold (screen/shared.ts `container`) ---------------- */

  /** "close the new plan form", "open the details of the port": which container, and of which plan. */
  const FOLD_WORDS: Array<[RegExp, ContainerPart]> = [[/^(?:the )?new plan(?: form| line)?$/, 'new-plan'], [/^(?:the )?new step(?: line| form)?(?: of (.+))?$/, 'new-step'], [/^(?:the )?(?:plan(?: s)? )?details(?: of (.+))?$/, 'details'], [/^(?:the )?steps(?: of (.+))?$/, 'steps']];
  /** Opens (`opens`) or closes one container; the press says which way in `open`, voice says it by the command. */
  const foldTo = (opens: boolean): PluginRun => async (args, ctx) => {
    const live = liveOf(ctx);
    let part: unknown = args.part;
    let plan = str(args.id ?? args.plan);
    const on = typeof args.open === 'boolean' ? args.open : opens;
    if (!isContainerPart(part)) {
      const said = M.fold(args.words ?? args.part);
      const hit = FOLD_WORDS.map(([re, p]) => [said.match(re), p] as const).find(([m]) => m);
      if (!hit) throw new M.Refused(`Say which part to ${opens ? 'open' : 'close'}: ${Object.values(CONTAINERS).map((c) => c.label.toLowerCase()).join(', ')}.`, 'invalid');
      part = hit[1];
      if (!plan && hit[0]![1]) plan = hit[0]![1];
    }
    const which = part as ContainerPart;
    let id = 'plans';
    let title = '';
    if (which !== 'new-plan') {
      if (!plan && !live.item) throw new M.Refused('Open a plan first, or say which plan.', 'invalid');
      const it = M.find(await deps.read(ctx), plan || live.item!);
      id = it.id; title = it.title;
    }
    const where = title ? ` of ${title}` : '';
    // a command that names who asked (a pipeline, an agent) never moves his screen (the rule at `Live`)
    if (str(args.by)) return { part: which, id, open: containerOpen(live, which, id), said: `${CONTAINERS[which].label}${where} is left as it is: only his own press opens or closes it.` };
    const open = setContainer(live, which, id, on);
    return { part: which, id, open, said: `${CONTAINERS[which].label}${where} is ${open ? 'open' : 'closed'}.` };
  };
  const own = screenCommands(deps);
  /** Go to a page; Add a feature (`new`) opens the new plan form with the type and the app filled in. */
  const go: PluginRun = async (args, ctx) => {
    const out = await own.go!(args, ctx);
    if (args.new === true) setContainer(liveOf(ctx), 'new-plan', 'plans', true);
    return out;
  };

  return {
    commands: { screen, ...own, go, fold: foldTo(false), unfold: foldTo(true) } as Record<string, PluginRun>,
    after,
    /** The queue was full when a tap asked to queue: the little pop-up comes up instead of a refusal. */
    queueFull: (ctx: PluginContext, id: string, emergency: boolean) => { liveOf(ctx).dialog = { kind: 'queue-full', id, emergency }; },
    live: liveOf,
  };
}

export type Screen = ReturnType<typeof createScreen>;
/** The knobs a settings page lists, by name (so the screen's words and the settings' are the same). */
export const KNOB_LABELS = Object.freeze(Object.fromEntries(KNOBS.map((k) => [k.key, k.label])));
