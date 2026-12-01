/**
 * Actions on the Build orchestrator's collapsible sections (sections.ts, collapseState.ts; build
 * build-orchestrator-collapsible). One implementation (runSectionAction) behind every way in:
 *
 *   voice (AmberX) and the action bus
 *     orchestrator.section.expand:<name>      "expand the steps", "open the queue section"
 *     orchestrator.section.collapse:<name>    "collapse fix PRs", "fold the slots"
 *     orchestrator.section.toggle:<name>
 *     orchestrator.section.expandAll          "expand all sections"
 *     orchestrator.section.collapseAll        "collapse everything"
 *   <name> is a section's id, its title or an alias (sections.ts), filler words and case ignored; "all" on expand or
 *   collapse does every section. An unknown or ambiguous name changes nothing and says which sections there are.
 *
 *   console control (console-control@1, framework/spec/CONSOLE-CONTROL.md)
 *     view:build-orchestrator/panel:section:<id>   one target per section, registered whether or not the screen is open
 *       state  → { collapsed, section, scope, key }, value = collapsed
 *       set    → value true (collapse) / false (expand) / "toggle"
 *       press  → value expand | collapse | toggle | expand-all | collapse-all (default toggle)
 *       open / focus → the screen opens with the section expanded, scrolled into view and highlighted
 *
 *   deep link
 *     build-orchestrator.section:<id | name>   the same as open on the target; also the route
 *     build-orchestrator/section:<id> (console_show "build-orchestrator/section:steps", #/build-orchestrator/section:steps)
 *
 * The five actions only fold what is on the screen and save a per-device preference, so they carry effect navigate.
 */
import type { AxfRuntime } from '@console/axf/core';
import { flashWhenReady } from '@console/axf/react';
import { addDerivedTargets } from '@console/axf/react/controlTargets';
import type { ControlTargetDef } from '@console/axf/react';
import { ALL_SECTIONS, bindCollapseState, collapseState, findSection, parseSectionAction, runSectionAction, type SectionAction, type SectionActionResult } from './collapseState';
import { SECTIONS, SECTION_ATTR, SECTION_VIEW, sectionAddress, sectionKey, type OrchestratorSection } from './sections';

const T = 'Build orchestrator';
const said = (arg = '') => { try { return decodeURIComponent(arg).trim(); } catch { return arg.trim(); } };

/** The section's element on the screen (the first one drawn: a build-scope section shows once per expanded build). */
export const sectionElement = (id: string): Element | null => document.querySelector(`[${SECTION_ATTR}="${id}"]`);

/** `section:<id>` (or a bare `section:<name>`) of a deep link, as the name after it; '' when the link is not one. */
export function sectionOfLink(link: string): string {
  const m = /^(?:panel:)?section[:/=](.+)$/i.exec(link.trim());
  return m?.[1]?.trim() ?? '';
}

export function registerSectionActions(rt: AxfRuntime): void {
  bindCollapseState(rt.settings);
  const tell = (r: SectionActionResult) => { rt.toast(r.say, r.ok ? 'info' : 'warning', T); return r; };
  const run = (action: SectionAction, name = '') => tell(runSectionAction(action, name));

  /** Open the screen with the section expanded, scrolled into view and highlighted. A build's section needs its row open. */
  const reveal = (name: string): OrchestratorSection | null => {
    const s = findSection(name);
    rt.navigate(SECTION_VIEW);
    if (!s || s === ALL_SECTIONS) { tell(runSectionAction('expand', name)); return null; }
    collapseState().expand(s.id);
    if (s.scope === 'build') collapseState().expand('builds');
    flashWhenReady(() => sectionElement(s.id), 5000);
    return s;
  };

  rt.actions.register('orchestrator.section.expand', ([arg]) => run('expand', said(arg)), { label: "Build orchestrator: expand a section (say 'expand the steps'; a section's name, or all)", params: true, effect: 'navigate' });
  rt.actions.register('orchestrator.section.collapse', ([arg]) => run('collapse', said(arg)), { label: "Build orchestrator: collapse a section (say 'collapse the queue'; a section's name, or all)", params: true, effect: 'navigate' });
  rt.actions.register('orchestrator.section.toggle', ([arg]) => run('toggle', said(arg)), { label: "Build orchestrator: expand a collapsed section or collapse an open one (say 'toggle fix PRs')", params: true, effect: 'navigate' });
  rt.actions.register('orchestrator.section.expandAll', () => run('expand-all'), { label: "Build orchestrator: expand every section (say 'expand all sections')", effect: 'navigate' });
  rt.actions.register('orchestrator.section.collapseAll', () => run('collapse-all'), { label: "Build orchestrator: collapse every section (say 'collapse all sections')", effect: 'navigate' });
  rt.actions.register('build-orchestrator.section', ([arg]) => { const s = reveal(said(arg)); return s ? { section: s.id, collapsed: false } : null; }, { label: 'Build orchestrator: open the screen at a section, expanded and highlighted (<section id or name>)', params: true, effect: 'navigate' });

  // console-control@1: every section is a target, on the screen or not (derived from the settings, not from the DOM)
  const defs: ControlTargetDef[] = SECTIONS.map((s) => ({
    address: sectionAddress(s.id), kind: 'panel', label: `Builds: ${s.title}`, detail: `${s.what} ${s.scope === 'build' ? 'In every expanded build.' : ''}`.trim(), icon: s.icon,
    keywords: ['section', 'collapse', 'expand', 'fold', s.id, ...s.aliases],
    can: ['open', 'state', 'press', 'set', 'focus'],
    element: () => sectionElement(s.id),
    get: () => collapseState().get(s.id),
    set: (value) => {
      const v = typeof value === 'string' ? value.trim().toLowerCase() : value;
      if (v === 'toggle') { collapseState().toggle(s.id); return undefined; }
      if (v === true || v === 'true' || v === 'collapsed' || v === 'collapse') { collapseState().collapse(s.id); return undefined; }
      if (v === false || v === 'false' || v === 'expanded' || v === 'expand') { collapseState().expand(s.id); return undefined; }
      return 'collapsed takes true, false or "toggle"';
    },
    invoke: (value) => {
      const action = value === undefined || value === null || value === '' ? 'toggle' : parseSectionAction(value);
      if (!action) throw new Error(`a section takes expand, collapse, toggle, expand-all or collapse-all, not "${String(value)}"`);
      const r = runSectionAction(action, s.id);
      return { action: r.action, changed: r.changed, collapsed: r.collapsed };
    },
    open: () => { reveal(s.id); },
    state: () => ({ section: s.id, title: s.title, scope: s.scope, collapsed: collapseState().get(s.id), key: sectionKey(s.id) }),
  }));
  addDerivedTargets(rt, () => defs);

  rt.search.add('build-orchestrator.sections', () => SECTIONS.map((s) => ({
    id: `orch:section:${s.id}`, kind: 'panel', label: `Builds: ${s.title}`, icon: s.icon, detail: `Section of the Build orchestrator · ${collapseState().get(s.id) ? 'collapsed' : 'expanded'} · ${s.what}`,
    keywords: ['section', 'collapse', 'expand', s.id, ...s.aliases], focus: { kind: 'action' as const, spec: `build-orchestrator.section:${encodeURIComponent(s.id)}` },
  })));
}
