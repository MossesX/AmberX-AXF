/**
 * The RunPod strip and title bar badge (apps/devconsole/plugins/runpod/strip.ts).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/strip.test.ts
 *
 * Made-up answers only. Fails when:
 *   - before the first look anything is drawn (no number the strip has not read)
 *   - no key: it does not say "not connected yet" in one small line whose one button leads to RunPod's settings (the
 *     same command and words as every other way there, app.ts), or shows numbers
 *   - no pods / two pods: the count, the cost an hour or the credits are wrong, or Stop all shows with nothing running
 *   - low credits: not marked in words; RunPod not answering: the last numbers are not kept and marked old
 *   - the stop-all question does not name the pods or say the disk is kept and costs money
 *   - a block breaks page@1, or a press is not a runpod command
 */
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { OPEN_SETTINGS_COMMAND, OPEN_SETTINGS_LABEL } from './app';
import { STRIP_BADGE, STRIP_COMMANDS, STRIP_SETTINGS_LABEL, STOP_KEEPS_DISK, setStripMoney, stripBlocks, stripTitleBar, type StripMoney } from './strip';
import type { AppPodView } from './tabs/contract';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
let passed = 0;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`);
};

const NOW = Date.parse('2027-01-02T12:00:00Z');
const page = (blocks: any[]) => ({ $axf: 'page@1', kind: 'page', screen: 'runpod', title: 'RunPod', address: 'view:amberx-desktop/panel:runpod', blocks });
const text = (blocks: any[]) => JSON.stringify(blocks);
const badge = (blocks: any[], id: string) => blocks.find((b) => b.kind === 'badges')?.items.find((i: any) => i.id === id);
const kept = (over: Partial<StripMoney> = {}): StripMoney => ({ key: 'kept', answering: true, lowCredits: 5, last: { running: [], credits: 20, readAt: NOW }, ...over });
const two = [
  { id: 'p1', name: 'Chat pod', perHour: 0.44, startedAt: '2027-01-02T11:00:00Z' },
  { id: 'p2', name: 'Image pod', perHour: 0.69, startedAt: '2027-01-02T10:00:00Z' },
];
const valid = (name: string, blocks: any[]) => {
  const p = page(blocks);
  check(`${name}: page@1 has no problems`, !pageProblems(p as any).length, pageProblems(p as any));
  const acts = pageActions(p as any);
  check(`${name}: every press is a runpod command with an address`, acts.every((a: any) => /^runpod\.[a-z.-]+$/.test(a.command) && a.address), acts);
  return acts;
};

// before the first look
setStripMoney(null);
check('before the first look: nothing is drawn', !stripBlocks({ pods: [], narrow: false }).length && !Object.keys(stripTitleBar({ pods: [], narrow: false })).length);

// no key
let b = stripBlocks({ pods: [], narrow: true, money: { key: 'none', last: null, answering: false, lowCredits: 5 } });
let acts = valid('no key', b);
check('no key: says not connected yet', /not connected yet/.test(text(b)) && !/\$/.test(text(b)), b);
check('no key: Connect is offered', acts.some((a: any) => a.command === 'runpod.connect.show'));
{
  check('no key: one small line, one button, and it leads to RunPod\'s settings', b.length === 1 && b[0].kind === 'note' && b[0].tone === 'muted' && b[0].text.length < 90 && b[0].actions.length === 1
    && `runpod.${STRIP_COMMANDS.connect}` === OPEN_SETTINGS_COMMAND && b[0].actions[0].command === OPEN_SETTINGS_COMMAND && b[0].actions[0].label === OPEN_SETTINGS_LABEL && STRIP_SETTINGS_LABEL === OPEN_SETTINGS_LABEL, b);
  check('no key: the button only opens settings (no key, no yes carried)', !b[0].actions[0].args && b[0].actions[0].tone !== 'danger');
}
check('no key: the badge says Not connected', (stripTitleBar({ pods: [], narrow: false, money: { key: 'none', last: null, answering: false, lowCredits: 5 } }) as any).pods.text === 'Not connected');
check('the badge piece is a title bar badge', STRIP_BADGE.kind === 'badge' && STRIP_BADGE.id === 'pods');

// no pods
b = stripBlocks({ pods: [], narrow: false, money: kept(), now: NOW });
acts = valid('no pods', b);
check('no pods: 0 running, $0.00 an hour, credits shown', badge(b, 'running').text === '0' && badge(b, 'per-hour').text === '$0.00' && badge(b, 'credits').text === '$20.00', b);
check('no pods: no Stop all', !acts.some((a: any) => a.command === 'runpod.pods.stop-all'));
check('no pods: the badge says None running', (stripTitleBar({ pods: [], narrow: false, money: kept() }) as any).pods.text === 'None running');

// two pods
b = stripBlocks({ pods: [], narrow: false, money: kept({ last: { running: two, credits: 20, readAt: NOW } }), now: NOW });
acts = valid('two pods', b);
check('two pods: 2 running at $1.13 an hour', badge(b, 'running').text === '2' && badge(b, 'per-hour').text === '$1.13' && /Chat pod, Image pod/.test(badge(b, 'running').ticker), b);
check('two pods: Stop all is there, without a yes', acts.some((a: any) => a.command === 'runpod.pods.stop-all' && !a.args?.yes));
const tb: any = stripTitleBar({ pods: [], narrow: false, money: kept({ last: { running: two, credits: 20, readAt: NOW } }) });
check('two pods: the badge', tb.pods.text === '2 running, $1.13 an hour' && tb.pods.tone === 'accent', tb);
check('two pods, phone: the badge is short', (stripTitleBar({ pods: [], narrow: true, money: kept({ last: { running: two, credits: 20, readAt: NOW } }) }) as any).pods.text === '2 running');

// the app's pods before RunPod's list is read
const appPods: AppPodView[] = [{ plugin: 'chat', tab: 't1', pod: 'main', label: 'Chat pod', state: 'running', stateLabel: 'Running', pricePerHour: 0.5 }];
b = stripBlocks({ pods: appPods, narrow: false, money: kept({ last: null }), now: NOW });
check('before RunPod answers: the app\'s own pods are counted', badge(b, 'running').text === '1' && badge(b, 'per-hour').text === '$0.50' && badge(b, 'credits').text === 'Not read yet', b);

// low credits
b = stripBlocks({ pods: [], narrow: false, money: kept({ last: { running: two, credits: 3.2, readAt: NOW } }), now: NOW });
valid('low credits', b);
check('low credits: said in words and marked', badge(b, 'credits').text === '$3.20, low' && badge(b, 'credits').tone === 'warning' && b.some((x) => x.id === 'strip-low'), b);
check('low credits: the badge warns', /low credits/.test((stripTitleBar({ pods: [], narrow: true, money: kept({ last: { running: two, credits: 3.2, readAt: NOW } }) }) as any).pods.text));

// RunPod not answering
const away = kept({ answering: false, problem: 'RunPod did not answer in time.', last: { running: two, credits: 20, readAt: NOW - 3 * 60_000 } });
b = stripBlocks({ pods: [], narrow: false, money: away, now: NOW });
valid('not answering', b);
check('not answering: it says so', b.some((x) => x.id === 'strip-away' && /RunPod is not answering/.test(x.title) && /3 minutes ago/.test(x.text)), b);
check('not answering: the last numbers stay, marked old', badge(b, 'running').text === '2 (old)' && badge(b, 'per-hour').text === '$1.13 (old)' && badge(b, 'credits').text === '$20.00 (old)', b);
check('not answering: the badge warns', (stripTitleBar({ pods: [], narrow: false, money: away }) as any).pods.tone === 'warning');
b = stripBlocks({ pods: [], narrow: false, money: kept({ answering: false, last: null }), now: NOW });
check('not answering before any numbers: says nothing was read', /Nothing was read yet/.test(text(b)));

// the stop-all question
b = stripBlocks({ pods: [], narrow: false, money: kept({ last: { running: two, credits: 20, readAt: NOW }, asking: { pods: ['Chat pod', 'Image pod'] } }), now: NOW });
acts = valid('asking', b);
const ask = b.find((x) => x.id === 'strip-ask');
check('asking: names the pods and says the disk is kept and costs', ask && /Chat pod, Image pod/.test(ask.text) && ask.text.includes(STOP_KEEPS_DISK) && /still costs money/.test(STOP_KEEPS_DISK), ask);
check('asking: yes and keep', acts.some((a: any) => a.command === 'runpod.pods.stop-all' && a.args?.yes === true) && acts.some((a: any) => a.command === 'runpod.pods.stop-all.keep'));

// the watcher's latest look is used when the app hands none
setStripMoney(kept({ last: { running: two, credits: 20, readAt: NOW } }));
check('the watcher\'s look is used when none is handed', badge(stripBlocks({ pods: [], narrow: false }), 'running')?.text === '2');
setStripMoney(null);

console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ RunPod strip: ${passed} checks`);
if (failed) proc.exit(1);
