/**
 * The built-in Claude tab (`tabs/claude.ts`) and the chat box under the other tabs (`chatbox.ts`). Made-up answers
 * only: a made-up RunPod behind the real guard and the real plain-words picker (newpod/picker.test.ts `world`), a
 * made-up Claude, the app's commands answered by a made-up shell, the chat table held in memory.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/tabs/claude.test.ts
 *
 * Fails when:
 *   - the app does not open on Claude, or Claude is not the first built-in tab
 *   - a pod asked for by purpose or by part does not show as a card with the parts, the reason, the price an hour,
 *     the cheaper one and a plain line under each technical word, and its four buttons
 *   - yes, cheaper and no do not work the same by words and by button; an old card's buttons are not shown as used,
 *     or an old card can start a pod
 *   - over the hourly limit offers a Yes; RunPod not answering or a usage limit is not said plainly
 *   - the chat is not the same after a reload (a new tab on the same table); Clear does not ask first
 *   - the website is not shown beside the chat when Claude uses it, with Take over
 *   - a key typed in is kept or shown; read aloud is on to begin with, or the answer is not spoken when it is on
 *   - the box under another tab does not open this one with what he typed or said
 *   - a page is not a valid page@1 document, a press is not one of the tab's commands, or phone and wide differ in
 *     what they hold
 */
import { pageActions, pageProblems, type PageDoc } from '../../../../../framework/core/engines/page';
import { POD_COMMAND_IDS, WEBSITE_VOICE_IDS } from '../commands/index';
import { world, memoryTable } from '../newpod/picker.test';
import { createChatEngine } from '../chat/engine';
import { createChatStore } from '../chat/store';
import { createRunpodApp, memoryTabStore } from '../app';
import { createMadeUpPods, createBrokerDoor, type BusRun } from './contract';
import { createTabRegistry } from './registry';
import { BUILTIN_TABS, readyTabs, type BuiltinTab } from './builtin';
import { CHATBOX_SKIPS, chatboxBlocks, hasChatbox } from '../chatbox';
import {
  CLAUDE_COMMAND_IDS, CLAUDE_TAB_MANIFEST, CLAUDE_TAB_SETTINGS, PLAIN_WORDS, READ_ALOUD_SETTING, createClaudeTab, currentClaudeTab, screen, useClaudeTab,
  type ClaudeTab,
} from './claude';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
};

const VIDEO_PICK = {
  compute: 'gpu', type: 'NVIDIA GeForce RTX 4090', count: 1, memoryGb: 32, diskGb: 100, template: 'runpod-torch-v240',
  reason: 'A 4090 renders and encodes video quickly.', cheaper: { compute: 'gpu', type: 'NVIDIA RTX A4000', count: 1, givesUp: 'Renders take about twice as long.' },
};
const A4000_PICK = { ...VIDEO_PICK, type: 'NVIDIA RTX A4000', reason: 'Enough for light work.', cheaper: null };

function fakeShell() {
  const calls: Array<{ command: string; args: any }> = [];
  const answers: Record<string, (args: any) => any> = {
    [`runpod.${POD_COMMAND_IDS.running}`]: () => ({ ok: true, said: 'One pod is running: GPU box, $0.69 an hour.' }),
    [`runpod.${WEBSITE_VOICE_IDS.read}`]: () => ({ ok: true, said: 'The page is Billing. It says: Balance $12.00.' }),
  };
  const run = async (command: string, args: any = {}) => {
    calls.push({ command, args });
    const f = answers[command];
    return f ? f(args) : { ok: false, code: 'not_available', message: `${command} is not there` };
  };
  return { run, calls };
}

/** a Claude tab on a world: the real chat engine, picker and guard; the chat table in memory */
function tabWorld(pick: unknown = VIDEO_PICK, limit = 5, o: { table?: ReturnType<typeof memoryTable> } = {}) {
  const w = world(pick, limit);
  const shell = fakeShell();
  const table = o.table ?? memoryTable();
  let chatNext: unknown = 'A pod is a computer you rent by the hour on RunPod.';
  const claude = async () => { if (chatNext instanceof Error) throw chatNext; return String(chatNext); };
  let clock = Date.parse('2027-01-02T10:00:00Z');
  const now = () => (clock += 1000);
  const store = createChatStore({ table: () => table, now });
  const settings = new Map<string, unknown>();
  const beside: string[] = [];
  let shown = 0;
  const make = (): ClaudeTab => createClaudeTab({
    engine: createChatEngine({ picker: w.picker, setups: w.setups, store, person: 'owner', run: shell.run, claude, now }),
    readAloud: () => settings.get(READ_ALOUD_SETTING) === true,
    setReadAloud: async (on) => { settings.set(READ_ALOUD_SETTING, on); },
    website: async (tab) => { beside.push(tab); return { ok: true, said: 'shown' }; },
    showTab: async () => { shown++; },
  });
  return { ...w, shell, chatTable: table, tab: make(), make, settings, beside, shownTab: () => shown, sayClaude: (v: unknown) => { chatNext = v; } };
}

const created = (w: { rp: { calls: string[] } }) => w.rp.calls.filter((c) => c.startsWith('create')).length;
const asDoc = (blocks: any): PageDoc => ({ kind: 'page', screen: 'runpod', title: 'Claude', address: 'view:amberx-desktop/panel:runpod/tab:claude', blocks: Array.isArray(blocks) ? blocks : blocks.blocks, dialog: null } as any);
const walk = (bs: any[]): any[] => { const out: any[] = []; for (const b of bs ?? []) { out.push(b); if (b.kind === 'section') out.push(...walk(b.blocks)); } return out; };
const draw = async (t: ClaudeTab, narrow = false) => walk((await t.blocks({ narrow })) as any[]);
const presses = (bs: any[]) => pageActions(asDoc(bs));
const pressOf = async (t: ClaudeTab, id: string) => presses((await t.blocks({ narrow: false })) as any[]).find((p) => p.id === id) as any;
const textOf = (bs: any[]) => JSON.stringify(bs);
/** a press, run as the desk runs it: its command's local name on the tab, with its args and the typed fields */
const press = async (t: ClaudeTab, p: any, typed: Record<string, unknown> = {}) => {
  if (!p) return { ok: false, said: 'no such press' } as any;
  if (p.disabled) return { ok: false, said: `disabled: ${p.disabled}` } as any;
  return t.run(String(p.command).replace(/^runpod\./, ''), { ...(p.args ?? {}), ...typed, ...(p.confirm ? { confirm: true } : {}) });
};
const cardSections = (bs: any[]) => bs.filter((b) => b.kind === 'section' && String(b.id).startsWith('card-'));
const tabIds = new Set(CLAUDE_TAB_MANIFEST.map((c) => `runpod.${c.id}`));

async function main() {
  /* ---------------------------------------------------------------- the first tab, ready */
  check('Claude is the first built-in tab and is ready', BUILTIN_TABS[0]!.id === 'claude' && BUILTIN_TABS[0]!.ready === true && readyTabs()[0]!.id === 'claude');
  check('the tab declares its commands with words to say, in one group', CLAUDE_TAB_MANIFEST.every((c) => c.phrases.length > 0 && c.group === 'Claude' && !!c.label) && new Set(CLAUDE_TAB_MANIFEST.map((c) => c.id)).size === CLAUDE_TAB_MANIFEST.length);
  check('read aloud is a setting, off to begin with, with a plain name and a level', CLAUDE_TAB_SETTINGS.length === 1 && CLAUDE_TAB_SETTINGS[0]!.default === false && !!CLAUDE_TAB_SETTINGS[0]!.label && !!CLAUDE_TAB_SETTINGS[0]!.level);

  useClaudeTab(null);
  const off = await screen({ tab: 'claude', narrow: true, run: async () => ({ ok: true }) }) as any[];
  check('not connected: the tab says so and offers the Pods tab, a valid page', off.some((b) => b.kind === 'state' && b.id === 'claude-off') && !pageProblems(asDoc(off)).length, pageProblems(asDoc(off)));
  check('not connected: no chat box under the other tabs', !chatboxBlocks({ tab: 'pods', builtin: 'pods', narrow: false }).length);

  /* ---------------------------------------------------------------- empty, then a pod by purpose */
  {
    const w = tabWorld();
    let bs = await draw(w.tab);
    check('empty: says so and offers examples that are presses', bs.some((b) => b.kind === 'state' && b.state === 'empty' && b.actions.length >= 3 && b.actions.every((x: any) => x.command === `runpod.${CLAUDE_COMMAND_IDS.say}`)));
    check('the box: a text area with Send and Talk (the microphone)', (() => { const f = bs.find((b) => b.kind === 'form' && b.id === 'claude-box'); return f && f.fields[0].kind === 'area' && f.actions.map((x: any) => x.id).join() === 'send,talk' && f.actions[1].icon === 'mic'; })());
    const sent = await press(w.tab, await pressOf(w.tab, 'send'), { words: 'a pod for making videos' });
    check('by purpose: Send gives a card', sent.ok && !!sent.card && created(w) === 0, sent);
    bs = await draw(w.tab);
    const card = cardSections(bs)[0];
    const t = textOf(card);
    check('the card shows the graphics card, memory, disk, the reason and the real price an hour', /RTX 4090/.test(t) && /32 GB/.test(t) && /100 GB/.test(t) && /renders and encodes/.test(t) && /\$0\.690 an hour/.test(t), t.slice(0, 900));
    check('the card shows the cheaper choice with what it gives up', /Cheaper choice/.test(t) && /A4000/.test(t) && /twice as long/.test(t));
    check('every technical word has a plain line under it', [PLAIN_WORDS['Graphics card'], PLAIN_WORDS.Memory, PLAIN_WORDS.Disk, PLAIN_WORDS.Price].every((l) => t.includes(JSON.stringify(l!).slice(1, 30))));
    check('the card has Yes, The cheaper one, Save for later and No', card.blocks.find((b: any) => b.kind === 'actions').items.map((x: any) => x.args.reply).join() === 'yes,cheaper,save,no');
    check('status is a word', /Waiting for your yes/.test(card.text));
    check('what he said is in the chat', bs.some((b) => b.kind === 'note' && /^You/.test(b.title) && b.text === 'a pod for making videos'));
    const doc = asDoc(await w.tab.blocks({ narrow: false }));
    check('a valid page@1 document', !pageProblems(doc).length, pageProblems(doc));
    const foreign = presses(doc.blocks).filter((p) => !tabIds.has(p.command));
    check('every press is one of the tab\'s commands', !foreign.length, foreign.map((p) => p.command));
    check('every press has an address', presses(doc.blocks).every((p) => !!p.address));
    const phone = await draw(w.tab, true);
    check('phone and wide hold the same chat and the same presses', presses(phone).map((p) => p.id).join() === presses(bs).map((p) => p.id).join() && cardSections(phone).length === 1);

    /* yes by button */
    const yes = await press(w.tab, await pressOf(w.tab, `card-yes-${sent.card}`));
    check('Yes by button makes the pod, once', yes.ok && created(w) === 1, yes);
    bs = await draw(w.tab);
    const used = cardSections(bs)[0].blocks.find((b: any) => b.kind === 'actions').items;
    check('an answered card keeps its buttons, shown as used (disabled, with why)', used.length >= 2 && used.every((x: any) => /answered/.test(x.disabled ?? '')));
    const again = await w.tab.run(CLAUDE_COMMAND_IDS.answer, { card: sent.card, reply: 'yes' });
    check('its yes sent again does nothing', !again.ok && created(w) === 1, again);
  }

  /* ---------------------------------------------------------------- by part, two cards, his own disk; an old card */
  {
    const w = tabWorld(A4000_PICK);
    const first = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'yo, set up a 4090' });
    check('by part: he gets the part he named', /RTX 4090/.test(textOf(cardSections(await draw(w.tab))[0])));
    const second = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'two 4090s with 300 gigs of disk' });
    const bs = await draw(w.tab);
    const cards = cardSections(bs);
    check('two cards in the chat', cards.length === 2 && first.card !== second.card);
    check('his own disk size and two of them on the new card', /2 × RTX 4090/.test(textOf(cards[1])) && /300 GB/.test(textOf(cards[1])), textOf(cards[1]).slice(0, 500));
    const oldButtons = cards[0].blocks.find((b: any) => b.kind === 'actions').items;
    check('the old card\'s buttons are shown as used', oldButtons.every((x: any) => !!x.disabled) && /Replaced/.test(cards[0].text));
    const forced = await w.tab.run(CLAUDE_COMMAND_IDS.answer, { card: first.card, reply: 'yes' });
    check('an old card cannot start a pod', !forced.ok && created(w) === 0 && /old card|answered/.test(forced.said), forced);
    const more = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'more disk' });
    check('"more disk" makes a new card', !!more.card && more.card !== second.card && created(w) === 0);
    const no = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'nah' });
    check('"nah" by words: nothing made', no.ok && created(w) === 0 && /no pod/i.test(no.said), no);
  }

  /* ---------------------------------------------------------------- cheaper and no, by words and by button */
  {
    const w = tabWorld();
    await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    const c = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'the cheaper one' });
    check('"the cheaper one" by words makes the cheaper pod', c.ok && created(w) === 1 && (w.rp.made[0] as any).gpuTypeIds[0] === 'NVIDIA RTX A4000', c);
    const r2 = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    const cb = await press(w.tab, await pressOf(w.tab, `card-cheaper-${r2.card}`));
    check('The cheaper one by button does the same', cb.ok && created(w) === 2 && (w.rp.made[1] as any).gpuTypeIds[0] === 'NVIDIA RTX A4000', cb);
    const r3 = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    const nb = await press(w.tab, await pressOf(w.tab, `card-no-${r3.card}`));
    check('No by button: nothing made', nb.ok && created(w) === 2, nb);
    const r4 = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    const yw = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'yeah' });
    check('"yeah" by words makes the newest card\'s pod', yw.ok && created(w) === 3 && !!r4.card, yw);
    const sv = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    const sb = await press(w.tab, await pressOf(w.tab, `card-save-${sv.card}`));
    check('Save for later by button keeps a setup, starts nothing', sb.ok && created(w) === 3 && /Saved as/.test(sb.said), sb);
  }

  /* ---------------------------------------------------------------- over the hourly limit */
  {
    const w = tabWorld(VIDEO_PICK, 0.5);
    const r = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    const card = cardSections(await draw(w.tab))[0];
    check('over the limit: the card says why and has no Yes', /over your limit/.test(textOf(card)) && !card.blocks.find((b: any) => b.kind === 'actions').items.some((x: any) => x.args.reply === 'yes'));
    const y = await w.tab.run(CLAUDE_COMMAND_IDS.answer, { card: r.card, reply: 'yes' });
    check('over the limit: a yes sent anyway makes nothing', !y.ok && created(w) === 0, y);
  }

  /* ---------------------------------------------------------------- RunPod not answering; usage limit; a key */
  {
    const w = tabWorld();
    w.rp.setDown(true);
    const r = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    const bs = await draw(w.tab);
    check('RunPod not answering: said plainly, as a word, no card', !r.ok && r.code === 'not_answering' && !cardSections(bs).length && bs.some((b) => b.kind === 'note' && /Not answering/.test(b.title) && /RunPod is not answering/.test(b.text)), r);
    w.rp.setDown(false);
    w.sayClaude(new Error('429 Too Many Requests: you hit your weekly limit'));
    const q = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'what is a template' });
    const bq = await draw(w.tab);
    check('a usage limit is said plainly, with a note above the box', !q.ok && q.code === 'usage_limit' && bq.some((b) => b.id === 'claude-limit') && bq.some((b) => b.kind === 'note' && /Usage limit/.test(b.title)), q);
    const k = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'my key is rpa_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd' });
    const bk = await draw(w.tab);
    check('a key typed in is never kept or shown', !k.ok && !textOf(bk).includes('rpa_ABCDEFGHIJ'), k);
    check('the box says never to type a key', /Never type a password, a card number or a key/.test(textOf(bk)));
  }

  /* ---------------------------------------------------------------- the same chat after a reload; Clear asks first */
  {
    const table = memoryTable();
    const w = tabWorld(VIDEO_PICK, 5, { table });
    const r = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    const before = presses(await draw(w.tab)).map((p) => p.id).join();
    const reloaded = w.make();
    const after = await draw(reloaded);
    check('the same chat after a reload (a new tab on the same table)', presses(after).map((p) => p.id).join() === before && cardSections(after).length === 1);
    const y = await press(reloaded, await pressOf(reloaded, `card-yes-${r.card}`));
    check('the card made before the reload is still the one a yes counts for', y.ok && created(w) === 1, y);
    const clearP = await pressOf(reloaded, 'clear');
    check('Clear asks first (a confirm on the press)', !!clearP && /Clear the whole chat/.test(clearP.confirm ?? ''));
    const ask = await reloaded.run(CLAUDE_COMMAND_IDS.clear, {});
    check('Clear by voice without a yes asks first and clears nothing', ask.ok && ask.waiting === true && table.rows_.size > 0);
    const cl = await press(reloaded, clearP);
    check('Clear with its yes empties the chat', cl.ok && table.rows_.size === 0 && (await draw(reloaded)).some((b) => b.state === 'empty'), cl);
  }

  /* ---------------------------------------------------------------- the website beside the chat */
  {
    const w = tabWorld();
    const r = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'read the website' });
    const bs = await draw(w.tab);
    check('Claude uses the website: it is shown beside the chat', r.ok && r.website === 'shown' && w.beside.join() === 'claude', r);
    const note = bs.find((b) => b.kind === 'note' && /using the RunPod website/.test(b.title ?? ''));
    check('the chat says so, with Take over', !!note && note.actions.some((x: any) => x.label === 'Take over' && x.command === 'runpod.website.takeover'));
    check('its presses are the website panel\'s and the viewer\'s commands', note.actions.map((x: any) => x.command).join() === 'runpod.website.beside,runpod.website.takeover');
  }

  /* ---------------------------------------------------------------- talk and read aloud */
  {
    const w = tabWorld();
    const l = await press(w.tab, await pressOf(w.tab, 'talk'));
    check('Talk listens once and names where the words go', l.ok && l.listen?.command === `runpod.${CLAUDE_COMMAND_IDS.say}` && l.listen.arg === 'words');
    check('while listening the box says so', /Listening/.test(textOf(await draw(w.tab))));
    const said = await w.tab.run(CLAUDE_COMMAND_IDS.talk, { words: 'what is running' });
    check('what he said goes in the chat and is answered as text, not spoken (read aloud is off)', said.ok && /GPU box/.test(said.said) && said.speak === undefined, said);
    const ra = await pressOf(w.tab, 'read-aloud');
    check('the read aloud switch shows off', ra.on === false);
    await press(w.tab, ra);
    check('turned on, the switch shows on', (await pressOf(w.tab, 'read-aloud')).on === true);
    const spoken = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'what is running' });
    check('with read aloud on, the answer is spoken too', spoken.speak === spoken.said && !!spoken.said);
  }

  /* ---------------------------------------------------------------- long text, many messages */
  {
    const w = tabWorld();
    w.sayClaude('word '.repeat(500).trim());
    for (let i = 0; i < 25; i++) await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: `what is a template number ${i}` });
    const bs = await draw(w.tab);
    check('many messages: the newest are shown, with Show older', bs.some((b) => b.id === 'claude-older') && !pageProblems(asDoc(bs)).length, pageProblems(asDoc(bs)));
    await w.tab.run(CLAUDE_COMMAND_IDS.older, {});
    check('Show older shows them all', !(await draw(w.tab)).some((b) => b.id === 'claude-older'));
  }

  /* ---------------------------------------------------------------- axHub not answering */
  {
    const table = memoryTable();
    const w = tabWorld(VIDEO_PICK, 5, { table });
    table.down(true);
    const bs = await draw(w.tab);
    check('the chat cannot be read: says so, Try again, the box stays', bs.some((b) => b.kind === 'state' && b.state === 'away') && bs.some((b) => b.id === 'claude-box') && !pageProblems(asDoc(bs)).length);
    const r = await w.tab.run(CLAUDE_COMMAND_IDS.say, { words: 'a pod for making videos' });
    check('nothing is made while the chat cannot be kept', !r.ok && created(w) === 0);
  }

  /* ---------------------------------------------------------------- the app: opens on Claude; the box on another tab opens it */
  {
    const w = tabWorld();
    const pods = createMadeUpPods();
    const appCalls: string[] = [];
    let app: ReturnType<typeof createRunpodApp>;
    const run: BusRun = async (command, args = {}) => {
      appCalls.push(command);
      if (command === 'amberx.apps') return { ok: true, apps: [] };
      if (command.startsWith('runpod.chat.')) return { ok: true, ...(await tab.run(command.slice('runpod.'.length), args)) };
      return { ok: false, code: 'not_available', message: `no ${command}` };
    };
    const tab = createClaudeTab({
      engine: createChatEngine({ picker: w.picker, setups: w.setups, store: createChatStore({ table: () => memoryTable() }), person: 'owner', run: w.shell.run, claude: async () => 'ok' }),
      showTab: async () => app.show('claude'),
      website: async () => ({ ok: true, said: 'shown' }),
    });
    useClaudeTab(tab);
    check('the tab is the current one', currentClaudeTab() === tab);
    const builtin: BuiltinTab[] = BUILTIN_TABS.map((t) => (t.id === 'claude' ? t : { ...t, screen: () => [{ kind: 'text', id: `${t.id}-body`, text: `${t.title} here` }] }));
    app = createRunpodApp({ run, registry: createTabRegistry({ run }), pods, door: createBrokerDoor(pods), connect: { screen: async () => ({ blocks: [] }) } as any, hasKey: async () => true, store: memoryTabStore(), builtin });
    await app.load();
    check('the app opens on Claude', app.current() === 'claude', app.current());
    let page: any = await app.screen({ width: 1200 });
    check('on Claude: the chat, and no second box under it', walk(page.blocks).some((b) => b.id === 'claude-box') && !walk(page.blocks).some((b) => b.id === 'chatbox') && !pageProblems(page).length, pageProblems(page));
    await app.show('pods');
    page = await app.screen({ width: 390 });
    const box = walk(page.blocks).find((b) => b.id === 'chatbox');
    check('another tab has the box at the bottom', !!box && page.blocks[page.blocks.length - 1].id === 'chatbox' && !pageProblems(page).length, pageProblems(page));
    check('the box is on every tab but Claude', hasChatbox({ builtin: 'pods' }) && !hasChatbox({ builtin: 'claude' }) && CHATBOX_SKIPS.join() === 'claude' && !chatboxBlocks({ tab: 'claude', builtin: 'claude', narrow: true }).length);
    const ask = box.actions.find((x: any) => x.id === 'chatbox-ask');
    const r: any = await run(ask.command, { ...ask.args, words: 'a pod for making videos' });
    check('the box on another tab opens this one with what he typed', r.ok && app.current() === 'claude' && !!r.card, r);
    page = await app.screen({ width: 390 });
    check('what he typed is in the chat, with its card', /a pod for making videos/.test(JSON.stringify(page)) && walk(page.blocks).some((b) => String(b.id).startsWith('card-')));
    await app.show('lessons');
    const talk = walk(((await app.screen({ width: 1200 })) as any).blocks).find((b) => b.id === 'chatbox').actions.find((x: any) => x.id === 'chatbox-talk');
    const heard: any = await run(talk.command, { ...talk.args, words: 'what is running' });
    check('Talk in the box on another tab opens this one with what he said', heard.ok && app.current() === 'claude' && /GPU box/.test(heard.said), heard);
    useClaudeTab(null);
  }

  console.log(`claude tab: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exitCode = 1;
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
