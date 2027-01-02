/**
 * The chat behind the Claude tab (`engine.ts`, with `cards.ts` and `store.ts`). Made-up answers only: a made-up
 * RunPod behind the real guard and the real plain-words picker (newpod/picker.test.ts `world`), a made-up Claude,
 * the app's commands answered by a made-up shell, the chat table held in memory. Nothing reaches RunPod or Claude.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/chat/engine.test.ts
 *
 * Fails when:
 *   - a pod asked for by purpose or by part does not end in a card with the reason, the real price and a cheaper one
 *   - what he names (the part, two of them, his own disk size) is not what the card has
 *   - anything is made on RunPod without his yes in the chat; "yeah", "the cheaper one", "save it for later" and
 *     "nah" (and the functions the buttons call) do not do what the buttons do
 *   - an old card's yes counts for a new one, or one yes makes two pods
 *   - "more disk", "make it cheaper", "stop it when I'm done" do not make a new card
 *   - over the hourly limit can still be made; RunPod not answering breaks the chat instead of saying so
 *   - the chat is not the same after a reload; Clear leaves anything behind
 *   - a usage limit is not said plainly; a key typed into the chat is kept or shown
 *   - the app's commands (what is running, delete, the lessons, the website) are not reached, or a delete runs
 *     without its own yes card
 */
import { LESSON_COMMAND_IDS, POD_COMMAND_IDS, WEBSITE_VOICE_IDS } from '../commands/index';
import { world } from '../newpod/picker.test';
import { memoryTable } from '../newpod/picker.test';
import { DONE_IDLE_MINUTES, cardButtons, type PodCard } from './cards';
import { createChatEngine, isPodAsk, podContent, routeOf, usageLimitOf } from './engine';
import { createChatStore } from './store';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
};

/** what the made-up Claude picks (the picker checks it against the made-up RunPod's list) */
const VIDEO_PICK = {
  compute: 'gpu', type: 'NVIDIA GeForce RTX 4090', count: 1, memoryGb: 32, diskGb: 100, template: 'runpod-torch-v240',
  reason: 'A 4090 renders and encodes video quickly.', cheaper: { compute: 'gpu', type: 'NVIDIA RTX A4000', count: 1, givesUp: 'Renders take about twice as long.' },
};
const A4000_PICK = { ...VIDEO_PICK, type: 'NVIDIA RTX A4000', reason: 'Enough for light work.', cheaper: null };

/** a made-up shell: the app's commands, answered the way they answer */
function fakeShell() {
  const calls: Array<{ command: string; args: any }> = [];
  const answers: Record<string, (args: any) => any> = {
    [`runpod.${POD_COMMAND_IDS.running}`]: () => ({ ok: true, said: 'One pod is running: GPU box, $0.69 an hour.' }),
    [`runpod.${POD_COMMAND_IDS.cost}`]: () => ({ ok: true, said: 'Right now $0.69 an hour; $4.10 so far today.' }),
    [`runpod.${POD_COMMAND_IDS.remove}`]: (a) => ({ ok: true, waiting: true, ask: 'ask-del-1', said: `Delete ${a.words}? Its disk and files are lost. Nothing is done until you say "yes delete ${a.words}", or "no".` }),
    [`runpod.${POD_COMMAND_IDS.start}`]: (a) => ({ ok: true, waiting: true, ask: 'ask-start-1', said: `Start ${a.words}? It costs $0.69 an hour. Nothing is done until you say "yes start ${a.words}", or "no".` }),
    [`runpod.${POD_COMMAND_IDS.stop}`]: (a) => ({ ok: true, said: `Stopped ${a.words}. Its disk is kept.` }),
    [`runpod.${POD_COMMAND_IDS.yes}`]: (a) => ({ ok: true, said: `Done: ${a.ask}.` }),
    [`runpod.${POD_COMMAND_IDS.no}`]: () => ({ ok: true, said: 'Nothing was done.' }),
    [`runpod.${POD_COMMAND_IDS.stopAll}`]: (a) => (a.yes ? { ok: true, said: 'Stopped GPU box.' } : { ok: true, waiting: true, said: 'This stops GPU box. Say "yes stop all pods" to stop them, or "keep them".' }),
    [`runpod.${POD_COMMAND_IDS.keep}`]: () => ({ ok: true, said: 'Nothing was stopped.' }),
    [`runpod.${POD_COMMAND_IDS.logs}`]: (a) => ({ ok: true, said: `The last lines of ${a.words}: started.` }),
    [`runpod.${LESSON_COMMAND_IDS.next}`]: () => ({ ok: true, said: 'Step 2: make a RunPod account.' }),
    [`runpod.${LESSON_COMMAND_IDS.repeat}`]: () => ({ ok: true, said: 'Step 1: what a pod is.' }),
    [`runpod.${WEBSITE_VOICE_IDS.read}`]: () => ({ ok: true, said: 'The page is Billing. It says: Balance $12.00.' }),
    [`runpod.${WEBSITE_VOICE_IDS.press}`]: (a) => ({ ok: true, waiting: true, name: a.words, said: `"${a.words}" pays $25. Nothing is pressed until you say "yes press ${a.words}", or "no".` }),
    [`runpod.${WEBSITE_VOICE_IDS.yes}`]: (a) => ({ ok: true, said: `Pressed it (${a.words}).` }),
    [`runpod.${WEBSITE_VOICE_IDS.no}`]: () => ({ ok: true, said: 'Nothing was pressed.' }),
  };
  const run = async (command: string, args: any = {}) => {
    calls.push({ command, args });
    const f = answers[command];
    return f ? f(args) : { ok: false, code: 'not_available', message: `${command} is not there` };
  };
  return { run, calls, answers };
}

/** a chat on a world: the real picker and guard, a made-up Claude for plain questions, the chat table in memory */
function chatWorld(pick: unknown = VIDEO_PICK, limit = 5, o: { table?: ReturnType<typeof memoryTable> } = {}) {
  const w = world(pick, limit);
  const shell = fakeShell();
  const table = o.table ?? memoryTable();
  const chatAsked: string[] = [];
  let chatNext: unknown = 'A pod is a computer you rent by the hour on RunPod.';
  const claude = async (q: { prompt: string }) => { chatAsked.push(q.prompt); if (chatNext instanceof Error) throw chatNext; return String(chatNext); };
  const stops: any[] = [];
  let clock = Date.parse('2027-01-02T10:00:00Z');
  const now = () => (clock += 1000);
  const store = createChatStore({ table: () => table, now });
  const make = () => createChatEngine({
    picker: w.picker, setups: w.setups, store, person: 'owner', run: shell.run, claude, now,
    autoStop: async (p) => { stops.push(p); return { ok: true }; },
  });
  return { ...w, shell, chatTable: table, store, chat: make(), make, chatAsked, stops, sayClaude: (v: unknown) => { chatNext = v; } };
}

const created = (w: { rp: { calls: string[] } }) => w.rp.calls.filter((c) => c.startsWith('create')).length;

async function main() {
  /* ---------------------------------------------------------------- pure parts */
  check('a pod ask by purpose or by part is a pod ask', ['a pod for making videos', 'yo, set up 5090', 'two 4090s with 300 gigs of disk', 'I need a GPU for training'].every(isPodAsk) && !isPodAsk('what is a template'));
  check('nothing to go on is empty content', podContent('yo set me up a pod') === '' && podContent('set up a pod for making videos') !== '', podContent('yo set me up a pod'));
  check('commands are found by their words', routeOf('what is running')?.command === `runpod.${POD_COMMAND_IDS.running}` && routeOf('delete GPU box')?.args.words === 'GPU box' && routeOf('next lesson')?.command === `runpod.${LESSON_COMMAND_IDS.next}` && routeOf('read the website')?.website === true, [routeOf('delete GPU box')]);
  check('"stop all pods" is stop all, "stop GPU box" is stop', routeOf('stop all my pods')?.kind === 'stop-all' && routeOf('stop GPU box')?.args.words === 'GPU box');
  check('a usage limit is found in the words', usageLimitOf('Claude AI usage limit reached|1767364800').hit && usageLimitOf('You hit your weekly limit, resets Jan 5').resets === 'Jan 5' && !usageLimitOf('RunPod is not answering').hit);

  /* ---------------------------------------------------------------- a pod by purpose */
  {
    const w = chatWorld();
    const r = await w.chat.say('a pod for making videos');
    const card = r.card as PodCard;
    check('by purpose: a card', r.ok && card?.kind === 'pod' && card.state === 'open', r);
    check('the card has the card, memory, disk, the reason and the real price', card.pick.typeName === 'RTX 4090' && card.pick.memoryGb === 32 && card.pick.diskGb === 100 && /renders/.test(card.pick.reason) && card.pick.perHour === 0.69, card.pick);
    check('the card has a cheaper choice with what it gives up', card.cheaper?.typeName === 'RTX A4000' && card.cheaper.perHour === 0.25 && /graphics memory|twice as long/i.test(card.cheaper.givesUp ?? ''), card.cheaper);
    check('the answer says the price an hour', /\$0\.690 an hour/.test(r.said), r.said);
    check('the buttons are there for the screen', cardButtons(card).map((b) => b.id).join() === 'yes,cheaper,save,no');
    check('nothing was made on RunPod without his yes', created(w) === 0);
    check('what he said and the answer are kept', r.messages.length === 2 && r.messages[0]!.role === 'me' && r.messages[1]!.card?.id === card.id);
  }

  /* ---------------------------------------------------------------- a pod by part, his own disk, two of them */
  {
    const w = chatWorld(A4000_PICK);
    const r = await w.chat.say('yo, set up a 4090');
    check('by part: he gets the part he named, whatever Claude said', (r.card as PodCard)?.pick.typeName === 'RTX 4090', r.card);
    const two = await w.chat.say('two 4090s with 300 gigs of disk');
    const c = two.card as PodCard;
    check('two of them with his own disk size', c?.pick.count === 2 && c.pick.diskGb === 300 && c.pick.perHour === 1.38, c?.pick);
    check('a second card replaces the first', ((await w.chat.history()) as any).messages.filter((m: any) => m.card).map((m: any) => m.card.state).join() === 'replaced,open');
    const old = await w.chat.answer((r.card as PodCard).id, 'yes');
    check('an old card cannot start a pod', !old.ok && /old card/.test(old.said) && created(w) === 0, old);
    const big = await w.chat.say('actually 500 gigs');
    check('"actually 500 gigs" makes a new card with his disk', (big.card as PodCard)?.pick.diskGb === 500 && (big.card as PodCard).madeFrom === c.id && created(w) === 0, big.card);
    const more = await w.chat.say('more disk');
    check('"more disk" makes a new card with a bigger disk', (more.card as PodCard)?.pick.diskGb === 1000 && created(w) === 0, (more.card as PodCard)?.pick);
    const st = await w.chat.say("stop it when I'm done");
    check('"stop it when I\'m done" makes a new card that stops itself', (st.card as PodCard)?.stopWhenIdle === DONE_IDLE_MINUTES && /stop itself/.test(st.said), st.said);
    const y = await w.chat.say('yeah');
    check('"yeah" makes the newest card\'s pod, once', y.ok && created(w) === 1 && /being made on RunPod/.test(y.said), y);
    check('the pod made is exactly the card\'s: two 4090s, 1000 GB', (w.rp.made[0] as any).gpuCount === 2 && (w.rp.made[0] as any).volumeInGb === 1000 && (w.rp.made[0] as any).gpuTypeIds[0] === 'NVIDIA GeForce RTX 4090', w.rp.made[0]);
    check('it is set to stop itself', w.stops.length === 1 && w.stops[0].minutes === DONE_IDLE_MINUTES && /stops itself/.test(y.said));
    const again = await w.chat.say('do it');
    check('a second yes does nothing', !again.ok && created(w) === 1 && /Nothing waits/.test(again.said), again.said);
    const btn = await w.chat.answer((st.card as PodCard).id, 'yes');
    check('the same card\'s button after its yes does nothing', !btn.ok && created(w) === 1 && /answered already/.test(btn.said), btn.said);
  }

  /* ---------------------------------------------------------------- the cheaper one, save, no: by words and by the button functions */
  {
    const w = chatWorld();
    await w.chat.say('a pod for making videos');
    const r = await w.chat.say('the cheaper one');
    check('"the cheaper one" makes the cheaper pod', r.ok && created(w) === 1 && (w.rp.made[0] as any).gpuTypeIds[0] === 'NVIDIA RTX A4000', w.rp.made[0]);
    const h: any = await w.chat.history();
    check('its card says it made the cheaper one', h.messages.filter((m: any) => m.card).pop().card.state === 'made-cheaper');

    const a = await w.chat.say('a pod for making videos');
    const mc = await w.chat.say('make it cheaper');
    check('"make it cheaper" makes a new card on the cheaper choice', (mc.card as PodCard)?.pick.typeName === 'RTX A4000' && (mc.card as PodCard).id !== (a.card as PodCard).id && created(w) === 1, mc.card);
    const no = await w.chat.say('nah');
    check('"nah" makes nothing', no.ok && created(w) === 1 && /Nothing was made/.test(no.said));

    const b = await w.chat.say('a pod for making videos');
    const sv = await w.chat.say('save it as Video box');
    check('"save it as Video box" keeps the setup and makes nothing', sv.ok && created(w) === 1 && w.table.rows_.size === 1 && /Saved as "Video box"/.test(sv.said), sv.said);
    const use = await w.chat.say('use my saved Video box');
    check('a saved setup comes back as a card at today\'s price', (use.card as PodCard)?.name === 'Video box' && (use.card as PodCard).pick.perHour === 0.69 && created(w) === 1, use.said);
    const list = await w.chat.say('list my setups');
    check('the saved setups are listed', /"Video box"/.test(list.said), list.said);

    // the functions the buttons call
    const c = await w.chat.say('a pod for making videos');
    const nb = await w.chat.answer((c.card as PodCard).id, 'no');
    check('the No button makes nothing', nb.ok && created(w) === 1);
    const d = await w.chat.say('a pod for making videos');
    const sb = await w.chat.answer((d.card as PodCard).id, 'save', { name: 'Button box' });
    check('the Save for later button keeps it', sb.ok && created(w) === 1 && w.table.rows_.size === 2);
    const e = await w.chat.say('a pod for making videos');
    const cb = await w.chat.answer((e.card as PodCard).id, 'cheaper');
    check('the cheaper button makes the cheaper pod', cb.ok && created(w) === 2 && (w.rp.made[1] as any).gpuTypeIds[0] === 'NVIDIA RTX A4000');
    const f = await w.chat.say('a pod for making videos');
    const yb = await w.chat.answer((f.card as PodCard).id, 'yes');
    check('the Yes button makes the pick', yb.ok && created(w) === 3 && (w.rp.made[2] as any).gpuTypeIds[0] === 'NVIDIA GeForce RTX 4090');
    check('no card is answered twice', ((await w.chat.history()) as any).messages.filter((m: any) => m.card?.state === 'open').length === 0 && b.card);
  }

  /* ---------------------------------------------------------------- over the hourly limit */
  {
    const w = chatWorld(VIDEO_PICK, 0.5);
    const r = await w.chat.say('a pod for making videos');
    const card = r.card as PodCard;
    check('over the limit: the card says it is refused, with why', /over your limit of \$0\.500 an hour/.test(card.pick.refused ?? '') && cardButtons(card).every((b) => b.id !== 'yes'), card.pick.refused);
    const y = await w.chat.say('yeah');
    check('over the limit: "yeah" makes nothing', !y.ok && created(w) === 0 && /over your limit/.test(y.said), y.said);
    const y2 = await w.chat.answer(card.id, 'yes');
    check('over the limit: the Yes button makes nothing', !y2.ok && created(w) === 0);
    const c = await w.chat.say('the cheaper one');
    check('the cheaper one under the limit still works', c.ok && created(w) === 1, c.said);
    const none = chatWorld(VIDEO_PICK, 0);
    const n = await none.chat.say('a pod for making videos');
    check('no limit set: nothing that costs money starts', /No most-per-hour limit is set/.test((n.card as PodCard).pick.refused ?? '') && !(await none.chat.say('yeah')).ok && created(none) === 0);
  }

  /* ---------------------------------------------------------------- RunPod not answering */
  {
    const w = chatWorld();
    w.rp.setDown(true);
    const r = await w.chat.say('a pod for making videos');
    check('RunPod down: it says so plainly, no card', !r.ok && r.code === 'not_answering' && !r.card && /RunPod is not answering/.test(r.said), r);
    w.rp.setDown(false);
    const c = await w.chat.say('a pod for making videos');
    w.rp.setDown(true);
    const y = await w.chat.say('yeah');
    check('RunPod down at the yes: nothing made, the card stays open', !y.ok && created(w) === 0 && /still open/.test(y.said) && ((await w.chat.history()) as any).messages.filter((m: any) => m.card).pop().card.state === 'open', y.said);
    w.rp.setDown(false);
    const y2 = await w.chat.say('yeah');
    check('RunPod back: the yes works, once', y2.ok && created(w) === 1 && c.card);
  }

  /* ---------------------------------------------------------------- the same chat after a reload; Clear */
  {
    const w = chatWorld();
    const a = await w.chat.say('a pod for making videos');
    const reloaded = w.make();
    const h: any = await reloaded.history();
    check('after a reload the chat is the same', h.ok && h.messages.length === 2 && h.messages[1].card.id === (a.card as PodCard).id);
    const other = createChatEngine({ picker: w.picker, setups: w.setups, store: createChatStore({ table: () => w.chatTable }), person: 'owner', run: w.shell.run, claude: async () => 'x' });
    check('another device (a new store on the same table) sees the same chat', ((await other.history()) as any).messages.length === 2);
    const y = await reloaded.say('do it');
    check('after a reload the newest card still takes its yes', y.ok && created(w) === 1);
    const cl = await reloaded.clear();
    check('Clear empties the chat, and it stays empty after a reload', cl.ok && cl.removed === 4 && ((await w.make().history()) as any).messages.length === 0 && w.chatTable.rows_.size === 0, cl);
    check('Clear keeps the pods and saved setups', created(w) === 1 && /pods and saved setups are kept/.test((cl as any).said));
    check('after Clear no yes counts', !(await reloaded.say('yeah')).ok && created(w) === 1);
  }

  /* ---------------------------------------------------------------- the usage limit */
  {
    const w = chatWorld();
    w.claude.say(new Error('Claude AI usage limit reached, resets 3pm'));
    const r = await w.chat.say('a pod for making videos');
    check('a usage limit while picking is said plainly', !r.ok && r.code === 'usage_limit' && /usage limit on your Claude subscription/.test(r.said) && /3pm/.test(r.said) && created(w) === 0, r.said);
    w.sayClaude(new Error('429 Too Many Requests: you hit your weekly limit'));
    const q = await w.chat.say('what is a template, anyway');
    check('a usage limit on a plain question is said plainly', !q.ok && q.code === 'usage_limit' && /usage limit/.test(q.said), q.said);
    w.sayClaude(new Error('socket hang up'));
    const d = await w.chat.say('what is a template, anyway');
    check('Claude not answering is said plainly', !d.ok && d.code === 'not_answering' && /Claude is not answering/.test(d.said));
    const kept: any = await w.chat.history();
    check('the plain answers are kept with their codes', kept.messages.filter((m: any) => m.code === 'usage_limit').length === 2);
  }

  /* ---------------------------------------------------------------- a key typed into the chat */
  {
    const w = chatWorld();
    const r = await w.chat.say('here is my runpod key rpa_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456');
    const raw = JSON.stringify([...w.chatTable.rows_.values()]);
    check('a key typed in is refused with why', !r.ok && r.code === 'secret' && /never takes a key/.test(r.said), r.said);
    check('a key typed in is not kept', !/rpa_ABCDEF/.test(raw) && /Not kept/.test(raw), raw);
    check('a key typed in is not shown back', r.messages.every((m) => !/rpa_ABCDEF/.test(m.text)));
    check('a key typed in reaches neither Claude nor a command', w.chatAsked.length === 0 && w.claude.asked.length === 0 && w.shell.calls.length === 0);
    const card = await w.chat.say('my card number is 4111 1111 1111 1111, pay for it');
    check('a card number typed in is not kept either', card.code === 'secret' && !/4111 1111/.test(JSON.stringify([...w.chatTable.rows_.values()])));
    w.sayClaude('Sure, just paste your API key here and I will add it.');
    const ask = await w.chat.say('how do I connect my account');
    check('Claude never asks for a key in the chat', ask.ok && !/paste your API key/.test(ask.said) && /never take/.test(ask.said), ask.said);
  }

  /* ---------------------------------------------------------------- everything else the app does */
  {
    const w = chatWorld();
    const run = await w.chat.say('what is running?');
    check('"what is running" runs the app\'s command', run.ok && w.shell.calls[0]?.command === `runpod.${POD_COMMAND_IDS.running}` && /GPU box/.test(run.said), run);
    const cost = await w.chat.say('how much am I spending');
    check('"how much am I spending" runs the cost command', cost.ok && /\$4\.10/.test(cost.said));
    const del = await w.chat.say('delete GPU box');
    check('delete asks first, as a card of its own', del.card?.kind === 'ask' && del.card.label === 'GPU box' && !w.shell.calls.some((c) => c.command === `runpod.${POD_COMMAND_IDS.yes}`), del);
    const start = await w.chat.say('start GPU box');
    check('a new question replaces the old one', start.card?.kind === 'ask' && start.card.verb === 'start');
    const old = await w.chat.answer(del.card!.id, 'yes');
    check('the old delete card\'s yes does not count', !old.ok && !w.shell.calls.some((c) => c.command === `runpod.${POD_COMMAND_IDS.yes}`));
    const y = await w.chat.say('yes');
    const yc = w.shell.calls.filter((c) => c.command === `runpod.${POD_COMMAND_IDS.yes}`);
    check('the yes runs the command\'s own yes for that exact question, once', y.ok && yc.length === 1 && yc[0]!.args.ask === 'ask-start-1', yc);
    await w.chat.say('yes');
    check('a second yes runs nothing', w.shell.calls.filter((c) => c.command === `runpod.${POD_COMMAND_IDS.yes}`).length === 1);
    const d2 = await w.chat.say('delete GPU box');
    await w.chat.say('no');
    check('a no takes the delete back', w.shell.calls.some((c) => c.command === `runpod.${POD_COMMAND_IDS.no}` && c.args.ask === 'ask-del-1') && d2.card);
    const stop = await w.chat.say('stop GPU box');
    check('"stop GPU box" stops it at once (it saves money)', stop.ok && /Stopped GPU box/.test(stop.said));
    const all = await w.chat.say('stop all my pods');
    check('stop all asks first', all.card?.kind === 'ask' && !w.shell.calls.some((c) => c.args?.yes === true));
    await w.chat.answer(all.card!.id, 'yes');
    check('its yes stops them', w.shell.calls.some((c) => c.command === `runpod.${POD_COMMAND_IDS.stopAll}` && c.args.yes === true));
    const logs = await w.chat.say('read the logs of GPU box');
    check('the logs', /last lines of GPU box/.test(logs.said));
    const les = await w.chat.say('next lesson');
    check('the lessons', les.ok && /Step 2/.test(les.said));
    const web = await w.chat.say('read the website');
    check('driving the website says so', web.ok && web.website === true && /^On the RunPod website/.test(web.said) && (await w.chat.history() as any).messages.pop().website === true, web);
    const pay = await w.chat.say('press Pay now');
    check('a website press that pays asks first, as a card', pay.card?.kind === 'ask' && pay.website === true && pay.card.label === 'Pay now');
    const py = await w.chat.say('yeah');
    check('its yes presses that one thing', py.ok && w.shell.calls.some((c) => c.command === `runpod.${WEBSITE_VOICE_IDS.yes}` && c.args.words === 'yes press Pay now') && py.website === true);
    w.shell.answers[`runpod.${POD_COMMAND_IDS.running}`] = () => ({ ok: false, code: 'not_answering', message: 'RunPod is not answering right now.' });
    const down = await w.chat.say('what is running');
    check('a command that fails is said plainly', !down.ok && down.code === 'not_answering' && /RunPod is not answering/.test(down.said));
    delete w.shell.answers[`runpod.${LESSON_COMMAND_IDS.next}`];
    const na = await w.chat.say('next lesson');
    check('a part that is not there answers "not on"', !na.ok && /not on right now/.test(na.said));
  }

  /* ---------------------------------------------------------------- one short question, and plain questions */
  {
    const w = chatWorld();
    const q = await w.chat.say('yo, set me up a pod');
    check('with nothing to go on it asks one short question', q.ok && q.code === 'question' && !q.card && w.claude.asked.length === 0, q);
    const a = await w.chat.say('making videos');
    check('the answer to it makes the card', (a.card as PodCard)?.kind === 'pod' && /making videos/.test((a.card as PodCard).words), a);
    const p = await w.chat.say('what is a pod, anyway');
    check('a plain question goes to Claude with the chat so far', p.ok && /computer you rent/.test(p.said) && /making videos/.test(w.chatAsked[0] ?? ''), p.said);
    const nothing = await w.chat.say('yeah');
    check('a yes still only counts for the newest card', nothing.ok && created(w) === 1);
    const nw = chatWorld();
    const noc = await nw.chat.say('more disk');
    check('a change with no card open says so', !noc.ok && /no pod card open/.test(noc.said));
    const empty = await nw.chat.say('   ');
    check('nothing said is a plain no', !empty.ok && /Say what you want/.test(empty.said));
  }

  console.log(`chat engine: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exitCode = 1;
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
