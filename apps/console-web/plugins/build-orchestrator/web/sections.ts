/**
 * Section inventory of the Build orchestrator screen (view:build-orchestrator; build build-orchestrator-collapsible).
 * Every container on the screen is listed here once, with a stable id. The id is the contract: the collapse setting
 * (axf.orchestrator.section.<id>.collapsed), the console-control address (view:build-orchestrator/panel:section:<id>),
 * the deep link (build-orchestrator/section:<id>) and the voice actions (orchestrator.section.*) all name a section by
 * it. Ids are append-only: a section that goes away keeps its id reserved, a new one is added at the end of its scope.
 *
 * Survey (Dec 1 2026). Since Pipeline 2.0 the screen is one status table, not tabs, so the containers are:
 *
 *   page scope (one of each on the screen, top to bottom)
 *     summary    the page head: what the screen is, and the Builds toolbar slot (ui.tsx OrchestratorPage)
 *     slots      the agent slots strip: what is building in each slot now and what starts next (SlotsStrip.tsx)
 *     rejected   builds refused at intake, with Un-reject; drawn only while something is rejected (Rejected.tsx)
 *     filters    the filter toolbar and the actions on the picked build (StatusTable.tsx)
 *     builds     the builds table itself: pending, ready, building, merging, landed and failed rows (StatusTable.tsx)
 *
 *   build scope (inside every expanded build row; one setting folds that section on every build)
 *     status     the state badge, the line saying what the VPS does now, why it waits, a clash, the merge line
 *     fix-prs    the build's fix PRs (fix-pr@1), or the build this one fixes; drawn only when there is one
 *     details    the facts: build number and id, who split it, branch, PR; and Send to emergency
 *     steps      the steps grid
 *     deps       step dependencies; drawn only when the build has more than one step
 *
 * Names from before Pipeline 2.0 (Pending, Queue, Building, pipeline) are kept as aliases of the section that shows
 * those builds today, so an old voice phrase or deep link still lands. Notes, approvals, what Brett said and the
 * attempts history are not containers on this screen (approvals: Settings → Plugins → Build orchestrator), so they have
 * no section.
 *
 * The framework Container (framework/react/components/Controls.tsx) folds when given `collapsible`, with a chevron
 * button carrying aria-expanded / aria-controls, but it keeps the open state to itself: no controlled `open`, no
 * settings id, no control target, and only the chevron toggles. Section.tsx wraps it and adds those from here.
 */

export type SectionScope = 'page' | 'build';

export interface OrchestratorSection {
  /** stable id (lower case, a-z 0-9 and dashes) */
  id: string;
  title: string;
  icon: string;
  scope: SectionScope;
  /** what the section holds, one line (settings description, search detail, help) */
  what: string;
  /** other names people say for it, lower case; the id and the title always match too */
  aliases: readonly string[];
}

export const SECTION_VIEW = 'build-orchestrator';

export const SECTIONS: readonly OrchestratorSection[] = [
  { id: 'summary', title: 'Summary', icon: 'layers', scope: 'page', what: 'What the screen is, and the Builds toolbar.', aliases: ['header', 'page header', 'top', 'top summary', 'overview', 'intro', 'about'] },
  { id: 'slots', title: 'Agent slots', icon: 'zap', scope: 'page', what: 'What is building in each agent slot now and what starts next.', aliases: ['slots', 'slot strip', 'slots strip', 'building', 'building now', 'active', 'running', 'fill'] },
  { id: 'rejected', title: 'Rejected builds', icon: 'alert', scope: 'page', what: 'Builds refused at intake, with the reason and Un-reject.', aliases: ['rejected', 'rejects', 'intake'] },
  { id: 'filters', title: 'Filters and actions', icon: 'search', scope: 'page', what: 'Status, account, model, date and word filters, and the actions on the picked build.', aliases: ['filters', 'filter', 'actions', 'find', 'search', 'filter bar'] },
  { id: 'builds', title: 'Builds', icon: 'list', scope: 'page', what: 'The builds table: every build as a row, by status.', aliases: ['build list', 'builds table', 'table', 'status table', 'queue', 'the queue', 'pending', 'pipeline', 'all builds', 'grid'] },
  { id: 'status', title: 'Status', icon: 'clock', scope: 'build', what: 'What the build is doing now, why it waits, a clash and its place in the merge line.', aliases: ['state', 'doing now', 'now', 'merge line', 'clash', 'waiting'] },
  { id: 'fix-prs', title: 'Fix PRs', icon: 'branch', scope: 'build', what: 'The fix PRs of a build whose CI went red.', aliases: ['fix prs', 'fix pr', 'fixes', 'fix pull requests', 'red ci'] },
  { id: 'details', title: 'Details', icon: 'info', scope: 'build', what: 'Build number and id, who split it, its branch and PR.', aliases: ['facts', 'detail', 'build details', 'info', 'branch'] },
  { id: 'steps', title: 'Steps', icon: 'list', scope: 'build', what: 'The steps of a build with status, model, account, slot and timer.', aliases: ['step', 'steps grid', 'step grid', 'step list', 'steps list'] },
  { id: 'deps', title: 'Step dependencies', icon: 'branch', scope: 'build', what: 'Which steps wait for which, and the editor for it.', aliases: ['dependencies', 'dependency', 'step deps', 'depends on'] },
];

export const SECTION_IDS: readonly string[] = SECTIONS.map((s) => s.id);
export const sectionById = (id: string): OrchestratorSection | undefined => SECTIONS.find((s) => s.id === id);

/** The settings key that remembers whether a section is folded (true = collapsed). */
export const SECTION_KEY_PREFIX = 'axf.orchestrator.section.';
export const sectionKey = (id: string): string => `${SECTION_KEY_PREFIX}${id}.collapsed`;

/** The console-control@1 address of a section: a `panel` target under the view, id `section:<id>`. */
export const sectionAddress = (id: string): string => `view:${SECTION_VIEW}/panel:section:${id}`;
/** The address the section's own toggle button answers on (press = a click on the chevron). */
export const sectionToggleTarget = (id: string): string => `button:orchestrator-section-${id}`;
/** The deep link that opens the screen with the section expanded and highlighted (console_show, #/ route). */
export const sectionDeepLink = (id: string): string => `${SECTION_VIEW}/section:${id}`;
/** The DOM attribute every section wrapper carries with its id. */
export const SECTION_ATTR = 'data-orch-section';
/** The settings id of the Expand all / Collapse all toolbar. */
export const SECTIONS_TOOLBAR = 'build-orchestrator.sections';
