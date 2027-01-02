/**
 * The built-in Claude tab of the RunPod app: the first tab, and the one the app opens on. Brett types or talks to
 * Claude in plain English ("yo, set up 5090") and Claude answers in the chat, with a card when it is a pod.
 *
 *   const tab = createClaudeTab({ engine: createChatEngine({ … }), readAloud: () => settings.get('chatReadAloud') });
 *   useClaudeTab(tab);                          // the app's one Claude tab (set by the plugin); screen() draws it
 *   await tab.blocks({ narrow })                // page@1 blocks: the chat, its cards with their buttons, the box
 *   await tab.run('chat.say', { words })        // what every press and phrase of the tab runs (CLAUDE_TAB_MANIFEST)
 *
 * What is on it:
 *   - the chat, the same on every device: it is read from the chat's table on axHub each time it is drawn
 *     (chat/store.ts); nothing of it is kept here. Clear asks first.
 *   - a pod card: the graphics card or CPU, cores, memory, disk, the reason in one line, RunPod's real price an hour,
 *     and a cheaper choice with what it gives up, each technical word with a plain line under it. Its buttons (Yes,
 *     The cheaper one, Save for later, No) run the same engine function as "yeah", "the cheaper one",
 *     "save it for later" and "nah". An answered or old card keeps its buttons, shown as used: they are disabled and
 *     do nothing (and the engine refuses an old card's yes anyway, chat/cards.ts `yesCheck`).
 *   - the box at the bottom: type, or the microphone (Talk) to say it. Answers come as text, and are read aloud
 *     when he turned that on (the setting `chatReadAloud`, off to begin with): the answer carries `speak`.
 *   - when Claude uses the RunPod website, the chat says so and the website is shown beside it (website/panel.ts
 *     `showWebsiteBeside`: a side panel when wide, a drawer from the bottom on a phone), with the highlight and
 *     Take over as on the Website tab.
 *   - a usage limit on his Claude subscription is said plainly, in the chat and in a note above the box.
 *
 * The yes rules stay the engine's: nothing that costs money or deletes something happens without his yes in this
 * chat, and an old card's yes never counts for a new one. A password, a card number or a key is never asked for or
 * shown: the engine refuses one typed in and keeps only a line saying so.
 *
 * Pure but for the engine and the panel it is handed: no DOM, nothing stored here.
 */
import type { BuiltinPage, BuiltinScreen, Block } from './builtin';
import { cardButtons, cardView, newestCard, type CardReply, type ChatCard } from '../chat/cards';
import type { ChatEngine, ChatTurn } from '../chat/engine';
import type { ChatMessage } from '../chat/store';
import { showWebsiteBeside } from '../website/panel';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export const title = 'Claude';
export const ready = true;

export const CLAUDE_TAB = 'claude';
const APP = 'runpod';

/** The tab's commands, by their local id (`runpod.<id>`). */
export const CLAUDE_COMMAND_IDS = Object.freeze({
  say: 'chat.say', answer: 'chat.answer', talk: 'chat.talk', open: 'chat.open',
  clear: 'chat.clear', readAloud: 'chat.read-aloud', older: 'chat.older',
});
/** The setting that reads answers aloud (off to begin with). */
export const READ_ALOUD_SETTING = 'chatReadAloud';
/** How many messages are drawn at first; Show older adds as many again. */
export const CHAT_SHOWN = 40;

/** How the tab's commands are declared in plugin.json. */
export const CLAUDE_TAB_MANIFEST = Object.freeze([
  { id: CLAUDE_COMMAND_IDS.say, label: 'Say something to Claude', effect: 'host', takes: '{ words } (plain English; a card\'s answer like "yeah" or "nah" works too)', phrases: ['claude *', 'tell claude *', 'ask claude *', 'hey claude *'], group: 'Claude' },
  { id: CLAUDE_COMMAND_IDS.answer, label: 'Answer a card', effect: 'host', takes: '{ card, reply: yes | cheaper | save | no, name? } (only the newest card, once)', phrases: ['answer the card *'], group: 'Claude' },
  { id: CLAUDE_COMMAND_IDS.talk, label: 'Talk to Claude', effect: 'read', takes: '{ words? } (what was said; none = listen once)', phrases: ['talk to claude', 'claude listen'], group: 'Claude' },
  { id: CLAUDE_COMMAND_IDS.open, label: 'Open the Claude tab', effect: 'host', takes: '{ words?, from? } (with words, they are said to Claude)', phrases: ['open the claude tab', 'go to claude', 'show the claude chat'], group: 'Claude' },
  { id: CLAUDE_COMMAND_IDS.clear, label: 'Clear the chat', effect: 'remove', takes: '{ confirm?: true } (without it, asks first)', phrases: ['clear the chat', 'clear the claude chat', 'yes clear the chat'], group: 'Claude' },
  { id: CLAUDE_COMMAND_IDS.readAloud, label: 'Read answers aloud', effect: 'change', takes: '{ on?: boolean } (none = the other way)', phrases: ['read the answers aloud', 'stop reading the answers aloud', 'read claude out loud'], group: 'Claude' },
  { id: CLAUDE_COMMAND_IDS.older, label: 'Show older messages', effect: 'read', phrases: ['show older messages', 'show the older chat'], group: 'Claude' },
].map((c) => Object.freeze(c)));

/** The setting declared in plugin.json. */
export const CLAUDE_TAB_SETTINGS = Object.freeze([
  Object.freeze({ key: READ_ALOUD_SETTING, label: 'Read Claude\'s answers aloud', type: 'boolean', default: false, level: 'simple', section: 'Claude', hint: 'Off: answers are text only. On: each answer is also spoken.' }),
]);

/** A plain line under each technical word a card shows. */
export const PLAIN_WORDS: Readonly<Record<string, string>> = Object.freeze({
  'Graphics card': 'Graphics card (GPU): the chip that does the heavy work for AI, images and video.',
  CPU: 'CPU: the computer\'s main chip; a CPU-only pod has no graphics card and costs less.',
  Cores: 'Cores (vCPUs): shares of the main chip; more cores do more things at once.',
  Memory: 'Memory (RAM): what the pod holds while it works; it is emptied when the pod stops.',
  Disk: 'Disk: where the pod keeps its files; it stays when the pod is stopped.',
  Template: 'Template: the software the pod starts with.',
  Stock: 'Stock: how many of these RunPod has free right now.',
  'Stops itself': 'Stops itself: the pod turns off on its own, so it stops costing money.',
  Price: 'An hour: RunPod charges by the second while the pod runs; a stopped pod costs only its disk.',
});

export interface ClaudeAnswer { ok: boolean; said: string; code?: string; [k: string]: unknown }

export interface ClaudeTabOptions {
  engine: Pick<ChatEngine, 'say' | 'answer' | 'history' | 'clear'>;
  /** the app's id (commands are `<id>.chat.*`) */
  id?: string;
  /** whether answers are read aloud (the setting) */
  readAloud?: () => boolean | Promise<boolean>;
  setReadAloud?: (on: boolean) => Promise<unknown>;
  /** show the website beside this tab (website/panel.ts); none = the app's own panel */
  website?: (tab: string) => Promise<{ ok: boolean; said: string; code?: string }>;
  /** bring the Claude tab into view (the app's `tab.show`) */
  showTab?: () => Promise<unknown>;
}

export interface ClaudeTab {
  blocks(o: { narrow: boolean }): Promise<BuiltinPage>;
  run(name: string, args?: Rec): Promise<ClaudeAnswer>;
}

const str = (v: unknown, cap = 2000): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').trim().slice(0, cap);
const REPLIES: readonly CardReply[] = ['yes', 'cheaper', 'save', 'no'];
const EXAMPLES = ['Set up a 5090', 'A pod for making videos', 'What is running?', 'How much am I spending?'];

/** The labels of every button a card has, whatever its state (so a used card still shows them, disabled). */
function allButtons(c: ChatCard): Array<{ id: CardReply; label: string }> {
  const open = cardButtons({ ...c, state: 'open' } as ChatCard);
  return open.length ? open : c.kind === 'ask' ? [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] : [{ id: 'save', label: 'Save for later' }, { id: 'no', label: 'No' }];
}

export function createClaudeTab(o: ClaudeTabOptions): ClaudeTab {
  const app = o.id ?? APP;
  const cmd = (local: string) => `${app}.${local}`;
  const addr = (id: string) => `view:amberx-desktop/panel:${app}/tab:${CLAUDE_TAB}/button:${id}`;
  const a = (id: string, label: string, local: string, args: Rec = {}, more: Rec = {}): Rec =>
    ({ id, label, command: cmd(local), ...(Object.keys(args).length ? { args } : {}), address: addr(id), ...more });
  const I = CLAUDE_COMMAND_IDS;

  let draft = '';
  let shown = CHAT_SHOWN;
  let listening = false;
  /** the last turn that could not be kept (axHub away): still shown, said so */
  let unkept: ChatTurn | null = null;

  const readAloud = async () => { try { return (await o.readAloud?.()) === true; } catch { return false; } };

  /** A turn as the command's answer: the words, read aloud when he asked for that, the website beside when used. */
  const answerOf = async (t: ChatTurn): Promise<ClaudeAnswer> => {
    unkept = t.messages.some((m) => m.role === 'claude') ? null : t;
    let website: string | undefined;
    if (t.website) {
      const w = await (o.website ?? ((tab: string) => showWebsiteBeside(tab)))(CLAUDE_TAB).catch(() => ({ ok: false, said: 'The website could not be shown.' }));
      website = w.ok ? 'shown' : w.said;
    }
    const speak = (await readAloud()) ? t.said : undefined;
    return {
      ok: t.ok, said: t.said, screen: app, tab: CLAUDE_TAB, ...(t.code ? { code: t.code } : {}), ...(t.card ? { card: t.card.id } : {}),
      ...(t.website ? { website } : {}), ...(speak ? { speak } : {}),
    };
  };

  const say = async (words: string): Promise<ClaudeAnswer> => {
    listening = false;
    const w = str(words);
    if (!w) return { ok: false, code: 'invalid', said: 'Type or say what you want first, like "set up a 5090".' };
    draft = '';
    return answerOf(await o.engine.say(w));
  };

  /* ---------------------------------------------------------------- drawn */

  const messageBlocks = (m: ChatMessage, newest: ChatCard | null, lastWebsite: string | null): Block[] => {
    const out: Block[] = [];
    const at = m.at.slice(11, 16);
    if (m.role === 'me') {
      out.push({ kind: 'note', id: `msg-${m.id}`, tone: 'muted', title: `You, ${at}`, text: m.text || '(nothing)' });
      return out;
    }
    const tone = m.code === 'usage_limit' || m.code === 'not_answering' ? 'warning' : m.code === 'refused' || m.code === 'failed' || m.code === 'secret' ? 'danger' : '';
    const word = m.code === 'usage_limit' ? 'Usage limit' : m.code === 'not_answering' ? 'Not answering' : m.code === 'refused' ? 'Not done' : m.code === 'failed' ? 'Did not work' : m.code === 'secret' ? 'Not kept' : '';
    if (!m.card) out.push({ kind: 'note', id: `msg-${m.id}`, tone, title: `Claude, ${at}${word ? `: ${word}` : ''}`, text: m.text || '(no answer)' });
    if (m.card) out.push(cardBlock(m, m.card, newest));
    if (m.website && m.id === lastWebsite) {
      out.push({
        kind: 'note', id: `web-${m.id}`, tone: 'accent', title: 'Claude is using the RunPod website',
        text: 'It is beside the chat (a drawer from the bottom on a phone). A ring shows where Claude is about to press. Take over to do it yourself: Claude stops at once.',
        actions: [
          a(`web-show-${m.id}`, 'Show the website', 'website.beside', { tab: CLAUDE_TAB }, { icon: 'external', hint: 'RunPod\'s site beside this chat' }),
          a(`web-take-${m.id}`, 'Take over', 'website.takeover', {}, { icon: 'user', tone: 'primary', hint: 'The website is yours; Claude stops at once' }),
        ],
      });
    }
    return out;
  };

  const cardBlock = (m: ChatMessage, c: ChatCard, newest: ChatCard | null): Block => {
    const v = cardView(c);
    const live = c.state === 'open' && newest?.id === c.id;
    const used = c.state === 'open' && !live ? 'An older card: answer the newest one' : c.state === 'open' ? '' : `This card is answered: ${v.status}`;
    const blocks: Block[] = [];
    blocks.push({ kind: 'text', id: `card-said-${c.id}`, text: `Claude, ${m.at.slice(11, 16)}: ${v.reason}` });
    if (v.lines.length) blocks.push({ kind: 'facts', id: `card-facts-${c.id}`, items: v.lines.map((l) => ({ label: l.label, value: l.value })) });
    if (v.price) blocks.push({ kind: 'facts', id: `card-price-${c.id}`, items: [{ label: 'Price', value: v.price, chip: { label: v.status, tone: c.state === 'open' ? 'accent' : c.state === 'made' || c.state === 'made-cheaper' || c.state === 'done' ? 'success' : 'muted' } }] });
    const plain = [...v.lines.map((l) => PLAIN_WORDS[l.label]).filter(Boolean), ...(v.price ? [PLAIN_WORDS.Price] : [])];
    if (plain.length) blocks.push({ kind: 'text', id: `card-plain-${c.id}`, tone: 'muted', text: plain.join('\n') });
    if (v.refused) blocks.push({ kind: 'note', id: `card-refused-${c.id}`, tone: 'warning', title: 'It cannot start as it is', text: v.refused });
    if (v.cheaper) blocks.push({ kind: 'note', id: `card-cheaper-${c.id}`, tone: 'muted', title: 'Cheaper choice', text: v.cheaper });
    if (v.next) blocks.push({ kind: 'text', id: `card-next-${c.id}`, tone: 'muted', text: v.next });
    const open = live ? cardButtons(c) : [];
    const buttons = (open.length ? open : allButtons(c)).map((b) => a(`card-${b.id}-${c.id}`, b.label, I.answer, { card: c.id, reply: b.id }, {
      tone: b.id === 'yes' ? 'primary' : b.id === 'no' ? 'quiet' : undefined,
      hint: b.id === 'yes' ? 'Makes it now; only this card, only once' : b.id === 'cheaper' ? 'Makes the cheaper choice instead' : b.id === 'save' ? 'Keeps it as a setup; nothing starts' : 'Nothing is made',
      ...(live ? {} : { disabled: used || 'This card is answered' }),
    }));
    for (const b of buttons) if (b.tone === undefined) delete b.tone;
    blocks.push({ kind: 'actions', id: `card-buttons-${c.id}`, items: buttons });
    return { kind: 'section', id: `card-${c.id}`, title: v.title, text: v.status, blocks };
  };

  const composer = (narrow: boolean): Block => ({
    kind: 'form', id: 'claude-box', label: 'Talk to Claude', fields: [{
      id: 'words', kind: 'area', label: 'Message to Claude', value: draft, rows: narrow ? 2 : 3, wide: true, max: 2000,
      placeholder: listening ? 'Listening… say what you want' : 'Say what you want, like "set up a 5090 with 200 gigs"',
      hint: 'Never type a password, a card number or a key here. Keys go in Connect.',
    }],
    actions: [
      a('send', 'Send', I.say, {}, { tone: 'primary', icon: 'send', fields: ['words'], hint: 'Send it to Claude' }),
      a('talk', listening ? 'Listening…' : 'Talk', I.talk, {}, { icon: 'mic', hint: 'Say it instead of typing: the microphone puts what you say in the chat', ...(listening ? { on: true } : {}) }),
    ],
  });

  return {
    async blocks({ narrow }) {
      const on = await readAloud();
      const head: Block = {
        kind: 'head', id: 'claude-head', title: 'Claude',
        text: 'Say what you want in plain English. Nothing that costs money or deletes something happens until you say yes here.',
      };
      const tools: Block = {
        kind: 'toolbar', id: 'claude-tools', label: 'Claude chat',
        groups: [
          { label: 'Voice', items: [a('read-aloud', 'Read answers aloud', I.readAloud, { on: !on }, { icon: 'play', on, hint: on ? 'Answers are spoken. Press to stop.' : 'Answers are text only. Press to have them spoken too.' })] },
          { label: 'Chat', items: [a('clear', 'Clear', I.clear, {}, { icon: 'trash', tone: 'danger', confirm: 'Clear the whole chat on every device? Your pods and saved setups are kept.', hint: 'Removes every message of this chat' })] },
        ],
      };
      const h = await o.engine.history();
      if (!h.ok) {
        return [head, { kind: 'state', id: 'claude-away', state: 'away', title: 'The chat could not be read', text: `${h.said} Nothing was lost; the rest of the RunPod app keeps working. Try again in a minute.`, actions: [a('claude-again', 'Try again', I.open, {}, { tone: 'primary', icon: 'refresh' })] }, composer(narrow)];
      }
      const ms = h.messages;
      const blocks: Block[] = [head, tools];
      if (!ms.length && !unkept) {
        blocks.push({
          kind: 'state', id: 'claude-empty', state: 'empty', title: 'No messages yet',
          text: 'Tell Claude what pod you want, or ask about RunPod. Claude answers with a card: the parts, the price an hour and a cheaper choice. Tap one to try it.',
          actions: EXAMPLES.map((e, i) => a(`example-${i + 1}`, e, I.say, { words: e }, i === 0 ? { tone: 'primary' } : {})),
        });
      } else {
        const newest = newestCard(ms.filter((m) => m.card).map((m) => m.card!));
        const lastWebsite = [...ms].reverse().find((m) => m.website)?.id ?? null;
        const from = Math.max(0, ms.length - shown);
        if (from > 0) blocks.push({ kind: 'actions', id: 'claude-older', items: [a('older', `Show older messages (${from} more)`, I.older, {}, { tone: 'quiet', hint: 'Every message is kept on axHub' })] });
        for (const m of ms.slice(from)) blocks.push(...messageBlocks(m, newest, lastWebsite));
        if (unkept) blocks.push({ kind: 'note', id: 'claude-unkept', tone: 'warning', title: 'Claude, not kept', text: unkept.said });
        const last = ms[ms.length - 1];
        if (last?.role === 'claude' && last.code === 'usage_limit') {
          blocks.push({ kind: 'note', id: 'claude-limit', tone: 'warning', title: 'Usage limit reached', text: 'Claude cannot answer until your Claude subscription\'s limit resets. The buttons on the cards and the Pods tab still work.' });
        }
      }
      blocks.push(composer(narrow));
      return blocks;
    },

    async run(name, args = {}) {
      switch (name) {
        case I.say: return say(str(args.words ?? args.text));
        case I.talk: {
          const w = str(args.words);
          if (w) { await o.showTab?.().catch(() => undefined); return say(w); }
          listening = true;
          await o.showTab?.().catch(() => undefined);
          // the desk (or Phone Connect) listens once and sends what was said to `chat.say`
          return { ok: true, screen: app, tab: CLAUDE_TAB, listen: { command: cmd(I.say), arg: 'words' }, said: 'Listening. Say what you want.' };
        }
        case I.open: {
          await o.showTab?.().catch(() => undefined);
          const w = str(args.words);
          if (w) return say(w);
          return { ok: true, screen: app, tab: CLAUDE_TAB, said: 'The Claude tab is open.' };
        }
        case I.answer: {
          const reply = str(args.reply, 20) as CardReply;
          if (!REPLIES.includes(reply)) return { ok: false, code: 'invalid', said: 'A card takes yes, the cheaper one, save for later or no.' };
          return answerOf(await o.engine.answer(str(args.card, 80), reply, { name: str(args.name, 60) || undefined }));
        }
        case I.clear: {
          if (args.confirm !== true && args.yes !== true) return { ok: true, waiting: true, screen: app, said: 'Clear the whole chat on every device? Your pods and saved setups are kept. Say "yes clear the chat" to clear it.' };
          const r = await o.engine.clear();
          if (!r.ok) return { ok: false, code: r.code, said: `${r.said} The chat was not cleared.` };
          unkept = null; shown = CHAT_SHOWN; draft = '';
          return { ok: true, screen: app, removed: r.removed, said: r.said };
        }
        case I.readAloud: {
          const on = typeof args.on === 'boolean' ? args.on : !(await readAloud());
          if (!o.setReadAloud) return { ok: false, code: 'not_available', said: 'The read-aloud setting cannot be changed here. It is on the RunPod settings page.' };
          await o.setReadAloud(on);
          return { ok: true, screen: app, on, said: on ? 'Claude\'s answers are read aloud now.' : 'Claude\'s answers are text only now.' };
        }
        case I.older: shown += CHAT_SHOWN; return { ok: true, screen: app, said: 'Older messages are shown.' };
        default: return { ok: false, code: 'not_available', said: `The Claude tab has no "${str(name, 60)}".` };
      }
    },
  };
}

let shared: ClaudeTab | null = null;
/** The app's one Claude tab (set by the plugin); none = the chat is not connected here. */
export const useClaudeTab = (t: ClaudeTab | null): void => { shared = t; };
export const currentClaudeTab = (): ClaudeTab | null => shared;

export const screen: BuiltinScreen = async ({ narrow }) => {
  const t = currentClaudeTab();
  if (t) return t.blocks({ narrow });
  return [
    { kind: 'head', id: 'claude-head', title: 'Claude', text: 'Say what you want in plain English. Nothing that costs money happens until you say yes here.' },
    { kind: 'state', id: 'claude-off', state: 'away', title: 'The chat is not connected here', text: 'Claude\'s chat needs axHub to keep it. The Pods tab still makes pods from plain words meanwhile.', actions: [{ id: 'claude-pods', label: 'Open the Pods tab', command: `${APP}.tab.show`, args: { tab: 'pods' }, address: `view:amberx-desktop/panel:${APP}/tab:${CLAUDE_TAB}/button:claude-pods`, tone: 'primary' }] },
  ];
};
