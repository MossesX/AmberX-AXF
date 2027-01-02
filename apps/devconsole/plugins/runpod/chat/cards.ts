/**
 * The cards Claude answers with in the RunPod app's chat (runpod-chat-card@1), and the words that answer them.
 *
 *   const card = podCard(pickAnswer, { id: cardId(now) });     // a pod card from the picker's pick (newpod/picker.ts)
 *   cardView(card)      // what it shows: the GPU or CPU, cores, memory, disk, the reason, the price an hour, the cheaper one
 *   cardButtons(card)   // Yes / The cheaper one / Save for later / No (the screen step draws them; they call the
 *                       // same engine functions the words do)
 *   replyOf('yeah')     // 'yes'   ("do it", "the cheaper one", "save it for later", "nah" work the same as the buttons)
 *   tweakOf('more disk') // { kind: 'disk' }   (a change by talking: each makes a new card)
 *   yesCheck(cards, id) // a yes counts only for the newest card, while it is still open, and only once
 *
 * Two kinds of card:
 *   - pod: a new pod picked from plain words. Its price is the picker's, worked out from RunPod's catalog.
 *   - ask: a question one of the app's commands asked before it costs money or deletes something (start, restart,
 *     a bigger disk, delete, stop all, a press on the website that pays). Its yes runs the command's own yes for that
 *     exact question.
 *
 * Every card has its own id. A yes is tied to one id and used once: an old card's yes never counts for a new one.
 * A card never holds a key, a password or a card number.
 *
 * Pure: no DOM, nothing stored, nothing asked.
 */
import { money, type PickYes, type PodChoice, type PodPlan } from '../newpod/picker';

export const CARD_SCHEMA = 'runpod-chat-card@1';

/** What a card is at: open waits for an answer; the rest are answered and never count again. */
export type CardState = 'open' | 'starting' | 'made' | 'made-cheaper' | 'saved' | 'declined' | 'replaced' | 'refused' | 'failed' | 'done';
export const CARD_STATES: readonly CardState[] = Object.freeze(['open', 'starting', 'made', 'made-cheaper', 'saved', 'declined', 'replaced', 'refused', 'failed', 'done']);

/** The answers a card takes, by button or by words. */
export type CardReply = 'yes' | 'cheaper' | 'save' | 'no';
export const CARD_REPLIES: readonly CardReply[] = Object.freeze(['yes', 'cheaper', 'save', 'no']);

/** How long a pod may sit idle before it stops itself, when he says "stop it when I'm done". */
export const DONE_IDLE_MINUTES = 15;

export interface PodCard {
  $axf: typeof CARD_SCHEMA;
  id: string;
  kind: 'pod';
  /** the words it was picked for */
  words: string;
  /** what the pod is called on RunPod */
  name: string;
  pick: PodChoice;
  cheaper: PodChoice | null;
  /** what he named, in plain words (what he gets, whatever Claude said) */
  named: string[];
  /** the most-per-hour limit it was checked against (0 = none set) */
  limit: number;
  /** "stop it when I'm done": the pod stops itself after this many idle minutes (0 = not asked) */
  stopWhenIdle: number;
  state: CardState;
  /** the card this one was made from ("more disk", "make it cheaper") */
  madeFrom?: string;
  /** what the answer did, in plain words */
  result?: string;
  /** the RunPod pod it made */
  podId?: string;
  createdAt: string;
  answeredAt?: string;
}

/** A command the chat runs for a card's answer: the app's own command, by its full id. */
export interface CardRun { command: string; args: Record<string, unknown> }

export interface AskCard {
  $axf: typeof CARD_SCHEMA;
  id: string;
  kind: 'ask';
  /** what the question is, in plain words (the command's own line) */
  what: string;
  /** the thing it is for ("GPU box", "Pay now") */
  label: string;
  /** what happens on a yes: "start", "delete", "press" */
  verb: string;
  perHour?: number;
  /** on the website: the chat says Claude is using it */
  website?: boolean;
  yes: CardRun;
  no?: CardRun;
  state: CardState;
  result?: string;
  createdAt: string;
  answeredAt?: string;
}

export type ChatCard = PodCard | AskCard;

const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const norm = (s: string) => ` ${String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A new card id: time first (so ids sort by age), then a random part (so two devices never make the same one). */
export function cardId(now: number, rand: () => number = Math.random): string {
  return `card-${Math.max(0, Math.floor(now)).toString(36).padStart(9, '0')}-${Math.floor(rand() * 36 ** 6).toString(36).padStart(6, '0')}`;
}

/** The name a pod gets on RunPod, from what it is for. */
export function podNameOf(words: string, pick: PodChoice): string {
  const w = str(words, 200).replace(/^(?:yo|hey|ok|okay|so)\b[ ,]*/i, '').replace(/^(?:can you |could you |please |i want |i need |get me |set me up |set up |make me |make |spin up )+/i, '')
    .replace(/^(?:a |an |the )?(?:new )?pod (?:for |to )?/i, '').replace(/[^\w ,.-]+/g, '').trim();
  const base = /\d{3,4}|gpu|cpu|gig|disk|core/i.test(w) || w.length < 3 ? `${pick.count > 1 && pick.compute === 'gpu' ? `${pick.count}x ` : ''}${pick.typeName}` : w;
  return str(base.charAt(0).toUpperCase() + base.slice(1), 40);
}

/** A pod card from the picker's pick. Pure. */
export function podCard(p: Pick<PickYes, 'words' | 'pick' | 'cheaper' | 'named' | 'limit'>, o: { id: string; now: number; stopWhenIdle?: number; madeFrom?: string; name?: string }): PodCard {
  return {
    $axf: CARD_SCHEMA, id: o.id, kind: 'pod', words: str(p.words, 1000), name: str(o.name, 40) || podNameOf(p.words, p.pick),
    pick: p.pick, cheaper: p.cheaper, named: [...p.named], limit: p.limit, stopWhenIdle: Math.max(0, Math.round(o.stopWhenIdle ?? 0)),
    state: 'open', ...(o.madeFrom ? { madeFrom: o.madeFrom } : {}), createdAt: new Date(o.now).toISOString(),
  };
}

/** A question card from a command that waits for a yes. Pure. */
export function askCard(a: { what: string; label: string; verb: string; perHour?: number; website?: boolean; yes: CardRun; no?: CardRun }, o: { id: string; now: number }): AskCard {
  return {
    $axf: CARD_SCHEMA, id: o.id, kind: 'ask', what: str(a.what, 600), label: str(a.label, 80) || 'it', verb: str(a.verb, 30) || 'do',
    ...(a.perHour && a.perHour > 0 ? { perHour: a.perHour } : {}), ...(a.website ? { website: true } : {}),
    yes: a.yes, ...(a.no ? { no: a.no } : {}), state: 'open', createdAt: new Date(o.now).toISOString(),
  };
}

/** The plan of a choice (what the picker checks again). Pure. */
export const planOf = (c: PodChoice): PodPlan => ({ compute: c.compute, typeId: c.typeId, count: c.count, memoryGb: c.memoryGb, diskGb: c.diskGb, templateId: c.templateId });

/* ---------------------------------------------------------------- what a card shows */

export interface CardLine { label: string; value: string }
export interface CardView {
  title: string;
  /** the GPU or CPU, cores, memory, disk, template (pod cards) */
  lines: CardLine[];
  reason: string;
  /** the real price an hour from RunPod, in words */
  price: string;
  /** the cheaper choice with what it gives up (none = this is the cheapest that fits) */
  cheaper: string | null;
  /** why it may not start (over the limit, or no limit set) */
  refused: string | null;
  /** what the card is at, as a word (never only a colour) */
  status: string;
  /** what to say next, in plain words */
  next: string;
}

const STATUS_WORDS: Record<CardState, string> = {
  open: 'Waiting for your yes', starting: 'Starting', made: 'Made', 'made-cheaper': 'Made the cheaper one', saved: 'Saved for later',
  declined: 'Not made', replaced: 'Replaced by a newer card', refused: 'Refused', failed: 'Not made', done: 'Done',
};
export const statusWord = (s: CardState): string => STATUS_WORDS[s] ?? s;

const choiceLines = (c: PodChoice): CardLine[] => {
  const out: CardLine[] = [];
  if (c.compute === 'gpu') {
    out.push({ label: 'Graphics card', value: `${c.count > 1 ? `${c.count} × ` : ''}${c.typeName}${c.gpuMemoryGb ? ` (${c.gpuMemoryGb} GB each)` : ''}` });
  } else {
    out.push({ label: 'CPU', value: `${c.typeName}, no graphics card` });
    out.push({ label: 'Cores', value: `${c.count} vCPUs` });
  }
  out.push({ label: 'Memory', value: c.memoryGb > 0 ? `${c.memoryGb} GB` : 'What RunPod gives it' });
  out.push({ label: 'Disk', value: `${c.diskGb} GB` });
  out.push({ label: 'Template', value: c.templateName });
  if (c.stock === 'LOW') out.push({ label: 'Stock', value: 'RunPod has few free; it may not start' });
  return out;
};

const shortOf = (c: PodChoice) => `${c.compute === 'gpu' ? `${c.count > 1 ? `${c.count} × ` : ''}${c.typeName}` : `${c.count} vCPUs (${c.typeName})`}`;

/** What a card shows, in plain words. Pure. */
export function cardView(c: ChatCard): CardView {
  if (c.kind === 'ask') {
    return {
      title: `${c.verb.charAt(0).toUpperCase() + c.verb.slice(1)} ${c.label}?`, lines: [], reason: c.what,
      price: c.perHour ? `${money(c.perHour)} an hour while it runs` : '', cheaper: null, refused: null, status: statusWord(c.state),
      next: c.state === 'open' ? `Say "yes" or "no", or tap Yes or No.${c.website ? ' Claude is using the RunPod website for this.' : ''}` : (c.result ?? ''),
    };
  }
  const lines = choiceLines(c.pick);
  if (c.stopWhenIdle > 0) lines.push({ label: 'Stops itself', value: `After ${c.stopWhenIdle} minutes with nothing running` });
  const cheaper = c.cheaper ? `${shortOf(c.cheaper)} at ${money(c.cheaper.perHour)} an hour. ${c.cheaper.givesUp ?? ''}`.trim() : null;
  const refused = c.pick.refused ?? null;
  const next = c.state !== 'open' ? (c.result ?? statusWord(c.state))
    : refused ? (c.cheaper && !c.cheaper.refused ? 'Say "the cheaper one", "make it cheaper" or "nah".' : 'Say "make it cheaper" or "nah", or raise the limit in RunPod\'s settings.')
      : `Say "yeah" to make it, ${c.cheaper ? '"the cheaper one", ' : ''}"save it for later" or "nah". "More disk", "make it cheaper" and "stop it when I'm done" change it.`;
  return {
    title: c.name, lines, reason: c.pick.reason || 'Claude gave no reason.', price: `${money(c.pick.perHour)} an hour, RunPod's price now`,
    cheaper, refused, status: statusWord(c.state), next,
  };
}

/** A card as one or two plain sentences (for voice, and for the chat's text). Pure. */
export function cardSaid(c: ChatCard): string {
  const v = cardView(c);
  if (c.kind === 'ask') return `${v.reason}${v.price && !/\$\d/.test(v.reason) ? ` It costs ${v.price}.` : ''} ${v.next}`.trim();
  const what = v.lines.filter((l) => l.label !== 'Template').map((l) => `${l.label.toLowerCase()} ${l.value}`).join(', ');
  return [`${c.name}: ${what}. ${v.reason}`, `It costs ${money(c.pick.perHour)} an hour.`, v.refused ?? '', v.cheaper ? `Cheaper: ${v.cheaper}` : '', v.next].filter(Boolean).join(' ');
}

/** A button on a card. The screen step draws them; each calls the same engine function its words do. */
export interface CardButton { id: CardReply; label: string; spoken: string }

/** The buttons a card shows now (none once it is answered). Pure. */
export function cardButtons(c: ChatCard): CardButton[] {
  if (c.state !== 'open') return [];
  if (c.kind === 'ask') return [{ id: 'yes', label: `Yes, ${c.verb}`, spoken: 'yes' }, { id: 'no', label: 'No', spoken: 'no' }];
  const out: CardButton[] = [];
  if (!c.pick.refused) out.push({ id: 'yes', label: 'Yes, make it', spoken: 'yeah' });
  if (c.cheaper && !c.cheaper.refused) out.push({ id: 'cheaper', label: 'The cheaper one', spoken: 'the cheaper one' });
  out.push({ id: 'save', label: 'Save for later', spoken: 'save it for later' });
  out.push({ id: 'no', label: 'No', spoken: 'nah' });
  return out;
}

/* ---------------------------------------------------------------- words that answer a card */

/** The answer in his words, or null when the words are not an answer to a card. Pure. */
export function replyOf(text: string): CardReply | null {
  const w = norm(text);
  if (/^ (?:yes |yeah |yep |ok |okay |sure |do )?(?:(?:go with |make |start |use |get |take )(?:me )?)?the cheaper (?:one|pod|choice)(?: (?:please|then|instead))? $/.test(w)
    || /^ (?:cheaper one|the cheap one|go cheaper one) $/.test(w)) return 'cheaper';
  if (/^ (?:(?:ok |okay )?save (?:it|this|that|the pod|this pod|this setup)?\s*(?:for later|as [a-z0-9 ]+)?|keep it for later|later|not now save it) $/.test(w) && /save|later/.test(w)) return 'save';
  if (/^ (?:no|nah|nope|no thanks|no thank you|nah thanks|nevermind|never mind|cancel|cancel it|forget it|skip it|dont|do not|not that one|no way|hell no) $/.test(w)) return 'no';
  if (/^ (?:yes|yeah|yea|yep|yup|ya|sure|ok|okay|do it|go|go ahead|send it|lets go|lets do it|make it|start it|yes make it|yes do it|yeah do it|yes please|yeah go|hell yeah|bet|say less|fire it up|spin it up|yes go ahead|yeah lets do it|sounds good|perfect|that works) $/.test(w)) return 'yes';
  return null;
}

/** The name in "save it as image box" (none = a name is made from the card). Pure. */
export function saveNameOf(text: string): string {
  const m = String(text ?? '').match(/\bsave\b.*?\bas\s+["“]?([^"”]+?)["”]?\s*[.!]?$/i);
  return str(m?.[1], 60);
}

/** A change by talking: each makes a new card. */
export type CardTweak = { kind: 'disk'; diskGb?: number } | { kind: 'cheaper' } | { kind: 'stop-when-done' };

/** The change in his words, or null. Pure. */
export function tweakOf(text: string): CardTweak | null {
  const w = norm(text);
  if (/ (?:stop it|stop the pod|turn it off|shut it off|shut it down|kill it) (?:when|once|after) (?:im|i am|i m|were|we are) (?:done|finished|through)| stop (?:by )?itself| auto ?stop| stops? when (?:im|i am) done /.test(w)) return { kind: 'stop-when-done' };
  const gb = w.match(/ (\d{2,5}) ?(?:gb|gig|gigs|g|gigabytes?)(?: of)?(?: disk| storage| space| drive)? /);
  const tb = w.match(/ (\d{1,2}) ?(?:tb|terabytes?)(?: of)?(?: disk| storage| space| drive)? /);
  if (/ (?:more|bigger|larger|extra) (?:disk|storage|space|drive)| (?:disk|storage) (?:bigger|larger)| (?:make|give) (?:it|the disk|me) (?:a )?(?:bigger|larger) (?:disk)?| double the disk /.test(w)) {
    return { kind: 'disk', ...(tb ? { diskGb: Number(tb[1]) * 1000 } : gb ? { diskGb: Number(gb[1]) } : {}) };
  }
  if (/^ (?:make it |make that |something |anything |go |can it be |can you make it )?(?:a bit |a little |way )?cheaper(?: please| one| pod)? $/.test(w) || / (?:too (?:expensive|much|pricey)|lower the price|cheaper option|save me money|something less) /.test(w)) return { kind: 'cheaper' };
  // just a size: "actually 500 gigs", "make the disk 200 gb"
  const only = w.match(/^ (?:actually |ok |okay |nah |no )?(?:give it |make it |make the disk |change the disk to |the disk to |use |with |and )?(\d{1,5}) ?(gb|gig|gigs|g|gigabytes|tb|terabytes?)(?: of)?(?: disk| storage| space| drive)?(?: please| instead)? $/);
  if (only) return { kind: 'disk', diskGb: /^t/.test(only[2]!) ? Number(only[1]) * 1000 : Number(only[1]) };
  return null;
}

/* ---------------------------------------------------------------- the yes rules */

export type YesCheck = { ok: true; card: ChatCard } | { ok: false; code: 'no_card' | 'old_card' | 'answered' | 'refused'; said: string };

/** The newest card in the chat (cards in the order they were made), or null. Pure. */
export const newestCard = (cards: readonly ChatCard[]): ChatCard | null => (cards.length ? cards[cards.length - 1]! : null);

/**
 * Whether an answer counts for a card: it must be the newest card, still open, and (for a yes) not refused. A card
 * answered once never takes a second answer; an older card never takes one at all. Pure.
 */
export function yesCheck(cards: readonly ChatCard[], id: string | undefined, reply: CardReply = 'yes'): YesCheck {
  const newest = newestCard(cards);
  if (!newest) return { ok: false, code: 'no_card', said: 'Nothing waits for your yes.' };
  const card = id ? cards.find((c) => c.id === id) : newest;
  if (!card) return { ok: false, code: 'old_card', said: 'That card is not in this chat any more. Nothing was done.' };
  if (card.id !== newest.id) return { ok: false, code: 'old_card', said: `That is an old card, so it does not count. Nothing was done. Answer the newest card${newest.kind === 'pod' ? ` (${newest.name})` : ''} instead.` };
  if (card.state !== 'open') return { ok: false, code: 'answered', said: card.state === 'starting' ? 'That card is being answered already.' : 'That card was answered already, so it does not count again. Nothing was done.' };
  if (card.kind === 'pod' && reply === 'yes' && card.pick.refused) return { ok: false, code: 'refused', said: `${card.pick.refused} Nothing was started.` };
  if (card.kind === 'pod' && reply === 'cheaper') {
    if (!card.cheaper) return { ok: false, code: 'refused', said: 'There is no cheaper choice that fits. Nothing was started.' };
    if (card.cheaper.refused) return { ok: false, code: 'refused', said: `${card.cheaper.refused} Nothing was started.` };
  }
  if (card.kind === 'ask' && (reply === 'cheaper' || reply === 'save')) return { ok: false, code: 'refused', said: 'This card only takes a yes or a no.' };
  return { ok: true, card };
}

/* ---------------------------------------------------------------- a stored card, checked */

/** What is wrong with a stored card, in plain words (empty = nothing). Pure. */
export function cardProblems(v: unknown): string[] {
  if (!isObj(v)) return ['it is not a card'];
  const out: string[] = [];
  if (v.$axf !== CARD_SCHEMA) out.push(`it does not say it is ${CARD_SCHEMA}`);
  if (!str(v.id, 80)) out.push('it has no id');
  if (!(CARD_STATES as readonly unknown[]).includes(v.state)) out.push('its state is not one a card has');
  if (v.kind === 'pod') {
    const p = v.pick as Record<string, unknown> | undefined;
    if (!isObj(p) || !str(p.typeId, 120) || !(Number(p.perHour) >= 0) || !(Number(p.diskGb) > 0)) out.push('its pick is not a pod');
  } else if (v.kind === 'ask') {
    if (!isObj(v.yes) || !str((v.yes as Record<string, unknown>).command, 120)) out.push('its yes runs nothing');
  } else out.push('it is neither a pod card nor a question');
  return out;
}
