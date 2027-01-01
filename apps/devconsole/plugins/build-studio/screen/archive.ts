/**
 * Build Studio's screen: the archive (search, filter, open, bring back, delete for good), with sub builds.
 *
 * A sub build archived with the build it came from (its archive row is a plan whose `plan` is that build) is a row set
 * in under the build's row, joined to it by a line, with the Sub build chip; the build's row has the fold arrow and
 * line ("▸ 2 sub builds: 1 archived with it, 1 kept in Builds, waiting for you") and its words stay "Landed, 2 steps
 * moved to a sub build". A sub build that was kept is still live: the archived build names where it is and opens it.
 * Search, filters and sorting keep the pair together: a hit on one shows the other, folded. Folded or open is the
 * same kept part as everywhere (`subbuilds.ts` FOLD_PART, on axHub), keyed by the build's own id.
 */
import { CONTRACT } from '../contract';
import * as M from '../model';
import * as SB from '../subbuilds';
import { shortStamp } from '../orchorder';
import { MOVED_CHIP, SUB_BUILD_CHIP, SUBS_FOLD, foldArrow, joinLine, str, label, safe, cut, firstLine, act, stepChip, typeLabel, mut } from './shared';
import type { Rec, ScreenDeps, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The archive row id of the build an archived sub build came from ('' for anything that is not an archived sub build). Pure. */
export function archivedParentRow(r: Rec): string {
  if (r.kind !== 'plan') return '';
  const from = isRec(r.plan) ? str(r.plan.id, 200) : isRec(r.item) ? str(r.item.parentId, 200) : '';
  return from ? M.archiveId('bs', from) : '';
}

/** How one archived build stands with its sub builds: archived with it (rows in the list) and kept (still live). */
export interface ArchivedSubs { archived: string[]; kept: M.Item[]; line: string; open: boolean }

/** The fold line and fold of an archived build ('' line when it has no sub build). Pure. */
export function archivedSubs(d: Draw, r: Rec, archived: string[]): ArchivedSubs {
  const source = r.kind === 'plan' ? str(r.sourceId, 200) : '';
  const kept = source ? d.doc.items.filter((x: M.Item) => x.parentId === source && x.id !== source) : [];
  const n = archived.length + kept.length;
  if (!n) return { archived, kept, line: '', open: false };
  const parts = [
    ...(archived.length ? [`${archived.length} archived with it`] : []),
    ...kept.map((k) => `"${cut(k.title, 40)}" kept in Builds, ${SB.SUB_STATE_WORDS[SB.subState(k as unknown as SB.SubItem)]}`),
  ];
  const head = plural(n, 'sub build', 'sub builds');
  const line = !kept.length ? `${head}, archived with it` : !archived.length && n === 1 ? `${head}, ${parts[0]}` : `${head}: ${parts.join('; ')}`;
  return { archived, kept, line, open: SB.subsOpen(d.doc, d.doc.items as unknown as SB.SubItem[], source) };
}

export async function archiveSection(d: Draw, deps: ScreenDeps): Promise<Rec[]> {
  const { live, view } = d;
  const st = deps.store(d.ctx);
  const got = await st.archiveList({ q: live.q.archive ?? '', kind: view.archive.kind, source: view.archive.source, limit: live.archiveLimit, offset: 0 });
  const open = live.archived ? await st.archiveGet(live.archived) : null;
  const KIND: Record<string, string> = { plan: 'Plan', step: 'Step', 'build-record': 'Build record' };
  const sources = Object.keys(got.counts.sourceSet ?? {}).sort();
  const filtered = !!(live.q.archive || view.archive.kind || view.archive.source);

  // the pairs: a search or filter (or a page that is cut) reads the whole archive too, so a hit's partner is there
  const whole = filtered || got.total > got.rows.length ? (await st.archiveList({ limit: 500, offset: 0 })).rows : got.rows;
  const byId = new Map<string, Rec>([...whole, ...got.rows].map((r) => [String(r.id), r]));
  const order = new Map<string, number>(whole.map((r, i) => [String(r.id), i]));
  const items: SB.SubItem[] = [...byId.values()].map((r) => ({ id: String(r.id), title: str(r.title), status: str(r.status), parentId: archivedParentRow(r) || undefined }));
  const hits = new Set(got.rows.map((r) => String(r.id)));
  const pool = filtered ? SB.keepPairs(items, (it) => hits.has(it.id)).map((k) => k.item) : items.filter((it) => hits.has(it.id) || (it.parentId && hits.has(it.parentId)));
  const pairs = SB.sortPairs(pool, (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const inList = new Set(pairs.map((p) => p.item.id));
  const subsIn = (id: string) => pairs.filter((p) => p.parentId === id).map((p) => p.item.id);
  const fold = new Map<string, ArchivedSubs>();
  for (const p of pairs) { const r = byId.get(p.item.id)!; const a = archivedSubs(d, r, subsIn(p.item.id)); if (a.line) fold.set(p.item.id, a); }
  // a build with sub builds keeps its words ("Landed, 2 steps moved to a sub build"): read from its whole row
  const parentItems = new Map<string, Rec>();
  for (const id of fold.keys()) { const w = open && String(open.id) === id ? open : await st.archiveGet(id); if (w && isRec(w.item)) parentItems.set(id, w.item as Rec); }
  const wordsOf = (r: Rec) => {
    const said = r.status ? label(String(r.status)) : '';
    const it = parentItems.get(String(r.id));
    return it && said ? SB.parentStatusWords(it as SB.SubItem, said) : said;
  };
  const rows: Rec[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i]!;
    const joined = !!p.parentId && inList.has(p.parentId);
    const partner = filtered && !hits.has(p.item.id);
    if (joined && !filtered && !fold.get(p.parentId!)?.open) continue; // folded away under its build
    const next = pairs[i + 1];
    rows.push(rowOf(byId.get(p.item.id)!, { sub: !!p.parentId, joined, last: joined && !(next && next.parentId === p.parentId), partner, fold: fold.get(p.item.id) ?? null, words: wordsOf(byId.get(p.item.id)!) }));
  }
  return [
    { kind: 'head', title: 'Archive', text: 'Archived plans, steps and old build records. They never come back by themselves: bring one back as a plan, or delete it for good.' },
    { kind: 'toolbar', id: 'archive', label: 'Find in the archive', groups: [{ label: 'Find', items: [
      { kind: 'search', id: 'q', label: 'Search the archive', placeholder: 'Search the archive', value: live.q.archive ?? '', arg: 'q', action: act('search', 'Search the archive', 'search', { list: 'archive' }) },
      { kind: 'select', id: 'kind', label: 'Kind', value: view.archive.kind, arg: 'value', options: [{ id: '', label: 'Every kind' }, ...CONTRACT.archiveKinds.map((k) => ({ id: k, label: `${KIND[k] ?? k}s${got.counts.kind?.[k] ? ` (${got.counts.kind[k]})` : ''}` }))], action: act('kind', 'Filter by kind', 'filter', { list: 'archive', key: 'kind' }) },
      ...(sources.length > 1 ? [{ kind: 'select', id: 'source', label: 'Where it came from', value: view.archive.source, arg: 'value', options: [{ id: '', label: 'Every source' }, ...sources.map((x) => ({ id: x, label: `${x} (${got.counts.sourceSet[x]})` }))], action: act('source', 'Filter by source', 'filter', { list: 'archive', key: 'source' }) }] : []),
      ...(filtered ? [act('clear', 'Clear filters', 'filter.clear', { list: 'archive' })] : []),
    ] }] },
    { kind: 'grid', id: 'archive', label: 'Archive',
      columns: d.narrow ? [{ id: 'title', label: 'Archived', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }] : [{ id: 'title', label: 'Archived', size: 'main' }, { id: 'kind', label: 'Kind', size: 'narrow' }, { id: 'status', label: 'It was', size: 'narrow' }, { id: 'when', label: 'When', size: 'narrow' }],
      rows,
      count: got.total > got.rows.length ? `Showing ${got.rows.length} of ${got.total}` : `${got.total} archived`,
      ...(got.total > got.rows.length ? { more: act('more', 'Show more', 'archive.more', {}) } : {}),
      empty: filtered
        ? { kind: 'state', state: 'empty', title: 'Nothing found', text: 'Nothing in the archive fits. Clear the filters to see everything.', actions: [act('clear', 'Clear filters', 'filter.clear', { list: 'archive' }, { tone: 'primary' })] }
        : { kind: 'state', state: 'empty', title: 'The archive is empty', text: 'A plan or a step that is archived is kept here, apart from the live plans.' },
    },
  ];

  function rowOf(r: Rec, pair: { sub: boolean; joined: boolean; last: boolean; partner: boolean; fold: ArchivedSubs | null; words: string }): Rec {
    const id = String(r.id);
    const isOpen = !pair.partner && !!open && String(open.id) === id;
    const item: Rec = isOpen && isRec(open!.item) ? (open!.item as Rec) : {};
    const steps: Rec[] = Array.isArray(item.steps) ? item.steps : [];
    const f = pair.fold;
    const parentItem = isRec(r.plan) ? (r.plan as Rec) : null;
    // an archived sub build whose build is not in the archive list: where that build is now (brought back = live)
    const liveParent = pair.sub && !pair.joined && parentItem ? d.doc.items.find((x: M.Item) => x.id === parentItem.id) ?? null : null;
    const acts = [
      mut(d, act('restore', 'Bring back as a plan', 'archive.restore', { id }, { say: true, tone: 'primary' })),
      mut(d, act('restore-pending', 'Bring back, pending', 'archive.restore', { id, to: 'pending' }, { say: true })),
      mut(d, act('restore-queued', 'Bring back and queue', 'archive.restore', { id, to: 'queued' }, { say: true })),
      act('text', 'Copy as text', 'archive.show', { id, copy: true }, { say: true }),
      mut(d, act('delete', 'Delete for good', 'archive.delete', { id }, { tone: 'danger', say: true, confirm: `Delete "${cut(String(r.title), 60)}" from the archive for good? It cannot be brought back.` })),
    ];
    // a sub build that was kept is live: a tap opens it where it is
    const keptOpen = (f?.kept ?? []).map((k) => act(`sub-open-${safe(k.id)}`, `Open the sub build "${cut(k.title, 50)}"`, 'plan', { id: k.id, in: 'builds' }, { hint: 'It was kept when this build was archived: it is in Builds' }));
    const foldPress = f ? act('subs-fold', f.open ? `Fold away ${f.line}` : `Show ${f.line}`, SUBS_FOLD, { id: str(r.sourceId, 200), open: !f.open }, { hint: f.open ? 'Hide the sub builds under it' : 'Show the sub builds under it' }) : null;
    const parentOpen = liveParent ? act('parent-open', 'Open the build it came from', 'plan', { id: liveParent.id, in: 'builds' }, { hint: 'The build it came from was brought back: it is live again' }) : null;
    const kindChip = { chip: { label: KIND[String(r.kind)] ?? String(r.kind), tone: 'muted' } };
    const subLine = pair.sub && !pair.joined ? (liveParent ? `sub build of "${cut(liveParent.title, 50)}", in Builds` : `sub build of "${cut(str(parentItem?.title) || '?', 50)}"`) : '';
    const foldLine = f ? `${foldArrow(f.open)} ${f.line}` : '';
    const headText = `${pair.sub && pair.joined ? `${joinLine(pair.last)} ` : ''}${String(r.title)}`;
    const head = (sub: string): Rec => ({ text: headText, ...(pair.sub ? { chips: [SUB_BUILD_CHIP] } : {}), sub });
    const join = (...bits: string[]) => bits.filter(Boolean).join(' · ');
    const menu: Rec[] = [
      ...(foldPress ? [foldPress] : []), ...keptOpen, ...(parentOpen ? [parentOpen] : []),
      act('open', isOpen ? 'Close' : 'Open', 'archive.show', { id, toggle: true }), { id: 'restore', label: 'Bring back', items: acts.slice(0, 3) }, acts[3]!, { separator: true }, acts[4]!,
    ];
    const out: Rec = {
      id, open: isOpen, kind: pair.sub ? 'sub-build' : 'build', depth: pair.sub ? 1 : 0,
      ...(pair.sub ? { sub: true, parentId: parentItem ? str(parentItem.id, 200) : null, joined: pair.joined } : {}),
      ...(f ? { subs: { count: f.archived.length + f.kept.length, open: f.open, line: f.line, kept: f.kept.map((k) => k.id) } } : {}),
      cells: d.narrow
        ? [head(join(subLine, foldLine, f ? pair.words : '', `${shortStamp(String(r.archivedAt))} by ${String(r.archivedBy)}`, str(r.reason, 120))), kindChip]
        : [head(join(subLine, foldLine, !pair.sub && parentItem ? `from ${String(parentItem.title)}` : '', str(r.reason, 160))), kindChip, { text: pair.words }, { text: shortStamp(String(r.archivedAt)), sub: `by ${String(r.archivedBy)}` }],
      action: act('open', isOpen ? 'Close' : 'Open', 'archive.show', { id, toggle: true }),
      menu,
      ...(isOpen ? { detail: [
        { kind: 'facts', items: [
          { label: 'Archived', value: `${shortStamp(String(open!.archivedAt))} by ${String(open!.archivedBy)}` }, ...(open!.reason ? [{ label: 'Why', value: str(open!.reason, 2000) }] : []),
          { label: 'Came from', value: String(open!.sourceSet ?? '') }, ...(item.type || item.app ? [{ label: 'Type and app', value: [typeLabel(String(item.type ?? '')), String(item.app ?? '')].filter(Boolean).join(' · ') }] : []),
          ...(pair.words && pair.words !== (r.status ? label(String(r.status)) : '') ? [{ label: 'It was', value: pair.words }] : []),
          ...(pair.sub ? [{ label: 'Sub build of', value: liveParent ? `${liveParent.title} (in Builds)` : str(parentItem?.title) || str(item.parentId) }] : []),
          ...(f ? [{ label: 'Sub builds', value: f.line }] : []),
        ] },
        ...(str(item.notes ?? item.text, 20_000) ? [{ kind: 'text', text: str(item.notes ?? item.text, 20_000) }] : []),
        ...(steps.length ? [{ kind: 'grid', id: `archived-steps-${safe(id)}`, label: `Steps of ${String(r.title)}`, columns: [{ id: 'step', label: 'Step', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }],
          rows: steps.map((x, i) => {
            const moved = SB.movedStepWords(x as SB.SubStep);
            const live = moved ? d.doc.items.some((y: M.Item) => y.id === moved.opens) : false;
            const opens = moved ? (live ? act('open-sub', 'Open the sub build', 'plan', { id: moved.opens, in: 'builds' }, { hint: `${moved.label}. ${moved.why}` }) : act('open-sub', 'Open the sub build', 'archive.show', { id: M.archiveId('bs', moved.opens) }, { hint: `${moved.label}, archived with this build. ${moved.why}` })) : null;
            return { id: String(x.id ?? i), ...(moved ? { greyed: true, movedTo: moved.opens, action: opens, menu: [opens] } : {}), cells: [{ text: `${i + 1}. ${str(x.title, 600)}`, sub: moved ? moved.why : firstLine(x.text) }, { chip: moved ? MOVED_CHIP : stepChip(x) }] };
          }) }] : []),
        { kind: 'actions', id: `archived-acts-${safe(id)}`, items: [...keptOpen, ...(parentOpen ? [parentOpen] : []), ...acts] },
      ] } : {}),
    };
    if (pair.partner) out.folded = true;
    return out;
  }
}
