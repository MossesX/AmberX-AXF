/** Build Studio's screen: the bar with its drop-downs, and the notes that stand over every section. */
import * as F from '../fixes';
import * as M from '../model';
import { shortStamp } from '../orchorder';
import { PLUGIN, SECTIONS, act, mut } from './shared';
import type { Rec, Section, Draw } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */

export function nav(d: Draw): Rec {
  const { doc, live } = d;
  const n = (f: (it: M.Item) => boolean) => doc.items.filter(f).length;
  const inPipe = n((it) => M.IN_PIPELINE.has(it.status));
  const queued = n((it) => it.status === 'queued' && M.laneOf(it) === 'live');
  const testing = n((it) => M.laneOf(it) === 'test' && (it.status === 'queued' || M.IN_PIPELINE.has(it.status)));
  const brake = M.control(doc);
  const group = SECTIONS.find((x) => x.id === live.section)!.group;
  const go = (to: Section, text: string, more: Rec = {}) => ({ id: to, label: text, on: live.section === to, action: act(`go-${to}`, text, 'go', { to }), ...more });
  return {
    kind: 'nav', id: 'nav', label: 'Build Studio',
    items: [
      { id: 'plans', label: 'Plans', on: group === 'plans', badge: n((it) => it.status === 'planned' || it.status === 'pending') || undefined, items: [
        go('plans', 'Plans'), go('by-app', 'By app'), go('apps', 'App list'), { separator: true },
        { id: 'new-plan', label: 'New plan', action: act('new-plan', 'New plan', 'go', { to: 'plans', new: true }, { hint: 'Go to the plans, on the new plan line' }) },
      ] },
      { id: 'orchestrator', label: 'Orchestrator', on: group === 'orchestrator', badge: queued + inPipe || undefined, items: [
        go('builds', 'Builds'), go('queue', 'Queue', { badge: queued || undefined }),
        { id: 'slots', label: 'Step slots', action: act('slots', 'Step slots', 'slots', {}, { hint: 'Every step slot and what runs in it' }) }, { separator: true },
        brake.paused
          ? { id: 'resume', label: 'Resume the pipeline', action: mut(d, act('resume', 'Resume the pipeline', 'resume', {}, { say: true })) }
          : { id: 'pause', label: 'Pause the pipeline', action: mut(d, act('pause', 'Pause the pipeline', 'dialog', { dialog: 'pause' }, { hint: 'Nothing new starts; builds already started carry on' })) },
        { id: 'time-check', label: 'Check the step times', action: act('time-check', 'Check the step times', 'time-check', {}, { say: true }) },
      ] },
      { id: 'testing', label: 'Testing', on: group === 'testing', badge: testing || undefined, items: [go('test-lane', 'Test lane'), go('test-runs', 'Test runs'), go('fixes', 'Fix Library', { badge: F.fixes(doc).length || undefined })] },
      { id: 'archive', label: 'Archive', on: group === 'archive', action: act('go-archive', 'Archive', 'go', { to: 'archive' }) },
      { id: 'settings', label: 'Settings', on: group === 'settings', items: [
        // the plugin's own settings page (the shell makes it): builds at once, step slots, the queue limit and the rest
        { id: 'settings-page', label: 'Build Studio settings', hint: 'Builds at once, step slots, the queue limit, the step time cap and the loop check', action: { id: 'settings-page', label: 'Build Studio settings', command: 'amberx.settings.show', args: { owner: PLUGIN } } },
        go('driver', 'Who drives the builds'), go('pipeline', 'Pipeline and brake'),
        { id: 'columns', label: 'Columns…', action: act('columns', 'Columns…', 'dialog', { dialog: 'columns' }, { hint: 'Which columns the plans and the builds show' }) }, { separator: true },
        { id: 'reload', label: 'Read again from axHub', action: act('reload', 'Read again from axHub', 'reload', {}, { say: true }) },
      ] },
    ],
  };
}

/** What stands over every section: who drives, and a pipeline that is paused. */
export function notes(d: Draw): Rec[] {
  const out: Rec[] = [];
  if (d.lock && d.live.section !== 'driver') {
    out.push({ kind: 'note', id: 'driver-off', tone: 'warning', title: 'The old Build Studio drives the builds', text: 'Here they are shown, not changed: plans and builds are changed in the old one until the driver is switched over. The Fix Library is this one\'s own and can be changed now.', actions: [act('driver', 'Who drives the builds', 'go', { to: 'driver' })] });
  }
  const brake = M.control(d.doc);
  if (brake.paused && ['builds', 'queue', 'plans'].includes(d.live.section)) {
    out.push({ kind: 'note', id: 'paused', tone: 'warning', title: 'The pipeline is paused', text: `Nothing new starts; builds already started carry on.${brake.why ? ` Why: ${brake.why}.` : ''}${brake.by ? ` Paused by ${brake.by}${brake.at ? `, ${shortStamp(brake.at)}` : ''}.` : ''}`, actions: [mut(d, act('resume', 'Resume the pipeline', 'resume', {}, { tone: 'primary', say: true }))] });
  }
  return out;
}
