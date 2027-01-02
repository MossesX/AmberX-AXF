/**
 * The chat's cards and the words that answer them (`cards.ts`). Made-up picks only; nothing reaches RunPod.
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/chat/cards.test.ts
 *
 * Fails when:
 *   - a pod card does not show the GPU or CPU, cores, memory, disk, the reason, the real price an hour and a cheaper
 *     choice with what it gives up, or its status is only a colour
 *   - "yeah", "do it", "the cheaper one", "save it for later" and "nah" are not read as the buttons are
 *   - "more disk", "500 gigs", "make it cheaper" and "stop it when I'm done" are not read as changes
 *   - an old card, an answered card, or a refused pick takes a yes
 *   - a stored card that is not one passes
 */
import type { PodChoice } from '../newpod/picker';
import {
  CARD_SCHEMA, askCard, cardButtons, cardId, cardProblems, cardSaid, cardView, podCard, podNameOf, replyOf, saveNameOf, tweakOf, yesCheck,
} from './cards';

/* eslint-disable @typescript-eslint/no-explicit-any */
let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};

const GPU: PodChoice = {
  compute: 'gpu', typeId: 'NVIDIA GeForce RTX 5090', typeName: 'RTX 5090', count: 1, gpuMemoryGb: 32, memoryGb: 46, diskGb: 80,
  templateId: 'runpod-torch-v240', templateName: 'RunPod Pytorch 2.4', perHour: 0.94, stock: 'HIGH', reason: 'A 5090 renders video fast.',
};
const CHEAP: PodChoice = { ...GPU, typeId: 'NVIDIA GeForce RTX 4090', typeName: 'RTX 4090', gpuMemoryGb: 24, perHour: 0.69, reason: '', givesUp: 'Less graphics memory (24 GB instead of 32 GB).' };
const CPU: PodChoice = { compute: 'cpu', typeId: 'cpu3g', typeName: 'General', count: 8, memoryGb: 32, diskGb: 40, templateId: 'runpod-ubuntu', templateName: 'RunPod Ubuntu', perHour: 0.32, stock: 'HIGH', reason: 'Scraping needs no GPU.' };
const NOW = Date.parse('2027-01-02T10:00:00Z');
const mk = (pick: PodChoice, cheaper: PodChoice | null = CHEAP, id = 'card-a') => podCard({ words: 'yo, set up 5090', pick, cheaper, named: ['The part: RTX 5090'], limit: 5 }, { id, now: NOW });

function main() {
  /* ---------------------------------------------------------------- a pod card */
  {
    const c = mk(GPU);
    check('a pod card says what it is and starts open', c.$axf === CARD_SCHEMA && c.kind === 'pod' && c.state === 'open' && c.id === 'card-a' && c.createdAt === '2027-01-02T10:00:00.000Z');
    check('it is named from the part when he named a part', c.name === 'RTX 5090', c.name);
    check('it is named from the purpose when he said one', podNameOf('a pod for making videos', GPU) === 'Making videos', podNameOf('a pod for making videos', GPU));
    const v = cardView(c);
    const line = (l: string) => v.lines.find((x) => x.label === l)?.value ?? '';
    check('it shows the graphics card, memory and disk', /RTX 5090 \(32 GB each\)/.test(line('Graphics card')) && line('Memory') === '46 GB' && line('Disk') === '80 GB', v.lines);
    check('it shows the reason in one line and the real price an hour', v.reason === 'A 5090 renders video fast.' && /\$0\.940 an hour/.test(v.price), v);
    check('it shows a cheaper choice with what it gives up', !!v.cheaper && /RTX 4090 at \$0\.690 an hour/.test(v.cheaper) && /Less graphics memory/.test(v.cheaper), v.cheaper);
    check('its status is a word', v.status === 'Waiting for your yes');
    check('it says what to say next', /yeah/.test(v.next) && /the cheaper one/.test(v.next) && /more disk/i.test(v.next));
    const cpu = cardView(mk(CPU, null));
    check('a CPU card shows the cores and says there is no graphics card', cpu.lines.some((l) => l.label === 'Cores' && l.value === '8 vCPUs') && cpu.lines.some((l) => l.label === 'CPU' && /no graphics card/.test(l.value)) && cpu.cheaper === null, cpu.lines);
    const b = cardButtons(c).map((x) => x.id).join(',');
    check('the buttons are yes, the cheaper one, save for later and no', b === 'yes,cheaper,save,no', b);
    check('with no cheaper choice there is no cheaper button', cardButtons(mk(CPU, null)).every((x) => x.id !== 'cheaper'));
    check('an answered card shows no buttons', cardButtons({ ...c, state: 'made' }).length === 0);
    check('the card said aloud names the price', /\$0\.940 an hour/.test(cardSaid(c)) && /Cheaper: RTX 4090/.test(cardSaid(c)), cardSaid(c));
    const over = mk({ ...GPU, refused: 'It costs $0.94 an hour, over your limit of $0.50 an hour, so it was refused.' }, CHEAP);
    check('a refused pick shows why and has no yes button', /over your limit/.test(cardView(over).refused ?? '') && cardButtons(over).every((x) => x.id !== 'yes'));
  }

  /* ---------------------------------------------------------------- words that answer a card */
  {
    const yes = ['yes', 'Yeah', 'yeah!', 'do it', 'Do it.', 'go ahead', 'yep', 'bet', 'say less', 'make it'];
    const bad = yes.filter((w) => replyOf(w) !== 'yes');
    check('"yeah", "do it" and the like are a yes', !bad.length, bad);
    const ch = ['the cheaper one', 'The cheaper one please', 'yeah the cheaper one', 'go with the cheaper one', 'cheaper one'];
    check('"the cheaper one" is the cheaper button', ch.every((w) => replyOf(w) === 'cheaper'), ch.map(replyOf));
    check('"nah", "no" and "cancel" are a no', ['nah', 'no', 'Nope', 'cancel', 'forget it', 'no thanks'].every((w) => replyOf(w) === 'no'));
    check('"save it for later" is the save button', ['save it for later', 'Save for later', 'save it as image box', 'keep it for later'].every((w) => replyOf(w) === 'save'), ['save it for later', 'save it as image box'].map(replyOf));
    check('the name in "save it as image box" is read', saveNameOf('save it as Image box') === 'Image box' && saveNameOf('save it for later') === '');
    check('other words are not an answer', ['yo set up 5090', 'what is running', 'make it cheaper', 'no more than 2 dollars an hour please give me a 4090'].every((w) => replyOf(w) === null), ['make it cheaper'].map(replyOf));
  }

  /* ---------------------------------------------------------------- changes by talking */
  {
    check('"more disk" is a disk change', tweakOf('more disk')?.kind === 'disk' && (tweakOf('more disk') as any).diskGb === undefined);
    check('"give it more storage, like 500 gigs" keeps his size', (tweakOf('give it more storage, like 500 gigs') as any)?.diskGb === 500, tweakOf('give it more storage, like 500 gigs'));
    check('"actually 300 gigs" is his own disk size', (tweakOf('actually 300 gigs') as any)?.diskGb === 300 && (tweakOf('2 tb of disk') as any)?.diskGb === 2000, [tweakOf('actually 300 gigs'), tweakOf('2 tb of disk')]);
    check('"make it cheaper" is a change', tweakOf('make it cheaper')?.kind === 'cheaper' && tweakOf('too expensive, something less')?.kind === 'cheaper');
    check('"stop it when I\'m done" is a change', tweakOf("stop it when I'm done")?.kind === 'stop-when-done' && tweakOf('shut it off once we are done')?.kind === 'stop-when-done');
    check('a pod ask with a disk size is not a change', tweakOf('two 4090s with 300 gigs of disk') === null && tweakOf('what is running') === null);
  }

  /* ---------------------------------------------------------------- the yes rules */
  {
    const a = mk(GPU, CHEAP, 'card-a');
    const b = mk(GPU, CHEAP, 'card-b');
    check('a yes for the newest open card counts', yesCheck([a, b], 'card-b').ok);
    const old = yesCheck([a, b], 'card-a');
    check('an old card\'s yes never counts', !old.ok && old.code === 'old_card' && /old card/.test(old.said), old);
    const used = yesCheck([{ ...b, state: 'made' }], 'card-b');
    check('a card answered once does not take a second yes', !used.ok && used.code === 'answered');
    check('a card being answered does not take a second yes', !yesCheck([{ ...b, state: 'starting' }], 'card-b').ok);
    check('a yes with no card says nothing waits', yesCheck([], undefined).ok === false && (yesCheck([], undefined) as any).code === 'no_card');
    check('a card not in the chat does not count', (yesCheck([b], 'card-zzz') as any).code === 'old_card');
    const over = { ...b, pick: { ...GPU, refused: 'Over your limit.' } };
    check('a refused pick takes no yes', (yesCheck([over], 'card-b') as any).code === 'refused' && yesCheck([over], 'card-b', 'cheaper').ok && yesCheck([over], 'card-b', 'no').ok);
    check('no cheaper choice: the cheaper one is refused', (yesCheck([mk(GPU, null)], undefined, 'cheaper') as any).code === 'refused');
    const q = askCard({ what: 'Delete GPU box? Its files are lost.', label: 'GPU box', verb: 'delete', yes: { command: 'runpod.voice.yes', args: { ask: 'a1' } } }, { id: 'card-q', now: NOW });
    check('a question card takes yes or no only', yesCheck([q], 'card-q').ok && (yesCheck([q], 'card-q', 'cheaper') as any).code === 'refused');
    check('a question card has Yes and No buttons', cardButtons(q).map((x) => x.id).join(',') === 'yes,no' && /Delete GPU box\?/.test(cardView(q).title), cardView(q));
    check('card ids are different and sort by time', cardId(NOW, () => 0.1) !== cardId(NOW, () => 0.2) && cardId(NOW, () => 0.9) < cardId(NOW + 1000, () => 0.1));
  }

  /* ---------------------------------------------------------------- stored cards */
  {
    check('a real card has no problems', cardProblems(mk(GPU)).length === 0 && cardProblems(askCard({ what: 'x', label: 'y', verb: 'start', yes: { command: 'runpod.voice.yes', args: {} } }, { id: 'q', now: NOW })).length === 0);
    check('a card that is not one is named', cardProblems({ $axf: CARD_SCHEMA, id: 'x', kind: 'pod', state: 'open' }).length > 0 && cardProblems('nope').length > 0 && cardProblems({ ...mk(GPU), state: 'weird' }).length > 0);
  }

  console.log(`chat cards: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exitCode = 1;
}

main();
