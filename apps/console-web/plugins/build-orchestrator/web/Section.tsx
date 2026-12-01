/**
 * One collapsible section of the Build orchestrator screen (sections.ts lists them; build build-orchestrator-collapsible).
 * It is the framework Container with `collapsible`, plus what the Container does not do by itself:
 *
 *   - the open state is the section's setting (collapseState.ts), so it is remembered and a voice command, a console
 *     command or the Expand all / Collapse all toolbar folds it too. The Container keeps its own state, so it is
 *     remounted with the setting's value whenever that changes;
 *   - the whole header toggles, not only the chevron (a click on a link or a control in the header is left alone);
 *   - the chevron button says which section it folds (aria-label) and is a control target by itself
 *     (data-axf-target="button:orchestrator-section-<id>": press = click, state = aria-expanded);
 *   - the title keeps a count badge, shown folded or open.
 *
 * Keyboard: the chevron is a native button, so Enter and Space toggle; focus stays on it across the toggle.
 * The wrapper carries data-orch-section="<id>" (the element a deep link scrolls to and highlights) and the section's
 * anchor id when it has one, so an anchor still resolves while the section is folded.
 */
import { useLayoutEffect, useRef, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { Button, Container } from '@console/axf/react';
import { collapseState } from './collapseState';
import { SECTIONS, SECTIONS_TOOLBAR, SECTION_ATTR, sectionById, sectionToggleTarget } from './sections';

/** Is the section folded? Re-renders when its setting changes, from anywhere. */
export function useSectionCollapsed(id: string): boolean {
  const store = collapseState();
  return useSyncExternalStore(store.subscribe, () => store.get(id));
}

export interface SectionProps {
  /** a section id of sections.ts */
  id: string;
  /** the count badge beside the title (a number, or text like "2/5"); nothing when empty */
  count?: number | string | null;
  /** what the count counts, for screen readers ("builds", "steps done") */
  countLabel?: string;
  /** an element id for the wrapper (an existing deep-link anchor) */
  anchor?: string;
  /** false draws the children with no container (a view that shares the component but is not this screen) */
  when?: boolean;
  children: ReactNode;
}

const TOGGLE = ':scope > .fx-card > .fx-card__head .fx-card__toggle';

export function Section({ id, count, countLabel, anchor, when = true, children }: SectionProps) {
  const def = sectionById(id);
  const collapsed = useSectionCollapsed(id);
  const host = useRef<HTMLDivElement | null>(null);
  const refocus = useRef(false);
  const title = def?.title ?? id;
  // the Container's own chevron: name the section it folds, make it a control target, keep focus across the remount
  useLayoutEffect(() => {
    const btn = host.current?.querySelector<HTMLButtonElement>(TOGGLE);
    if (!btn) return;
    // (only when it differs: the control registry watches this attribute)
    const set = (name: string, value: string) => { if (btn.getAttribute(name) !== value) btn.setAttribute(name, value); };
    set('data-axf-target', sectionToggleTarget(id));
    set('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${title}`);
    if (refocus.current) { refocus.current = false; btn.focus({ preventScroll: true }); }
  });
  if (!when || !def) return <>{children}</>;
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const at = e.target as Element;
    const head = at.closest('.fx-card__head');
    // this section's own header only: a section nested in the body handles its own
    if (!head || head.parentElement?.parentElement !== e.currentTarget) return;
    const toggle = at.closest('.fx-card__toggle');
    if (!toggle && at.closest('a, button, input, select, textarea, [role="button"]')) return;
    e.stopPropagation(); // the setting is the state: the Container's own toggle does not also run
    refocus.current = !!toggle;
    collapseState().toggle(id);
  };
  const badge = count !== undefined && count !== null && count !== '';
  return (
    <div ref={host} id={anchor} className={`oc-sec oc-sec--${def.scope}`} {...{ [SECTION_ATTR]: id }} data-collapsed={collapsed ? 'true' : 'false'} onClickCapture={onClick}>
      <Container key={collapsed ? 'closed' : 'open'} className="oc-sec__card" icon={def.icon} collapsible defaultOpen={!collapsed}
        title={<><span className="oc-sec__title">{title}</span>{badge && <span className="oc-count oc-sec__count" title={countLabel ? `${count} ${countLabel}` : undefined} aria-label={countLabel ? `${count} ${countLabel}` : undefined}>{count}</span>}</>}>
        {children}
      </Container>
    </div>
  );
}

/** Expand all / Collapse all, on the screen's own toolbar. Each button is off when there is nothing left for it to do. */
export function SectionsToolbar() {
  const store = collapseState();
  const folded = useSyncExternalStore(store.subscribe, () => store.collapsedCount());
  return (
    <div className="oc-sec-bar" role="toolbar" aria-label="Builds: expand or collapse every section" data-axf-toolbar={SECTIONS_TOOLBAR}>
      <Button id="orchestrator-sections-expand-all" size="sm" tone="quiet" icon="maximize" disabled={folded === 0} title="Open every section on this screen" onClick={() => { store.expandAll(); }}>Expand all</Button>
      <Button id="orchestrator-sections-collapse-all" size="sm" tone="quiet" icon="minimize" disabled={folded === SECTIONS.length} title="Fold every section on this screen to its header" onClick={() => { store.collapseAll(); }}>Collapse all</Button>
    </div>
  );
}
