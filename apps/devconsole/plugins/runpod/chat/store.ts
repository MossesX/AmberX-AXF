/**
 * The RunPod app's chat, kept per person (runpod-chat-message@1): one row per message in the plugin's own `chat`
 * table, in Postgres on axHub, so the chat is the same on his phone and his computer. Nothing anywhere else: no
 * file, no browser storage.
 *
 *   const chat = createChatStore({ table: () => ctx.table('chat') });
 *   await chat.add('owner', { role: 'me', text: 'yo, set up 5090' });
 *   await chat.add('owner', { role: 'claude', text: '…', card });
 *   await chat.list('owner')          // every message, oldest first
 *   await chat.update('owner', id, { card })   // a card's answer (made, saved, no, replaced)
 *   await chat.clear('owner')         // Clear: every message of that person goes
 *
 * Rows are named `chat-<person>-<time>-<random>`, so one person's rows never mix with another's and sort by age.
 * At most CHAT_MAX messages are kept per person; the oldest go first.
 *
 * Nothing secret is ever kept: every text and card is scrubbed (a key, a card number or a Bearer token becomes
 * [key] / [card]), and fields named like a secret are left out. A row that is not a message is left out of the
 * list and named in `problems`, never thrown. axHub not answering is a plain no.
 */
import type { PluginTable } from '../../../../../framework/core/amberx-plugin-contract';
import { cleanAnswer, hideSecrets } from '../commands/pods';
import { cardProblems, type ChatCard } from './cards';

export const CHAT_SCHEMA = 'runpod-chat-message@1';
export const T_CHAT = 'chat';
/** What the plugin's plugin.json names for the store (the screen step adds it there). */
export const CHAT_TABLES = Object.freeze([
  Object.freeze({ id: T_CHAT, label: 'RunPod chat: what each person said to Claude and its answers and cards, one row per message' }),
]);
/** The most messages kept per person, and the longest text. */
export const CHAT_MAX = 400;
export const CHAT_TEXT_MAX = 4000;

export type ChatRole = 'me' | 'claude';
/** Why an answer is not a normal one, for the screen to show it as such. */
export type ChatCode = 'usage_limit' | 'not_answering' | 'refused' | 'secret' | 'failed' | 'question';

export interface ChatMessage {
  $axf: typeof CHAT_SCHEMA;
  id: string;
  role: ChatRole;
  text: string;
  at: string;
  card?: ChatCard;
  /** Claude used (or is asking to use) the RunPod website for this: the screen shows it beside the chat */
  website?: boolean;
  code?: ChatCode;
  /** the command the answer came from, by its full id */
  command?: string;
}

export type NewMessage = Pick<ChatMessage, 'role' | 'text'> & Partial<Pick<ChatMessage, 'card' | 'website' | 'code' | 'command'>>;
export type StoreNo = { ok: false; code: 'invalid' | 'failed' | 'not_found'; said: string };

export interface ChatStore {
  list(person: string): Promise<{ ok: true; messages: ChatMessage[] } | StoreNo>;
  add(person: string, m: NewMessage): Promise<{ ok: true; message: ChatMessage } | StoreNo>;
  update(person: string, id: string, patch: Partial<Pick<ChatMessage, 'text' | 'card' | 'code' | 'website'>>): Promise<{ ok: true; message: ChatMessage } | StoreNo>;
  clear(person: string): Promise<{ ok: true; removed: number } | StoreNo>;
  /** rows read last that were not messages, in plain words */
  problems(): string[];
}

const str = (v: unknown, cap: number): string => (typeof v === 'string' ? v : '').trim().slice(0, cap);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Who the chat belongs to, as it is in a row name: letters and digits only, so "a" never reads "a-b"'s rows. */
export const personKey = (person: string): string => (str(person, 120).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'owner');
export const rowPrefix = (person: string): string => `chat-${personKey(person)}-`;

/** What is wrong with a stored message, in plain words (empty = nothing). Pure. */
export function messageProblems(v: unknown): string[] {
  if (!isObj(v)) return ['it is not a message'];
  const out: string[] = [];
  if (v.$axf !== CHAT_SCHEMA) out.push(`it does not say it is ${CHAT_SCHEMA}`);
  if (!str(v.id, 120)) out.push('it has no id');
  if (v.role !== 'me' && v.role !== 'claude') out.push('it says neither who said it');
  if (typeof v.text !== 'string') out.push('it has no text');
  if (typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at))) out.push('it has no time');
  if (v.card !== undefined) { const p = cardProblems(v.card); if (p.length) out.push(`its card: ${p.join('; ')}`); }
  return out;
}

/** A message as it may be kept: scrubbed, cut to size, secret-named fields left out. Pure. */
export function keepable(m: ChatMessage): ChatMessage {
  // the card is cleaned inside (its own field is named "card", which cleanAnswer would drop as a card number)
  const c = JSON.parse(JSON.stringify(m)) as ChatMessage;
  return { ...c, text: hideSecrets(String(c.text ?? '')).slice(0, CHAT_TEXT_MAX), ...(c.card ? { card: cleanAnswer(c.card) } : {}) };
}

export function createChatStore(o: { table: () => PluginTable; now?: () => number; rand?: () => number }): ChatStore {
  const now = o.now ?? (() => Date.now());
  const rand = o.rand ?? Math.random;
  let t: PluginTable | null = null;
  const table = () => (t ??= o.table());
  let problems: string[] = [];
  let last = 0;
  const failed = (what: string, e: unknown): StoreNo => ({ ok: false, code: 'failed', said: `axHub did not ${what}: ${hideSecrets(String((e as Error)?.message ?? e)).slice(0, 200)}` });
  const rowsOf = async (person: string) => (await table().rows()).filter((r) => r.startsWith(rowPrefix(person))).sort();

  return {
    async list(person) {
      try {
        const found: string[] = [];
        const out: ChatMessage[] = [];
        for (const row of await rowsOf(person)) {
          const d = await table().get(row);
          const p = messageProblems(d);
          if (p.length) { found.push(`row ${row}: ${p.join('; ')}`); continue; }
          out.push(d as ChatMessage);
        }
        problems = found;
        return { ok: true, messages: out };
      } catch (e) { return failed('answer with the chat', e); }
    },

    async add(person, m) {
      const text = typeof m.text === 'string' ? m.text : '';
      if (m.role !== 'me' && m.role !== 'claude') return { ok: false, code: 'invalid', said: 'A message is said by me or by Claude.' };
      // the time part only goes up, so two messages in one millisecond still keep their order
      const ms = Math.max(now(), last + 1); last = ms;
      const id = `${ms.toString(36).padStart(9, '0')}-${Math.floor(rand() * 36 ** 4).toString(36).padStart(4, '0')}`;
      const message = keepable({
        $axf: CHAT_SCHEMA, id, role: m.role, text, at: new Date(ms).toISOString(),
        ...(m.card ? { card: m.card } : {}), ...(m.website ? { website: true } : {}), ...(m.code ? { code: m.code } : {}), ...(m.command ? { command: m.command } : {}),
      });
      const p = messageProblems(message);
      if (p.length) return { ok: false, code: 'invalid', said: `That cannot be kept: ${p.join('; ')}.` };
      try {
        await table().put(`${rowPrefix(person)}${id}`, message);
        const rows = await rowsOf(person);
        for (const old of rows.slice(0, Math.max(0, rows.length - CHAT_MAX))) await table().delete(old);
        return { ok: true, message };
      } catch (e) { return failed('keep the message', e); }
    },

    async update(person, id, patch) {
      try {
        const row = `${rowPrefix(person)}${str(id, 120)}`;
        const was = await table().get(row);
        if (messageProblems(was).length) return { ok: false, code: 'not_found', said: 'That message is not in this chat any more.' };
        const message = keepable({ ...(was as ChatMessage), ...patch, id: (was as ChatMessage).id, role: (was as ChatMessage).role, at: (was as ChatMessage).at });
        const p = messageProblems(message);
        if (p.length) return { ok: false, code: 'invalid', said: `That cannot be kept: ${p.join('; ')}.` };
        await table().put(row, message);
        return { ok: true, message };
      } catch (e) { return failed('keep the change', e); }
    },

    async clear(person) {
      try {
        const rows = await rowsOf(person);
        for (const r of rows) await table().delete(r);
        return { ok: true, removed: rows.length };
      } catch (e) { return failed('clear the chat', e); }
    },

    problems: () => [...problems],
  };
}
