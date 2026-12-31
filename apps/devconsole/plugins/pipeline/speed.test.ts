/**
 * How fast was it, on the Pipeline's page (`speed.ts`, wired in `screen.ts`).
 *
 *   npx -y tsx apps/devconsole/plugins/pipeline/speed.test.ts
 *
 * Fails when:
 *   - a build with a failed try does not show its loss under "tries that failed"
 *   - the biggest loss is not first, on the row and on the build's page
 *   - a build without "speed" shows anything or breaks the page; "slotLine" null shows a line
 *   - the row, the build page or the chart is cut off at a phone's width or a wide one, or the chart loses a build of 20
 *   - the page is not a page@1 document with the numbers on it, or a press on it is not one of the plugin's commands
 */
import * as page from '../../../../framework/core/engines/page';
import { chartBlocks, chartPoints, historyOf, pageLines, partialMark, rowText, slotNote, sparkBars, sparkLine, speedOf } from './speed';
import { screenOf, speedSection } from './screen';
import type { Status } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail?: unknown): void {
  if (ok) { passed++; return; }
  failed++;
  console.log(`FAIL ${name}${detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}`}`);
}

const ctx: any = { engines: { get: (k: string) => (k === 'page' ? page : null) } };
const COMMANDS = new Set(['pipeline.screen', 'pipeline.open', 'pipeline.on', 'pipeline.off', 'pipeline.help', 'pipeline.settings', 'pipeline.give-up', 'pipeline.alerts.clear', 'build-studio.driver', 'build-studio.resume']);

const failedTry = {
  id: 'p-1', title: 'Pipeline page: speed numbers', status: 'running',
  speed: { minutes: 47, landed: true, slots: 6, slotsBusyAvg: 1.3, longestChainMinutes: 22, longestChain: ['s1', 's3', 's5'],
    lost: [{ cause: 'tries that failed', minutes: 14 }, { cause: 'tests', minutes: 8 }, { cause: 'waiting on another step', minutes: 5 }, { cause: 'an empty slot', minutes: 2 }],
    line: 'It took 47 minutes; a try that failed cost the most (14 minutes).', partial: false },
};
const unsorted = { id: 'p-2', title: 'Second', speed: { minutes: 30, landed: false, slots: 6, slotsBusyAvg: 2, longestChainMinutes: 10, longestChain: ['s2'], lost: [{ cause: 'checks', minutes: 3 }, { cause: 'tests', minutes: 9 }], line: '', partial: true } };
const bare = { id: 'p-3', title: 'No numbers' };
const history = Array.from({ length: 20 }, (_, i) => ({ id: `p-h${i}`, title: `Build number ${i + 1} with a long title that goes on and on so it would wrap on a phone`, minutes: 60 - i * 2, slotsBusyAvg: 1 + (i % 6) * 0.8, landed: i !== 7 }));

function statusOf(o: { builds?: any[]; history?: any[]; slotLine?: string | null } = {}): Status {
  const live: any = { lane: 'live', seenAt: new Date().toISOString(), state: 'working', note: 'two builds', did: ['started s2'], stuck: [], fixing: [], signin: [], parked: [], stepSlots: { total: 6, used: 2, free: 4 } };
  return {
    state: 'working', label: 'Working', on: true, sw: { on: true, at: '', by: '', why: '', log: [] },
    studio: { there: true, driverOn: true, epoch: 1, pipeline: {}, active: 1, queued: 2, paused: false, message: '' },
    passes: { live, test: null }, alerts: [], said: 'The pipeline is working: two builds.',
    ...(o.builds ? { builds: o.builds } : {}), ...(o.history ? { speedHistory: o.history } : {}), ...('slotLine' in o ? { slotLine: o.slotLine } : {}),
  } as any;
}
const find = (blocks: any[], id: string): any => {
  for (const b of blocks ?? []) {
    if (b?.id === id) return b;
    const inner = find(b?.blocks ?? [], id) ?? find((b?.rows ?? []).flatMap((r: any) => r.detail ?? []), id);
    if (inner) return inner;
  }
  return null;
};
const texts = (v: any): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(texts) : v && typeof v === 'object' ? Object.values(v).flatMap(texts) : []);

/* ---------------------------------------------------------------- a build with a failed try */
{
  const sp = speedOf(failedTry);
  const lines = pageLines(sp);
  const lostLines = lines.filter((l) => l.label.startsWith('Lost to'));
  check('the failed try is shown under tries that failed', lostLines[0]?.label === 'Lost to tries that failed' && lostLines[0]?.value === '14 minutes', lostLines);
  check('the row names the failed try as the biggest loss', rowText(sp).includes('14 min lost to tries that failed'), rowText(sp));
  check('the row has the minutes, the slots busy and the longest chain', /47 min to landed/.test(rowText(sp)) && /1\.3 of 6 slots busy/.test(rowText(sp)) && /chain 22 min/.test(rowText(sp)), rowText(sp));
  check('the build page has every number', ['Start to landed', 'Slots busy on average', 'Longest chain', 'In plain words'].every((l) => lines.some((x) => x.label === l)) && lines.find((l) => l.label === 'Longest chain')?.value === '22 minutes, 3 steps: s1 → s3 → s5', lines);
  check('a landed build with full numbers has no partial mark', partialMark(sp) === null);
}

/* ---------------------------------------------------------------- the biggest loss first */
{
  const sp = speedOf(unsorted)!;
  check('losses are shown the biggest first', sp.lost.map((l) => l.cause).join(',') === 'tests,checks', sp.lost);
  check('the row shows the biggest loss', rowText(sp).includes('9 min lost to tests'), rowText(sp));
  const lost = pageLines(sp).filter((l) => l.label.startsWith('Lost to')).map((l) => l.label);
  check('the page lists the biggest loss first', lost[0] === 'Lost to tests' && lost[1] === 'Lost to checks', lost);
  check('partial numbers are marked, on the row and the page', rowText(sp).endsWith('(partial)') && !!partialMark(sp) && pageLines(sp).some((l) => l.label === 'These numbers'), rowText(sp));
  check('a cause that is not one of the five is not shown', speedOf({ speed: { minutes: 3, lost: [{ cause: 'lunch', minutes: 50 }] } })!.lost.length === 0);
}

/* ---------------------------------------------------------------- a build without "speed" */
{
  check('no speed: nothing from the row, the page or the mark', speedOf(bare) === null && rowText(speedOf(bare)) === '' && pageLines(speedOf(bare)).length === 0 && partialMark(null) === null);
  check('a speed with every field missing shows nothing', rowText(speedOf({ speed: {} })) === '' && pageLines(speedOf({ speed: {} })).length === 0);
  check('junk does not throw', rowText(speedOf({ speed: { minutes: 'x', lost: 'y', longestChain: 4 } })) === '' && speedOf(null) === null && speedOf(42) === null);
  const st = statusOf({ builds: [bare] });
  check('a state whose builds have no speed has no How fast section', speedSection(st, false) === null);
  const doc = screenOf({ width: 1200 }, ctx, st);
  check('the page is still a page@1 document', page.pageProblems(doc as any).length === 0, page.pageProblems(doc as any));
  check('and shows no speed block', !find(doc.blocks, 'speed') && !find(doc.blocks, 'speed-builds'));
  const none = screenOf({ width: 1200 }, ctx, statusOf());
  check('a state with no speed fields at all breaks nothing', page.pageProblems(none as any).length === 0 && !find(none.blocks, 'speed'));
}

/* ---------------------------------------------------------------- why a slot is empty */
{
  check('slotLine null shows no line', slotNote(null) === null && slotNote('') === null && slotNote(undefined) === null);
  const off = screenOf({ width: 1200 }, ctx, statusOf({ slotLine: null }));
  check('slotLine null: no note on the page', !find(off.blocks, 'slot-empty'));
  const line = 'Slot 3 is empty: step s4 waits on s2, and the next build shares screen.ts with the running one.';
  const on = screenOf({ width: 1200 }, ctx, statusOf({ slotLine: line }));
  const note = find(on.blocks, 'slot-empty');
  check('a slotLine is shown in one line on the Pipeline page', note?.kind === 'note' && note.text === line, note);
  check('the note sits before the facts', on.blocks.findIndex((b: any) => b.id === 'slot-empty') < on.blocks.findIndex((b: any) => b.id === 'facts'));
}

/* ---------------------------------------------------------------- the chart */
{
  const h = historyOf(history);
  check('the history keeps all 20, oldest first', h.length === 20 && h[0]!.id === 'p-h0' && h[19]!.id === 'p-h19');
  check('more than 20 keeps the newest 20', historyOf([...history, { id: 'p-new', minutes: 5, slotsBusyAvg: 3, landed: true }]).at(-1)!.id === 'p-new' && historyOf([...history, { id: 'p-new' }]).length === 20);
  check('time as bars and slots busy as a line, a character each', [...sparkBars(h)].length === 20 && [...sparkLine(h)].length === 20 && sparkBars(h)[0] === '█', sparkBars(h));
  for (const [size, w] of [['phone', 320], ['wide', 1600]] as const) {
    const pts = chartPoints(h, { width: w, height: 40 });
    check(`${size}: the chart has all 20 bars and points`, pts.bars.length === 20 && pts.line.length === 20 && pts.path.split(/[ML]/).filter(Boolean).length === 20);
    check(`${size}: nothing of the chart is outside its box`, pts.bars.every((b) => b.x >= 0 && b.x + b.w <= w + 0.001 && b.y >= 0 && b.y + b.h <= 40.001) && pts.line.every((p) => p.x > 0 && p.x < w && p.y >= 0 && p.y <= 40));
    check(`${size}: the tallest bar is the longest build`, pts.bars[0]!.h === 40 && pts.bars.every((b) => b.h <= 40));
  }
  const gap = chartPoints(historyOf([{ id: 'a', minutes: 5, slotsBusyAvg: 1 }, { id: 'b', minutes: 3 }, { id: 'c', minutes: 2, slotsBusyAvg: 2 }]), { width: 90, height: 30 });
  check('a build with no slots number leaves a gap in the line', gap.path.startsWith('M') && (gap.path.match(/M/g) ?? []).length === 2, gap.path);
  check('no history: no chart', chartBlocks([], false).length === 0);
}

/* ---------------------------------------------------------------- phone and wide */
for (const [size, width] of [['phone', 390], ['wide', 2400]] as const) {
  const st = statusOf({ builds: [failedTry, unsorted, bare], history, slotLine: 'Slot 2 is empty: Brett\'s limit of 2 builds is reached.' });
  const doc: any = screenOf({ width, build: 'p-1' }, ctx, st);
  check(`${size}: a page@1 document`, page.pageProblems(doc).length === 0, page.pageProblems(doc));
  check(`${size}: every press is a registered command`, page.pageActions(doc).every((a: any) => COMMANDS.has(a.command)), page.pageActions(doc).map((a: any) => a.command));
  check(`${size}: drawn ${size === 'phone' ? 'narrow' : 'wide'}`, doc.narrow === (size === 'phone'));
  const grid = find(doc.blocks, 'speed-builds');
  check(`${size}: one row per build with numbers (none for the one without)`, grid?.rows.length === 2 && grid.rows.every((r: any) => r.open && r.detail?.length));
  const row = grid?.rows[0];
  check(`${size}: the row's text is whole`, row?.cells[0].sub === rowText(speedOf(failedTry)) && !row.cells[0].sub.includes('…'), row?.cells);
  check(`${size}: the row fits beside its State column (two columns)`, grid?.columns.length === 2);
  check(`${size}: the build asked for flashes`, row?.flash === true && !grid.rows[1].flash);
  const facts = find(row?.detail ?? [], 'speed');
  check(`${size}: the build page is whole and the biggest loss is its first loss`, facts?.items.filter((i: any) => i.label.startsWith('Lost to'))[0]?.label === 'Lost to tries that failed' && texts(facts).every((t) => !t.includes('…')), facts);
  const chart = find(doc.blocks, 'speed-history');
  check(`${size}: the chart still has all 20`, chart?.rows.length === 20 && [...(find(doc.blocks, 'speed-bars')?.text ?? '')].filter((c) => c !== ' ').length === 'Time'.length + 20);
  check(`${size}: every chart row has one cell per column`, chart?.rows.every((r: any) => r.cells.length === chart.columns.length), chart?.columns);
  check(`${size}: ${size === 'phone' ? 'two columns' : 'four columns'}`, chart?.columns.length === (size === 'phone' ? 2 : 4));
  check(`${size}: the build that did not land says so in words`, texts(chart?.rows[7]).some((t) => /not landed/i.test(t)));
  check(`${size}: the chart's titles are not cut`, chart?.rows.every((r: any) => !String(r.cells[0].text).includes('…')));
  check(`${size}: the meters stay within their max`, chart?.rows.every((r: any) => r.cells.every((c: any) => !c.meter || (c.meter.value >= 0 && c.meter.value <= c.meter.max))));
  check(`${size}: the empty slot is said`, !!find(doc.blocks, 'slot-empty'));
}

console.log(`${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
