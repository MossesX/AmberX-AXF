/** Build Studio's screen: the archive (search, filter, open, bring back, delete for good). */
import { CONTRACT } from '../contract';
import { shortStamp } from '../orchorder';
import { str, label, safe, cut, firstLine, act, stepChip, typeLabel, mut } from './shared';
import type { Rec, ScreenDeps, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

export async function archiveSection(d: Draw, deps: ScreenDeps): Promise<Rec[]> {
  const { live, view } = d;
  const st = deps.store(d.ctx);
  const got = await st.archiveList({ q: live.q.archive ?? '', kind: view.archive.kind, source: view.archive.source, limit: live.archiveLimit, offset: 0 });
  const open = live.archived ? await st.archiveGet(live.archived) : null;
  const KIND: Record<string, string> = { plan: 'Plan', step: 'Step', 'build-record': 'Build record' };
  const sources = Object.keys(got.counts.sourceSet ?? {}).sort();
  const filtered = !!(live.q.archive || view.archive.kind || view.archive.source);
  return [
    { kind: 'head', id: 'head', title: 'Archive', eyebrow: got.total ? `${got.total} archived` : 'Empty', text: 'Archived plans, steps and old build records. They never come back by themselves: bring one back as a plan, or delete it for good.' },
    { kind: 'toolbar', id: 'archive', label: 'Find in the archive', groups: [{ label: 'Find', items: [
      { kind: 'search', id: 'q', label: 'Search the archive', placeholder: 'Search the archive', value: live.q.archive ?? '', arg: 'q', action: act('search', 'Search the archive', 'search', { list: 'archive' }) },
      { kind: 'select', id: 'kind', label: 'Kind', value: view.archive.kind, arg: 'value', options: [{ id: '', label: 'Every kind' }, ...CONTRACT.archiveKinds.map((k) => ({ id: k, label: `${KIND[k] ?? k}s${got.counts.kind?.[k] ? ` (${got.counts.kind[k]})` : ''}` }))], action: act('kind', 'Filter by kind', 'filter', { list: 'archive', key: 'kind' }) },
      ...(sources.length > 1 ? [{ kind: 'select', id: 'source', label: 'Where it came from', value: view.archive.source, arg: 'value', options: [{ id: '', label: 'Every source' }, ...sources.map((x) => ({ id: x, label: `${x} (${got.counts.sourceSet[x]})` }))], action: act('source', 'Filter by source', 'filter', { list: 'archive', key: 'source' }) }] : []),
      ...(filtered ? [act('clear', 'Clear filters', 'filter.clear', { list: 'archive' })] : []),
    ] }] },
    { kind: 'grid', id: 'archive', label: 'Archive',
      columns: d.narrow ? [{ id: 'title', label: 'Archived', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }] : [{ id: 'title', label: 'Archived', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }, { id: 'status', label: 'It was', size: 'narrow' }, { id: 'when', label: 'When', size: 'narrow' }],
      rows: got.rows.map((r) => {
        const id = String(r.id);
        const isOpen = open && String(open.id) === id;
        const item: Rec = isOpen && open.item && typeof open.item === 'object' ? (open.item as Rec) : {};
        const steps: Rec[] = Array.isArray(item.steps) ? item.steps : [];
        const acts = [
          mut(d, act('restore', 'Bring back as a plan', 'archive.restore', { id }, { say: true, tone: 'primary' })),
          mut(d, act('restore-pending', 'Bring back, pending', 'archive.restore', { id, to: 'pending' }, { say: true })),
          mut(d, act('restore-queued', 'Bring back and queue', 'archive.restore', { id, to: 'queued' }, { say: true })),
          act('text', 'Copy as text', 'archive.show', { id, copy: true }, { say: true }),
          mut(d, act('delete', 'Delete for good', 'archive.delete', { id }, { tone: 'danger', say: true, confirm: `Delete "${cut(String(r.title), 60)}" from the archive for good? It cannot be brought back.` })),
        ];
        return {
          id, open: !!isOpen,
          cells: d.narrow ? [{ text: String(r.title), sub: [`${shortStamp(String(r.archivedAt))} by ${String(r.archivedBy)}`, str(r.reason, 120)].filter(Boolean).join(' · ') }, { chip: { label: KIND[String(r.kind)] ?? String(r.kind), tone: 'muted' } }]
            : [{ text: String(r.title), sub: [r.plan && typeof r.plan === 'object' ? `from ${String((r.plan as Rec).title)}` : '', str(r.reason, 160)].filter(Boolean).join(' · ') }, { chip: { label: KIND[String(r.kind)] ?? String(r.kind), tone: 'muted' } }, { text: r.status ? label(String(r.status)) : '' }, { text: shortStamp(String(r.archivedAt)), sub: `by ${String(r.archivedBy)}` }],
          action: act('open', isOpen ? 'Close' : 'Open', 'archive.show', { id, toggle: true }),
          menu: [act('open', isOpen ? 'Close' : 'Open', 'archive.show', { id, toggle: true }), { id: 'restore', label: 'Bring back', items: acts.slice(0, 3) }, acts[3]!, { separator: true }, acts[4]!],
          ...(isOpen ? { detail: [
            { kind: 'facts', items: [
              { label: 'Archived', value: `${shortStamp(String(open.archivedAt))} by ${String(open.archivedBy)}` }, ...(open.reason ? [{ label: 'Why', value: str(open.reason, 2000) }] : []),
              { label: 'Came from', value: String(open.sourceSet ?? '') }, ...(item.type || item.app ? [{ label: 'Type and app', value: [typeLabel(String(item.type ?? '')), String(item.app ?? '')].filter(Boolean).join(' · ') }] : []),
            ] },
            ...(str(item.notes ?? item.text, 20_000) ? [{ kind: 'text', text: str(item.notes ?? item.text, 20_000) }] : []),
            ...(steps.length ? [{ kind: 'grid', id: `archived-steps-${safe(id)}`, label: `Steps of ${String(r.title)}`, columns: [{ id: 'step', label: 'Step', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }],
              rows: steps.map((x, i) => ({ id: String(x.id ?? i), cells: [{ text: `${i + 1}. ${str(x.title, 600)}`, sub: firstLine(x.text) }, { chip: stepChip(x) }] })) }] : []),
            { kind: 'actions', id: `archived-acts-${safe(id)}`, items: acts },
          ] } : {}),
        };
      }),
      count: got.total > got.rows.length ? `Showing ${got.rows.length} of ${got.total}` : `${got.total} archived`,
      ...(got.total > got.rows.length ? { more: act('more', 'Show more', 'archive.more', {}) } : {}),
      empty: filtered
        ? { kind: 'state', state: 'empty', title: 'Nothing found', text: 'Nothing in the archive fits. Clear the filters to see everything.', actions: [act('clear', 'Clear filters', 'filter.clear', { list: 'archive' }, { tone: 'primary' })] }
        : { kind: 'state', state: 'empty', title: 'The archive is empty', text: 'A plan or a step that is archived is kept here, apart from the live plans.' },
    },
  ];
}
