/**
 * The chat kept per person (`store.ts`). Made-up answers only: the plugin's table held in memory.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/chat/store.test.ts
 *
 * Fails when:
 *   - a message is not one row in the plugin's table, or the chat is not the same when read again (a reload, another device)
 *   - one person's chat mixes with another's, or Clear takes anyone else's
 *   - a key or a card number is kept
 *   - the chat grows past its cap, or a row that is not a message breaks the list
 *   - axHub not answering throws instead of saying so
 */
import { podCard } from './cards';
import { CHAT_MAX, CHAT_SCHEMA, CHAT_TABLES, T_CHAT, createChatStore, messageProblems, personKey, rowPrefix } from './store';
import { memoryTable } from '../newpod/picker.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};

const NOW = Date.parse('2027-01-02T10:00:00Z');
const CARD = podCard({
  words: 'set up 5090', named: [], limit: 5, cheaper: null,
  pick: { compute: 'gpu', typeId: 'NVIDIA GeForce RTX 5090', typeName: 'RTX 5090', count: 1, gpuMemoryGb: 32, memoryGb: 46, diskGb: 80, templateId: 't', templateName: 'T', perHour: 0.94, stock: 'HIGH', reason: 'Fast.' },
}, { id: 'card-1', now: NOW });

async function main() {
  const t = memoryTable();
  let clock = NOW;
  const s = createChatStore({ table: () => t, now: () => clock });
  check('the store names its table for plugin.json', CHAT_TABLES[0]!.id === T_CHAT && /RunPod chat/.test(CHAT_TABLES[0]!.label));

  const a = await s.add('owner', { role: 'me', text: 'yo, set up 5090' });
  const b = await s.add('owner', { role: 'claude', text: 'Here it is.', card: CARD });
  check('each message is one row in the table', a.ok && b.ok && t.rows_.size === 2 && [...t.rows_.keys()].every((k) => k.startsWith(rowPrefix('owner'))), [...t.rows_.keys()]);
  check('a kept message says what it is', a.ok && a.message.$axf === CHAT_SCHEMA && messageProblems(a.message).length === 0 && a.message.at === '2027-01-02T10:00:00.000Z');

  // a reload / another device: a new store on the same table
  const again = createChatStore({ table: () => t, now: () => clock });
  const l = await again.list('owner');
  check('the same chat after a reload, in order, with its card', l.ok && l.messages.length === 2 && l.messages[0]!.text === 'yo, set up 5090' && l.messages[1]!.card?.id === 'card-1', l);
  check('two messages in one millisecond keep their order', await (async () => { await s.add('owner', { role: 'me', text: 'x1' }); await s.add('owner', { role: 'me', text: 'x2' }); const m = await s.list('owner'); return m.ok && m.messages.slice(-2).map((x) => x.text).join() === 'x1,x2'; })());

  const up = await s.update('owner', (b as any).message.id, { card: { ...CARD, state: 'made', podId: 'pod1' } });
  check('a card\'s answer is kept on its message', up.ok && (await again.list('owner') as any).messages[1].card.state === 'made');
  check('updating a message that is gone says so', !(await s.update('owner', 'nope', { text: 'x' })).ok);

  // per person
  await s.add('amy', { role: 'me', text: 'hi' });
  await s.add('amy-b', { role: 'me', text: 'hi b' });
  const amy = await s.list('amy');
  check('one person never reads another\'s chat', amy.ok && amy.messages.length === 1 && amy.messages[0]!.text === 'hi', amy);
  check('person names are kept apart in row names', personKey('amy') !== personKey('amy-b') && !rowPrefix('amy-b').startsWith(rowPrefix('amy')));

  // secrets
  const k = await s.add('owner', { role: 'me', text: 'my key is rpa_ABCDEFGHIJKLMNOPQRSTUVWX1234 and card 4111 1111 1111 1111' });
  const raw = JSON.stringify([...t.rows_.values()]);
  check('a key or a card number is never kept', k.ok && !/rpa_ABCDEFGH/.test(raw) && !/4111 1111 1111 1111/.test(raw) && /\[key\]/.test(raw) && /\[card\]/.test(raw), raw.slice(-300));

  // clear
  const c = await s.clear('owner');
  check('Clear takes every message of that person', c.ok && c.removed === 5 && (await s.list('owner') as any).messages.length === 0, c);
  check('Clear leaves the other people\'s chats', (await s.list('amy') as any).messages.length === 1 && (await s.list('amy-b') as any).messages.length === 1);
  check('clearing an empty chat is fine', (await s.clear('owner') as any).removed === 0);

  // the cap
  for (let i = 0; i < CHAT_MAX + 5; i++) { clock += 1; await s.add('cap', { role: 'me', text: `m${i}` }); }
  const cap = await s.list('cap');
  check('at most CHAT_MAX messages are kept, the oldest go', cap.ok && cap.messages.length === CHAT_MAX && cap.messages[0]!.text === 'm5', cap.ok && cap.messages[0]);

  // bad rows
  t.rows_.set(`${rowPrefix('owner')}zzz`, { $axf: CHAT_SCHEMA, id: 'zzz' });
  const bad = await s.list('owner');
  check('a row that is not a message is left out and named', bad.ok && bad.messages.length === 0 && s.problems().some((p) => /zzz/.test(p)), s.problems());
  check('a message said by nobody cannot be kept', !(await s.add('owner', { role: 'x' as any, text: 'y' })).ok);

  // axHub down
  t.down(true);
  const off = await s.list('owner');
  check('axHub not answering: the list is a plain no', !off.ok && /axHub did not answer/.test((off as any).said), off);
  check('axHub not answering: adding and clearing are a plain no', !(await s.add('owner', { role: 'me', text: 'x' })).ok && !(await s.clear('owner')).ok);

  console.log(`chat store: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exitCode = 1;
}

main().catch((e) => { console.error(e); (globalThis as any).process.exitCode = 1; });
