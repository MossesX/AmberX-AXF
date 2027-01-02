/**
 * The built-in Lessons tab of the RunPod app: RunPod from nothing to a running pod, one step at a time.
 *
 * Each step says what it is in plain words, why, what it costs, and has the button to go there (the Website at that
 * page, the Pods tab or Connect, where Brett does it himself). Back, Repeat, Why and Next are on its toolbar and by
 * voice ("next", "back", "repeat", "why"; `commands/lessons.ts`). The place is kept per person on axHub
 * (`lessons/store.ts`), so it is the same after a reload and on his phone and computer.
 *
 * The steps are data (`lessons/steps.json`): RunPod changes its site, so a step can be changed from the tab
 * (Change this step) or by a command, and the new words show at once, with no rebuild; Put back brings the shipped
 * words again.
 *
 * Its screen answers page@1 blocks, drawn inside the app's tab; the app keeps the tab open while another is in view.
 * Pure but for the engine it is handed: no DOM, nothing stored here.
 */
import type { BuiltinScreen, Block } from './builtin';
import { createLessonEngine, currentLessons, LESSON_PROMPT, type LessonEngine, type GoTarget } from '../lessons/engine';

/* eslint-disable @typescript-eslint/no-explicit-any */

export const title = 'Lessons';
export const ready = true;

const APP = 'runpod';
const cmd = (local: string) => `${APP}.${local}`;
const addr = (id: string) => `view:amberx-desktop/panel:${APP}/tab:lessons/button:${id}`;
const a = (id: string, label: string, local: string, args: Record<string, unknown> = {}, more: Record<string, unknown> = {}): Block =>
  ({ id, label, command: cmd(local), ...(Object.keys(args).length ? { args } : {}), address: addr(id), ...more });

const GO_ICON: Record<GoTarget['kind'], string> = { website: 'external', tab: 'cloud', connect: 'key' };

/** The Lessons tab's page@1 blocks for one person. */
export async function lessonBlocks(engine: LessonEngine, o: { narrow: boolean; person?: string }): Promise<Block[]> {
  const person = o.person || 'owner';
  const r = await engine.here(person);
  const head: Block = { kind: 'head', id: 'lessons-head', title: 'Lessons', text: `RunPod from nothing to a running pod, one step at a time. ${LESSON_PROMPT}` };
  if (!r.ok) {
    return [head, { kind: 'state', id: 'lessons-away', state: 'away', title: 'The lessons could not be read', text: `${r.said} The rest of the RunPod app keeps working.`,
      actions: [a('lessons-again', 'Try again', 'lessons.repeat', {}, { tone: 'primary', icon: 'refresh' })] }];
  }
  const s = r.step;
  const list = await engine.steps();
  const blocks: Block[] = [head];

  blocks.push({
    kind: 'toolbar', id: 'lessons-tools', label: 'Lesson',
    groups: [{ label: 'Step', items: [
      a('lessons-back', 'Back', 'lessons.back', {}, { icon: 'arrow-left', hint: 'The step before this one', ...(r.first ? { disabled: 'This is the first step' } : {}) }),
      a('lessons-repeat', 'Repeat', 'lessons.repeat', {}, { icon: 'refresh', hint: 'Say this step again' }),
      a('lessons-why', 'Why', 'lessons.why', {}, { icon: 'info', hint: 'Why this step matters' }),
      a('lessons-next', 'Next', 'lessons.next', {}, { icon: 'arrow-right', tone: 'primary', hint: 'The next step', ...(r.last ? { disabled: 'This is the last step' } : {}) }),
    ] }],
  });

  blocks.push({ kind: 'facts', id: 'lessons-where', label: 'Where you are', items: [
    { label: 'Step', value: `${r.n} of ${r.total}` },
    { label: 'Your place', value: r.kept ? 'Kept on axHub' : 'Not kept: axHub is not connected, so it starts again next time', chip: { label: r.kept ? 'Kept' : 'Not kept', tone: r.kept ? 'success' : 'warning' } },
  ] });

  const here: Block[] = [
    { kind: 'text', id: 'lesson-what', label: 'What it is', text: s.what },
    { kind: 'note', id: 'lesson-why', title: 'Why', text: s.why },
    { kind: 'note', id: 'lesson-cost', tone: s.paid ? 'warning' : 'muted', title: 'What it costs', text: s.cost },
  ];
  if (s.yours) here.push({ kind: 'note', id: 'lesson-yours', tone: 'accent', title: 'You do this yourself', text: s.yours });
  here.push({ kind: 'actions', id: 'lesson-go', items: s.go.map((g, i) => a(`lesson-go-${i + 1}`, g.label, 'lessons.go', { which: i + 1 }, {
    icon: GO_ICON[g.kind], tone: i === 0 ? 'primary' : 'quiet',
    hint: g.kind === 'website' ? `Opens ${g.address} in the Website tab. Nothing is pressed for you.` : g.kind === 'tab' ? `Opens the ${g.tab === 'pods' ? 'Pods' : 'Website'} tab` : 'Opens Connect: the key goes straight into axHub\'s secret store',
  })) });
  here.push({ kind: 'text', id: 'lesson-doc', tone: 'muted', text: `Checked against RunPod's docs: ${s.doc}${s.edited ? `. Changed on ${s.edited.at.slice(0, 10)} because RunPod changed its site.` : ''}` });
  blocks.push({ kind: 'section', id: 'lesson-step', title: `Step ${r.n}: ${s.title}`, badge: `${r.n}/${r.total}`, blocks: here });

  // every step, so any one can be opened again
  blocks.push({ kind: 'section', id: 'lessons-all', title: 'All the steps', text: 'Tap a step to go to it.', blocks: [
    { kind: 'actions', id: 'lessons-list', items: list.map((x, i) => a(`lessons-to-${x.id}`, `${i + 1}. ${x.title}`, 'lessons.step', { n: i + 1 }, {
      tone: i === r.index ? 'primary' : 'quiet', hint: i === r.index ? 'The step you are on' : i < r.index ? 'Done' : 'Still to come',
    })) },
  ] });

  // RunPod changed its site: the step's words can be changed here, and show at once
  const edit: Block[] = [
    { kind: 'form', id: 'lesson-edit', label: 'Change this step', fields: [
      { id: 'title', kind: 'text', label: 'Title', value: s.title, required: true },
      { id: 'what', kind: 'area', label: 'What it is', value: s.what, required: true },
      { id: 'why', kind: 'area', label: 'Why', value: s.why, required: true },
      { id: 'cost', kind: 'area', label: 'What it costs', value: s.cost, required: true },
    ], actions: [a('lesson-edit-save', 'Save the step', 'lessons.edit', { step: s.id }, { fields: ['title', 'what', 'why', 'cost'], tone: 'primary', hint: 'The new words show at once' })] },
    { kind: 'text', id: 'lesson-edit-plain', tone: 'muted', text: 'Only words go here. A key, a password or a card number is refused: keys go in Connect, straight into axHub\'s secret store.' },
  ];
  if (s.edited) edit.push({ kind: 'actions', id: 'lesson-edit-reset', items: [a('lesson-reset', 'Put back the shipped words', 'lessons.reset-step', { step: s.id }, { tone: 'quiet', confirm: 'Put this step back as it shipped? Your changes to it are lost.', hint: 'The step as it came with the app' })] });
  blocks.push({ kind: 'section', id: 'lesson-change', title: 'Change this step', text: 'RunPod changes its site now and then. When a step no longer matches it, change the words here.', blocks: edit });

  return blocks;
}

/** No table from the shell yet: the lessons still work, and say the place is not kept. */
let passing: LessonEngine | null = null;

export const screen: BuiltinScreen = async ({ narrow }) => lessonBlocks(currentLessons() ?? (passing ??= createLessonEngine()), { narrow });
