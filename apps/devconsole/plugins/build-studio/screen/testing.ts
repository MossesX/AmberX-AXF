/** Build Studio's screen: the test runs and the Fix Library (the test lane itself is the builds of that lane, in `orchestrator.ts`). */
import * as F from '../fixes';
import { shortStamp } from '../orchorder';
import { str, s, safe, firstLine, act, RUN_CHIP, appName } from './shared';
import type { Rec, ScreenDeps, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

export async function testRunsSection(d: Draw, deps: ScreenDeps): Promise<Rec[]> {
  const st = deps.store(d.ctx);
  const { rows, total } = await st.testLogList({ limit: 100 });
  const open = d.live.run ? await st.testLogGet(d.live.run) : null;
  return [
    { kind: 'head', id: 'head', title: 'Test runs', eyebrow: total ? `${total} run${s(total)}` : 'None yet', text: 'Every build that went through the test lane, the newest first. Open one for everything that happened in it.' },
    { kind: 'grid', id: 'test-runs', label: 'Test runs',
      columns: d.narrow ? [{ id: 'run', label: 'Run', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }] : [{ id: 'run', label: 'Run', size: 'main' }, { id: 'state', label: 'State', size: 'narrow' }, { id: 'steps', label: 'Steps', size: 'narrow', align: 'end' }, { id: 'started', label: 'Started', size: 'narrow' }, { id: 'finished', label: 'Finished', size: 'narrow' }],
      rows: rows.map((r) => {
        const id = String(r.id);
        const isOpen = open && String(open.id) === id;
        const chip = RUN_CHIP[String(r.state)] ?? { label: String(r.state || 'Unknown'), tone: 'muted' };
        const events: Rec[] = isOpen && Array.isArray(open.events) ? (open.events as Rec[]) : [];
        return {
          id, open: !!isOpen,
          cells: d.narrow ? [{ text: String(r.title), sub: `${shortStamp(String(r.startedAt))}${r.startedBy ? ` · by ${String(r.startedBy)}` : ''}` }, { chip }] : [{ text: String(r.title), sub: r.startedBy ? `sent by ${String(r.startedBy)}` : '' }, { chip }, { text: String(r.steps ?? 0) }, { text: shortStamp(String(r.startedAt)) }, { text: shortStamp(String(r.finishedAt || '')) }],
          action: act('open', isOpen ? 'Close' : 'Open', 'test-log.run', { id, toggle: true }),
          ...(isOpen ? { detail: [{ kind: 'grid', id: `run-${safe(id)}`, label: `What happened in ${String(r.title)}`, columns: [{ id: 'what', label: 'What happened', size: 'main' }, { id: 'when', label: 'When', size: 'narrow' }],
            rows: events.map((e, i) => ({ id: `e${i}`, cells: [{ text: str(e.text ?? e.note ?? e.status ?? e.kind, 600) || String(e.kind ?? 'event'), sub: [e.kind, e.by ? `by ${e.by}` : ''].filter(Boolean).join(' · ') }, { text: shortStamp(e.at) }] })),
            empty: { kind: 'state', state: 'empty', title: 'Nothing recorded', text: 'This run has no events.' } }] } : {}),
        };
      }),
      count: total > rows.length ? `The newest ${rows.length} of ${total} runs` : `${total} run${s(total)}`,
      empty: { kind: 'state', state: 'empty', title: 'No test run yet', text: 'A run shows up here when a plan is sent to the test lane.', actions: [act('test-lane', 'Go to the test lane', 'go', { to: 'test-lane' }, { tone: 'primary' })] },
    },
  ];
}

export function fixesSection(d: Draw): Rec[] {
  const { doc, live } = d;
  const all = F.fixes(doc);
  const rows = F.searchFixes(doc, live.q.fixes ?? '');
  const undo = !!doc[F.FIXES_UNDO_PART];
  return [
    { kind: 'head', id: 'head', title: 'Fix Library', eyebrow: all.length ? `${all.length} fix${all.length === 1 ? '' : 'es'}` : 'Empty', text: 'Failures that were seen before, each with what fixes it. A fix run of the pipeline reads it first, so a known failure is never worked out twice.' },
    { kind: 'section', id: 'add-fix', title: 'Add a fix', text: 'A failure seen before and what fixes it. The next fix run reads it first.', blocks: [
      { kind: 'form', id: 'new-fix', label: 'New fix', fields: [
        { id: 'title', kind: 'text', label: 'New fix', placeholder: 'What goes wrong, in a few words', required: true, wide: true, max: 200 },
        { id: 'fails', kind: 'area', label: 'What fails', placeholder: 'The words the log shows, and when it happens', rows: 3, max: 8000 },
        { id: 'fix', kind: 'area', label: 'What fixes it', placeholder: 'What to do about it', rows: 3, max: 8000 },
        { id: 'app', kind: 'select', label: 'App', value: '', options: [{ id: '', label: 'Every app' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string }))] },
      ], actions: [act('add', 'Add fix', 'fix.add', {}, { tone: 'primary', fields: ['title', 'fails', 'fix', 'app'] })] }
    ] },
    ...(all.length || undo ? [{ kind: 'toolbar', id: 'fixes', label: 'Find a fix', groups: [{ label: 'Find', items: [
      { kind: 'search', id: 'q', label: 'Search the Fix Library', placeholder: 'Search the Fix Library', value: live.q.fixes ?? '', arg: 'q', action: act('search', 'Search the Fix Library', 'search', { list: 'fixes' }) },
      ...(undo ? [act('undo', 'Undo removal', 'fix.undo', {}, { say: true, hint: 'Bring the fix removed last back' })] : []),
    ] }] }] : []),
    { kind: 'grid', id: 'fixes', label: 'Fix Library',
      columns: d.narrow ? [{ id: 'fix', label: 'Fix', size: 'main' }] : [{ id: 'fix', label: 'Fix', size: 'main' }, { id: 'app', label: 'App', size: 'narrow' }, { id: 'changed', label: 'Changed', size: 'narrow' }],
      rows: rows.map((f) => {
        const open = live.fix === f.id;
        const remove = act('remove', 'Remove', 'fix.remove', { id: f.id }, { tone: 'danger', hint: 'It can be brought back with Undo' });
        return {
          id: f.id, open, cells: d.narrow ? [{ text: f.title, sub: [f.app ? appName(doc, f.app) : '', firstLine(f.fails, 100)].filter(Boolean).join(' · ') }] : [{ text: f.title, sub: firstLine(f.fails) }, { text: f.app ? appName(doc, f.app) : 'Every app' }, { text: shortStamp(f.updatedAt), sub: f.updatedBy ? `by ${f.updatedBy}` : '' }],
          action: act('open', open ? 'Close' : 'Open', 'fix.show', { id: f.id, toggle: true }), menu: [act('open', open ? 'Close' : 'Open', 'fix.show', { id: f.id, toggle: true }), act('text', 'Copy as text', 'fix.show', { id: f.id, copy: true }, { say: true }), { separator: true }, remove],
          ...(open ? { detail: [
            { kind: 'form', id: `fix-${safe(f.id)}`, label: `Fix: ${f.title}`, fields: [
              { id: 'title', kind: 'text', label: 'Name', value: f.title, required: true, wide: true, max: 200, save: act('save-title', 'Save the name', 'fix.edit', { id: f.id }) },
              { id: 'fails', kind: 'area', label: 'What fails', value: f.fails, rows: 4, max: 8000, save: act('save-fails', 'Save what fails', 'fix.edit', { id: f.id }) },
              { id: 'fix', kind: 'area', label: 'What fixes it', value: f.fix, rows: 4, max: 8000, save: act('save-fix', 'Save what fixes it', 'fix.edit', { id: f.id }) },
              { id: 'app', kind: 'select', label: 'App', value: f.app, options: [{ id: '', label: 'Every app' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string })), ...(f.app && !d.apps.some((a) => a.id === f.app) ? [{ id: f.app, label: f.app }] : [])], save: act('save-app', 'Set the app', 'fix.edit', { id: f.id }) },
            ] },
            { kind: 'facts', items: [{ label: 'Added', value: `${shortStamp(f.addedAt)}${f.addedBy ? ` by ${f.addedBy}` : ''}` }, { label: 'Changed', value: `${shortStamp(f.updatedAt)}${f.updatedBy ? ` by ${f.updatedBy}` : ''}` }] },
            { kind: 'actions', id: `fix-acts-${safe(f.id)}`, items: [remove] },
          ] } : {}),
        };
      }),
      count: rows.length === all.length ? `${all.length} fix${all.length === 1 ? '' : 'es'}` : `${rows.length} of ${all.length} fixes`,
      empty: all.length
        ? { kind: 'state', state: 'empty', title: 'Nothing found', text: 'No fix holds those words. Clear the search to see them all.', actions: [act('clear', 'Clear the search', 'search', { list: 'fixes', q: '' }, { tone: 'primary' })] }
        : { kind: 'state', state: 'empty', title: 'The Fix Library is empty', text: 'When a failure and its fix are worth keeping, write them on the lines above. The next fix run reads them before it starts.' },
    },
  ];
}
