/** Build Studio's screen: the plans (with the line for a new one), the plans by app, and the app list. */
import * as A from '../apps';
import { CONTRACT } from '../contract';
import * as M from '../model';
import { itemRow } from './plan-detail';
import { PLAN_FILTERS, FILTER_LABEL, NONE, defaultView, str, s, safe, ms, act, statusChip, typeLabel, appName, mut, inFilter, container, pageHead, card } from './shared';
import type { Rec, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

export function plansSection(d: Draw): Rec[] {
  const { doc, view, live } = d;
  const f = view.plans;
  const words = M.fold(live.q.plans ?? '').split(' ').filter(Boolean);
  let rows = doc.items.filter((it) => M.laneOf(it) !== 'test' || M.EDITABLE.has(it.status)).filter((it) => inFilter(it, f.status))
    .filter((it) => !f.type.length || f.type.includes(it.type || NONE)).filter((it) => !f.app.length || f.app.includes(it.app || NONE))
    .filter((it) => words.every((w) => M.fold(`${it.title} ${it.notes}`).includes(w)));
  if (f.sort) {
    const key = (it: M.Item): string | number => (f.sort === 'title' ? M.fold(it.title) : f.sort === 'status' ? M.STATUSES.indexOf(it.status) : ms(it.updatedAt));
    rows = [...rows].sort((a, b) => { const x = key(a); const y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * (f.dir === 'desc' ? -1 : 1); });
  }
  // an opened plan stays in the list while it is open, whatever the filters say
  const open = live.item ? doc.items.find((it) => it.id === live.item) : null;
  if (open && !rows.includes(open) && live.section === 'plans') rows = [open, ...rows];
  const count = (st: string) => doc.items.filter((it) => inFilter(it, [st])).length;
  const types = [...CONTRACT.types.list.map((t) => ({ id: t.id as string, label: t.label as string })), { id: NONE, label: 'No type' }];
  const appIds = [...new Set(doc.items.map((it) => (it.app as string) || NONE))];
  const appsHere = [...d.apps.filter((a) => appIds.includes(a.id)).map((a) => ({ id: a.id as string, label: a.name as string })), ...appIds.filter((id) => id !== NONE && !d.apps.some((a) => a.id === id)).map((id) => ({ id, label: id })), ...(appIds.includes(NONE) ? [{ id: NONE, label: 'No app' }] : [])];
  const filtered = f.type.length + f.app.length > 0 || words.length > 0 || f.status.join() !== defaultView().plans.status.join();
  const sortCol = (col: string, text: string, size?: string) => ({ id: col, label: text, ...(size ? { size } : {}), sort: act(`sort-${col}`, `Sort by ${text.toLowerCase()}`, 'sort', { list: 'plans', by: col }), ...(f.sort === col ? { sorted: f.dir } : {}) });
  const undo = (doc.undo ?? []).length;
  const draft = live.draft ?? { type: '', app: '' };
  // the search and what goes with it: at the end of the bar on a computer, first on a phone (the bar scrolls sideways there)
  const findGroup = { label: 'Find', items: [
    { kind: 'search', id: 'q', label: 'Search the plans', placeholder: 'Search the plans', value: live.q.plans ?? '', arg: 'q', action: act('search', 'Search the plans', 'search', { list: 'plans' }) },
    ...(filtered ? [act('clear', 'Clear filters', 'filter.clear', { list: 'plans' })] : []),
    ...(f.sort ? [act('my-order', 'My order', 'sort', { list: 'plans', by: '' }, { hint: 'Back to the order you gave the plans' })] : []),
    ...(undo ? [mut(d, act('undo', 'Undo removal', 'undo', {}, { say: true, hint: 'Bring the plan or step removed last back' }))] : []),
  ] };
  return [
    pageHead(d, 'Plans', `${count('planned')} planned, ${count('pending')} pending. A new plan is planned; send it to pending, or straight to the queue.`),
    // the whole new plan form folds into one container, closed until it is asked for
    container(d, 'new-plan', 'plans', 'New plan', [
      { kind: 'form', id: 'new-plan', label: 'New plan', inline: true, fields: [
        { id: 'title', kind: 'text', label: 'New plan', placeholder: 'What should be built', required: true, wide: true, max: 600, ...(d.lock ? { disabled: d.lock } : {}) },
        { id: 'type', kind: 'select', label: 'Type', value: draft.type, options: [{ id: '', label: 'Work it out from the name' }, ...CONTRACT.types.list.map((t) => ({ id: t.id, label: t.label }))], ...(d.lock ? { disabled: d.lock } : {}) },
        { id: 'app', kind: 'select', label: 'App', value: draft.app, options: [{ id: '', label: 'Work it out from the steps' }, ...d.apps.map((a) => ({ id: a.id as string, label: a.name as string }))], ...(d.lock ? { disabled: d.lock } : {}) },
      ], actions: [mut(d, act('add', 'Add plan', 'plan.add', {}, { tone: 'primary', fields: ['title', 'type', 'app'] }))] },
    ], { hint: 'the new plan form' }),
    { kind: 'toolbar', id: 'plans', label: 'Filter the plans', groups: [
      ...(d.narrow ? [findGroup] : []),
      { label: 'Status', caption: 'Status', items: PLAN_FILTERS.map((st) => act(`status-${st}`, `${FILTER_LABEL[st]} ${count(st)}`, 'filter', { list: 'plans', key: 'status', value: st }, { on: f.status.includes(st), hint: `Show the plans that are ${FILTER_LABEL[st]!.toLowerCase()}` })) },
      { label: 'Type', caption: 'Type', items: types.map((t) => act(`type-${t.id}`, t.label, 'filter', { list: 'plans', key: 'type', value: t.id }, { on: f.type.includes(t.id) })) },
      ...(appsHere.length > 1 ? [{ label: 'App', caption: 'App', items: appsHere.map((a) => act(`app-${safe(a.id)}`, a.label, 'filter', { list: 'plans', key: 'app', value: a.id }, { on: f.app.includes(a.id) })) }] : []),
      ...(d.narrow ? [] : [findGroup]),
    ] },
    { kind: 'grid', id: 'plans', label: 'Plans',
      columns: d.narrow ? [sortCol('title', 'Plan', 'main'), sortCol('status', 'Status', 'narrow')] : [sortCol('title', 'Plan', 'main'), sortCol('status', 'Status', 'narrow'), { id: 'steps', label: 'Steps', size: 'narrow' }, { id: 'model', label: 'Model', size: 'narrow' }, sortCol('updated', 'Changed', 'narrow')].filter((c) => !f.hidden.includes(c.id)),
      rows: rows.map((it) => itemRow(d, it, 'plans')),
      count: `${rows.length} of ${doc.items.length} plan${s(doc.items.length)} and build${s(doc.items.length)}`,
      empty: doc.items.length
        ? { kind: 'state', state: 'empty', title: 'Nothing matches', text: 'No plan fits these filters. Clear them to see every plan that is not sent yet.', actions: [act('clear', 'Clear filters', 'filter.clear', { list: 'plans' }, { tone: 'primary' })] }
        : { kind: 'state', state: 'empty', title: 'No plans yet', text: d.lock ? 'The old Build Studio has not been read yet, so its plans are not here.' : 'Open New plan above, type what should be built and press Add plan. Its steps come next, then you queue it.' },
    },
  ];
}

export function byAppSection(d: Draw): Rec[] {
  const { doc, live } = d;
  const ids: string[] = [...d.apps.map((a) => a.id as string), ...doc.items.map((it) => it.app as string).filter(Boolean)];
  const groups = [...new Set(ids)].map((id) => ({ id, name: appName(doc, id), description: str(A.getApp(doc, id)?.description, 300), items: doc.items.filter((it) => it.app === id) }));
  const none = doc.items.filter((it) => !it.app);
  if (none.length) groups.push({ id: NONE, name: 'No app yet', description: 'Plans that name no app', items: none });
  const c = (items: M.Item[], f: string) => items.filter((it) => inFilter(it, [f])).length;
  return [
    pageHead(d, 'Plans by app', 'Every app on the list with its plans and builds. Open an app to see them; Add a feature starts a plan for it.'),
    { kind: 'grid', id: 'by-app', label: 'Plans by app',
      columns: d.narrow ? [{ id: 'app', label: 'App', size: 'main' }, { id: 'plans', label: 'Plans', size: 'narrow', align: 'end' }] : [{ id: 'app', label: 'App', size: 'main' }, { id: 'waiting', label: 'Not sent', size: 'narrow', align: 'end' }, { id: 'queued', label: 'Queued', size: 'narrow', align: 'end' }, { id: 'pipeline', label: 'In the pipeline', size: 'narrow', align: 'end' }, { id: 'done', label: 'Done', size: 'narrow', align: 'end' }],
      rows: groups.map((g) => {
        const open = live.apps.has(g.id);
        const add = g.id === NONE ? [] : [act('feature', 'Add a feature', 'go', { to: 'plans', new: true, type: 'feature', app: g.id }, { hint: `Start a plan for ${g.name}` })];
        return {
          id: g.id, open,
          cells: d.narrow ? [{ text: g.name, sub: g.description }, { text: String(g.items.length) }] : [{ text: g.name, sub: g.description }, { text: String(c(g.items, 'planned') + c(g.items, 'pending')) }, { text: String(c(g.items, 'queued')) }, { text: String(c(g.items, 'pipeline')) }, { text: String(c(g.items, 'done')) }],
          action: act('open', open ? 'Close' : 'Open', 'app.show', { id: g.id }), menu: [act('open', open ? 'Close' : 'Open', 'app.show', { id: g.id }), ...add],
          ...(open ? { detail: [
            { kind: 'grid', id: `app-${safe(g.id)}`, label: `Plans of ${g.name}`, columns: [{ id: 'plan', label: 'Plan', size: 'main' }, { id: 'status', label: 'Status', size: 'narrow' }],
              rows: g.items.map((it) => ({ id: it.id, cells: [{ text: it.title, sub: [typeLabel(it.type), M.designSaid(it) || `${(it.steps as Rec[]).length} step${s((it.steps as Rec[]).length)}`].filter(Boolean).join(' · ') }, { chip: statusChip(it, d.at) }], action: act('open', 'Open the plan', 'plan', { id: it.id }) })),
              empty: { kind: 'state', state: 'empty', title: 'No plans for this app', text: 'Add a feature starts one.', actions: add } },
            ...(add.length ? [{ kind: 'actions', id: `app-acts-${safe(g.id)}`, items: add }] : []),
          ] } : {}),
        };
      }),
      empty: { kind: 'state', state: 'empty', title: 'No apps yet', text: 'The app list is empty. Add an app on the App list page.', actions: [act('apps', 'App list', 'go', { to: 'apps' }, { tone: 'primary' })] },
    },
  ];
}

export function appsSection(d: Draw): Rec[] {
  const { doc, live } = d;
  const dis = d.lock ? { disabled: d.lock } : {};
  return [
    pageHead(d, 'App list', 'The apps a plan can be built in. A plan of the type New app adds its app here by itself.'),
    // the line that adds an app is a card of its own, as the new plan form is on the Plans page
    card('app-new', 'Add an app', [{ kind: 'form', id: 'new-app', label: 'Add an app', inline: true, fields: [
      { id: 'name', kind: 'text', label: 'New app', placeholder: 'Its name', required: true, max: 80, ...dis }, { id: 'description', kind: 'text', label: 'What it is', placeholder: 'One line about it', max: 400, wide: true, ...dis },
    ], actions: [mut(d, act('add', 'Add app', 'app.add', {}, { tone: 'primary', fields: ['name', 'description'], say: true }))] }]),
    { kind: 'grid', id: 'apps', label: 'App list',
      columns: d.narrow ? [{ id: 'app', label: 'App', size: 'main' }, { id: 'plans', label: 'Plans', size: 'narrow', align: 'end' }] : [{ id: 'app', label: 'App', size: 'main' }, { id: 'id', label: 'Id', size: 'narrow' }, { id: 'plans', label: 'Plans', size: 'narrow', align: 'end' }],
      rows: d.apps.map((a) => {
        const open = live.app === a.id;
        const plans = doc.items.filter((it) => it.app === a.id).length;
        const remove = mut(d, act('remove', 'Take it off the list', 'app.remove', { id: a.id }, { tone: 'danger', say: true, confirm: `Take ${a.name} off the app list?${plans ? ` ${plans} plan${s(plans)} still name${plans === 1 ? 's' : ''} it and keep${plans === 1 ? 's' : ''} doing so.` : ''}` }));
        const feature = act('feature', 'Add a feature', 'go', { to: 'plans', new: true, type: 'feature', app: a.id });
        return {
          id: a.id, open, cells: d.narrow ? [{ text: a.name, sub: str(a.description, 300) }, { text: String(plans) }] : [{ text: a.name, sub: str(a.description, 300) }, { text: a.id, mono: true }, { text: String(plans) }],
          action: act('open', open ? 'Close' : 'Open', 'app.open', { id: a.id }), menu: [act('open', open ? 'Close' : 'Open', 'app.open', { id: a.id }), feature, { separator: true }, remove],
          ...(open ? { detail: [
            { kind: 'form', id: `app-${safe(a.id)}`, label: `App: ${a.name}`, fields: [
              { id: 'name', kind: 'text', label: 'Name', value: a.name, required: true, max: 80, save: mut(d, act('save-name', 'Save the name', 'app.edit', { id: a.id })), ...dis },
              { id: 'description', kind: 'area', label: 'What it is', value: a.description ?? '', rows: 2, max: 400, wide: true, save: mut(d, act('save-description', 'Save what it is', 'app.edit', { id: a.id })), ...dis },
            ] },
            { kind: 'actions', id: `app-acts-${safe(a.id)}`, items: [feature, remove] },
          ] } : {}),
        };
      }),
      empty: { kind: 'state', state: 'empty', title: 'No apps on the list', text: 'Add the first app on the line above.' },
    },
  ];
}
