/**
 * Customize menu (Brett, Dec 19 2026): the picker dialog behind the last item of every right-click Settings submenu and
 * the hook in the Orchestrator's settings. It lists every setting from every settings screen Build Studio uses (Build
 * Studio's own tab, the Orchestrator, Plan Studio, the rules, what the plugin adds elsewhere, the pipeline plugin
 * answering now) in collapsible categories, a check box next to each; the checked ones show at the top of the Settings
 * submenu, in the order they were checked. The list is read from the settings registry each time it draws, so a setting
 * added later shows up here on its own. Every box is the command `build-studio.quick-pick:<id>:on|off` (voice, REST,
 * MCP); picks are kept on this device and every change is logged (who, when, what).
 */
import { useSyncExternalStore } from 'react';
import { Button, Checkbox, Container, Note, useRuntime } from '@console/axf/react';
import { quickLog, setQuick, useStudio } from './api';
import { QUICK_DEFAULT, QUICK_GROUPS, allQuick, quickEntry, type QuickGroup, type QuickSetting, type QuickView } from './settingsmenu';

/** The picker's rows: every setting by category, in the categories' order (empty ones kept, so every screen is listed). */
export function pickerGroups(list: QuickSetting[]): { id: QuickGroup; icon: string; about: string; items: QuickSetting[] }[] {
  return QUICK_GROUPS.map((g) => ({ ...g, items: list.filter((q) => q.group === g.id) }));
}

/** What a setting is now, for the row's hint ('' = not known yet). */
function nowText(q: QuickSetting, v: QuickView): string {
  const e = quickEntry(q, v)[0];
  if (!e) return '';
  if (q.kind === 'open') return 'Opens its settings screen from the menu.';
  return 'label' in e && e.label ? `Now: ${String(e.label).slice(q.label.length + 2)}` : '';
}

export function MenuPickerDialog({ close }: { close: () => void }) {
  const rt = useRuntime();
  // redraw when a plugin registers or drops settings, or a value changes, so new settings show up on their own
  useSyncExternalStore(rt.settings.subscribe, rt.settings.getRevision, rt.settings.getRevision);
  const s = useStudio();
  const v: QuickView = { tab: s.tab, control: s.state?.control, showOff: s.showOff, byApp: s.byApp, pipeline: s.state?.pipeline };
  const groups = pickerGroups(allQuick());
  const isDefault = s.quick.join() === QUICK_DEFAULT.join();
  const last = quickLog().at(-1);
  const via = 'Customize menu';
  return (
    <div className="fx-stack axp-bs-picker" data-bs-ctx="bg|quick-settings">
      <p className="axp-bs-muted">Checked settings show at the top of Settings on every right-click in Build Studio, in the order you check them, and change right there. {s.quick.length} checked.</p>
      {groups.map((g) => {
        const on = g.items.filter((q) => s.quick.includes(q.id)).length;
        return (
          <Container key={g.id} title={`${g.id} (${on} of ${g.items.length})`} icon={g.icon} collapsible defaultOpen={g.items.length > 0}>
            <div className="fx-stack axp-bs-picker__list">
              <p className="axp-bs-muted">{g.about}</p>
              {g.items.length === 0 && <Note tone="info">No settings here yet. Any added to this screen later show up here on their own.</Note>}
              {g.items.map((q) => {
                const hint = nowText(q, v) || q.about || '';
                return (
                  <div key={q.id} className="axp-bs-picker__row">
                    <Checkbox label={q.label} checked={s.quick.includes(q.id)} onChange={(c) => setQuick(q.id, c, via)} />
                    {hint && <span className="axp-bs-muted axp-bs-picker__hint">{hint}</span>}
                  </div>
                );
              })}
            </div>
          </Container>
        );
      })}
      {last && <p className="axp-bs-muted">Last change: {last}</p>}
      <div className="axp-bs-actions">
        <Button tone="primary" icon="check" onClick={close}>Done</Button>
        {!isDefault && <Button icon="undo" onClick={() => setQuick('reset', undefined, via)}>Back to the default</Button>}
      </div>
    </div>
  );
}
