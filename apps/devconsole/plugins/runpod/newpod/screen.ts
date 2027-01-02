/**
 * The New pod dialog of the Pods tab: a box for the plain words, Claude's pick with the reason and the price per hour,
 * a cheaper choice with what it gives up, and Yes / The cheaper one / Save / No. Saved setups are listed in it too.
 *
 *   const np = createNewPodScreen({ picker, setups });
 *   createPodsTab({ pods, newPod: np })           // the 'New pod' button of tabs/pods.ts opens it
 *   await np.run('pods.new.pick', { words })      // Claude's pick, checked against RunPod's list; nothing starts
 *   await np.run('pods.new.yes')                  // Brett's yes: only now is the pod made on RunPod
 *
 * Every press is one of the commands below (NEWPOD_COMMANDS, declared in plugin.json as NEWPOD_MANIFEST), so it works
 * the same by a tap, by voice from the phone, by REST and by MCP. The yes and the cheaper one are `host`: only the
 * app's own window and his voice run them, never another session's tool.
 *
 * Every technical word has a plain line under it (NEWPOD_PLAIN).
 *
 * Pure apart from the picker and the setups store it is handed: what is typed and what was picked belong to the open
 * dialog, like any open window's; the setups are rows on axHub. Closing the dialog keeps what was typed and picked,
 * so opening it again (or changing tabs) shows the same.
 */
import { money, type PickYes, type PodChoice, type PodPicker } from './picker';
import type { Setup, SetupsStore } from './setups';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;
type Block = Rec;

/** The dialog's commands (local ids, run as `runpod.<id>`). `pods.new` itself (open it) is the Pods tab's. */
export const NEWPOD_COMMANDS = Object.freeze({
  pick: 'pods.new.pick', yes: 'pods.new.yes', cheaper: 'pods.new.cheaper', save: 'pods.new.save', no: 'pods.new.no', again: 'pods.new.again',
  setups: 'pods.setups', use: 'pods.setup.use', remove: 'pods.setup.remove',
} as const);
const NEWPOD_IDS: ReadonlySet<string> = new Set(Object.values(NEWPOD_COMMANDS));
export const isNewPodCommand = (local: string): boolean => NEWPOD_IDS.has(local);

/** How each command is declared in plugin.json (the test holds plugin.json to this list). */
export const NEWPOD_MANIFEST = Object.freeze([
  { id: 'pods.new.pick', label: 'Pick a pod for what I want', effect: 'read', takes: '{ words } (what the pod is for, in plain words; nothing starts)', phrases: ['new pod for *', 'make a pod for *', 'i need a pod for *', 'pick a pod for *'], group: 'New pod' },
  { id: 'pods.new.yes', label: 'Yes: make the picked pod', effect: 'host', phrases: ['yes make the new pod', 'yes start the new pod', 'yes make that pod'], group: 'New pod' },
  { id: 'pods.new.cheaper', label: 'Make the cheaper pod instead', effect: 'host', phrases: ['make the cheaper pod', 'yes the cheaper one', 'start the cheaper pod'], group: 'New pod' },
  { id: 'pods.new.save', label: 'Save the pick as a setup', effect: 'change', takes: '{ name, which?: cheaper }', phrases: ['save this pod setup as *', 'save the setup as *', 'save this pod as *'], group: 'New pod' },
  { id: 'pods.new.no', label: 'No: make no new pod', effect: 'read', phrases: ['no do not make the pod', 'cancel the new pod', 'no new pod'], group: 'New pod' },
  { id: 'pods.new.again', label: 'Say it another way', effect: 'read', phrases: ['pick another pod', 'start the new pod over', 'say it another way'], group: 'New pod' },
  { id: 'pods.setups', label: 'List the saved setups', effect: 'read', phrases: ['list my pod setups', 'what setups are saved', 'show my saved setups'], group: 'New pod' },
  { id: 'pods.setup.use', label: 'Use a saved setup', effect: 'read', takes: '{ name } (shows it with today\'s price; nothing starts until you say yes)', phrases: ['use setup *', 'start setup *', 'start the saved * setup'], group: 'New pod' },
  { id: 'pods.setup.remove', label: 'Remove a saved setup', effect: 'remove', takes: '{ name, yes?: true } (without yes it asks first)', phrases: ['remove setup *', 'delete setup *', 'forget setup *'], group: 'New pod' },
]);

/** The plain line under every technical word the dialog shows. */
export const NEWPOD_PLAIN = Object.freeze({
  gpu: 'A GPU is a graphics card. AI models and image work run on it many times faster than on an ordinary processor.',
  cpu: 'A CPU pod has no graphics card: an ordinary computer, cheaper, fine for websites, scripts and small jobs.',
  gpuMemory: 'Graphics memory is how big a model or a batch of work fits on the graphics card at once.',
  vcpu: 'vCPUs are the processor cores the pod gets: more of them do more at the same time.',
  memory: 'Memory (RAM) is what the pod works in while it runs. It is empty again after a restart.',
  disk: 'The disk keeps files while the pod is stopped. It still costs a little until the pod is deleted.',
  template: 'The template is what is already installed on the pod when it starts (like PyTorch for AI work).',
  perHour: 'What RunPod charges for every hour the pod runs. It keeps costing until it is stopped.',
  stock: 'How many of these RunPod has free right now. Low means it may not start.',
  limit: 'The most a pod may cost an hour, set in RunPod\'s settings (Spending). A pod that costs more is refused.',
  setup: 'A setup is a pod you kept under a name, so you can start the same one again without asking Claude.',
});

const STOCK_WORDS: Record<string, string> = { HIGH: 'Plenty free', MEDIUM: 'Some free', LOW: 'Few free', NONE: 'None free', UNKNOWN: 'Not said' };

export interface NewPodScreen {
  /** the Pods tab's 'New pod' press: the dialog opens where it was left */
  open(): Promise<void>;
  /** the dialog is up */
  isOpen(): boolean;
  run(local: string, args?: Rec): Promise<{ ok: boolean; said: string; code?: string; [k: string]: unknown }>;
  /** the dialog (page@1), or null when it is closed */
  dialog(): Promise<Rec | null>;
}

export interface NewPodScreenOptions {
  /** the app's id (its commands are `<id>.<command>`) */
  id?: string;
  picker: PodPicker;
  setups: SetupsStore;
  /** told when a pod was made (the Pods tab reads RunPod again) */
  made?: (podId: string) => Promise<unknown> | unknown;
}

const str = (v: unknown, cap = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const slug = (s: string) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
const nameFrom = (words: string) => { const w = str(words, 60).replace(/[.!?].*$/, ''); return w ? w.charAt(0).toUpperCase() + w.slice(1) : 'New pod'; };

export function createNewPodScreen(o: NewPodScreenOptions): NewPodScreen {
  const id = o.id ?? 'runpod';
  const base = `view:amberx-desktop/panel:${id}/tab:pods/dialog:new-pod`;
  const a = (aid: string, label: string, local: string, args: Rec = {}, more: Rec = {}): Rec =>
    ({ id: aid, label, command: `${id}.${local}`, ...(Object.keys(args).length ? { args } : {}), address: `${base}/button:${aid}`, ...more });

  let up = false;
  let words = '';
  /** the pick on screen (from words, or a saved setup) */
  let shown: (Pick<PickYes, 'pick' | 'cheaper' | 'named'> & { words: string; setup?: string }) | null = null;
  let problem: { title: string; text: string; tone: string } | null = null;
  let done: string | null = null;
  let removing: string | null = null;
  let saved: Setup[] = [];
  let setupsProblem: string | null = null;

  const readSetups = async () => {
    const r = await o.setups.list();
    if (r.ok) { saved = r.setups; setupsProblem = null; } else setupsProblem = r.said;
  };
  const findSetup = (name: string) => { const n = slug(name); return saved.find((s) => slug(s.name) === n) ?? null; };

  const startOne = async (which: 'pick' | 'cheaper') => {
    if (!shown) return { ok: false, code: 'invalid', said: 'Nothing is picked yet. Say what the pod is for first.' };
    const c = which === 'pick' ? shown.pick : shown.cheaper;
    if (!c) return { ok: false, code: 'invalid', said: 'There is no cheaper choice for this one.' };
    if (c.refused) { problem = { title: 'Refused', text: c.refused, tone: 'danger' }; return { ok: false, code: 'failed', said: c.refused }; }
    const name = shown.setup ?? nameFrom(shown.words);
    const r = await o.picker.start(c, { name });
    if (!r.ok) {
      problem = r.code === 'not_answering' ? { title: 'RunPod is not answering', text: r.said, tone: 'danger' } : { title: 'Not started', text: r.said, tone: 'danger' };
      return { ok: false, code: r.code === 'not_answering' ? 'not_available' : r.code === 'refused' ? 'failed' : 'invalid', said: r.said };
    }
    problem = null; done = `${r.said} Its name on RunPod is ${r.pod.id}. Stop it on the Pods tab when you are done.`;
    shown = null; words = '';
    try { await o.made?.(r.pod.id); } catch { /* the Pods tab reads again on its next look */ }
    return { ok: true, said: r.said, pod: r.pod.id };
  };

  const commands: Record<string, (args: Rec) => Promise<{ ok: boolean; said: string; code?: string; [k: string]: unknown }>> = {
    [NEWPOD_COMMANDS.pick]: async (args) => {
      up = true; done = null; removing = null;
      words = str(args.words, 1000) || words;
      const r = await o.picker.pick(words);
      if (!r.ok) {
        shown = null;
        problem = r.code === 'not_answering' ? { title: r.said.startsWith('Claude') ? 'Claude is not answering' : 'RunPod is not answering', text: r.said, tone: 'danger' }
          : r.code === 'not_in_list' ? { title: 'Claude\'s pick was thrown out', text: `${r.said} Nothing was started. Try again, or name the part you want.`, tone: 'warning' }
            : { title: 'Nothing was picked', text: r.said, tone: 'warning' };
        return { ok: false, code: r.code === 'not_answering' ? 'not_available' : r.code === 'invalid' ? 'invalid' : 'failed', said: r.said };
      }
      problem = null;
      shown = { words: r.words, pick: r.pick, cheaper: r.cheaper, named: r.named };
      const p = r.pick;
      const cheap = r.cheaper ? ` A cheaper choice: ${r.cheaper.typeName} at ${money(r.cheaper.perHour)} an hour.` : '';
      return { ok: true, said: `Claude picks ${p.count > 1 && p.compute === 'gpu' ? `${p.count} × ` : ''}${p.typeName} at ${money(p.perHour)} an hour.${p.refused ? ` ${p.refused}` : ' Nothing starts until you say yes.'}${cheap}` };
    },
    [NEWPOD_COMMANDS.yes]: async () => startOne('pick'),
    [NEWPOD_COMMANDS.cheaper]: async () => startOne('cheaper'),
    [NEWPOD_COMMANDS.save]: async (args) => {
      if (!shown) return { ok: false, code: 'invalid', said: 'Nothing is picked yet, so there is nothing to save.' };
      const c = args.which === 'cheaper' && shown.cheaper ? shown.cheaper : shown.pick;
      const name = str(args.name, 80);
      if (!name) { problem = { title: 'The setup needs a name', text: 'Type a name for it, like "Image model", then press Save.', tone: 'warning' }; return { ok: false, code: 'invalid', said: 'Give the setup a name, like "Image model".' }; }
      const r = await o.setups.save(name, { words: shown.words, plan: c, reason: c.reason });
      if (!r.ok) { problem = { title: 'Not saved', text: r.said, tone: 'danger' }; return { ok: false, code: r.code === 'failed' ? 'failed' : 'invalid', said: r.said }; }
      problem = null; shown.setup = r.setup.name;
      await readSetups();
      return { ok: true, said: `${r.replaced ? 'Replaced' : 'Saved'} the setup "${r.setup.name}". Start it again any time from New pod.` };
    },
    [NEWPOD_COMMANDS.no]: async () => {
      up = false; shown = null; problem = null; done = null; removing = null;
      return { ok: true, said: 'No new pod. Nothing was started.' };
    },
    [NEWPOD_COMMANDS.again]: async () => { up = true; shown = null; problem = null; done = null; removing = null; return { ok: true, said: 'Say what the pod is for another way.' }; },
    [NEWPOD_COMMANDS.setups]: async () => {
      up = true; await readSetups();
      if (setupsProblem) return { ok: false, code: 'not_available', said: setupsProblem };
      return { ok: true, said: saved.length ? `Saved setups: ${saved.map((s) => s.name).join(', ')}.` : 'No setups are saved yet. Pick a pod, then Save it under a name.' };
    },
    [NEWPOD_COMMANDS.use]: async (args) => {
      up = true; done = null; removing = null; await readSetups();
      const s = findSetup(str(args.name, 80));
      if (!s) return { ok: false, code: 'invalid', said: `There is no setup called "${str(args.name, 80)}".${saved.length ? ` Saved: ${saved.map((x) => x.name).join(', ')}.` : ''}` };
      const r = await o.picker.check(s.plan, s.reason);
      if (!r.ok) {
        problem = r.code === 'not_answering' ? { title: 'RunPod is not answering', text: r.said, tone: 'danger' } : { title: `"${s.name}" cannot start as it was saved`, text: `${r.said} Pick again from plain words.`, tone: 'warning' };
        return { ok: false, code: r.code === 'not_answering' ? 'not_available' : 'failed', said: r.said };
      }
      problem = null; words = s.words;
      shown = { words: s.words, pick: { ...r.choice, reason: s.reason || r.choice.reason }, cheaper: r.cheaper, named: [], setup: s.name };
      return { ok: true, said: `"${s.name}": ${r.choice.typeName}, ${money(r.choice.perHour)} an hour today.${r.choice.refused ? ` ${r.choice.refused}` : ' Nothing starts until you say yes.'}` };
    },
    [NEWPOD_COMMANDS.remove]: async (args) => {
      up = true; await readSetups();
      const s = findSetup(str(args.name, 80));
      if (!s) { removing = null; return { ok: false, code: 'invalid', said: `There is no setup called "${str(args.name, 80)}".` }; }
      if (args.yes !== true) { removing = s.name; return { ok: true, waiting: true, said: `Remove the setup "${s.name}"? No pod is touched. Say yes to remove it.` }; }
      const r = await o.setups.remove(s.name);
      removing = null;
      if (!r.ok) { problem = { title: 'Not removed', text: r.said, tone: 'danger' }; return { ok: false, code: 'failed', said: r.said }; }
      if (shown?.setup === s.name) delete shown.setup;
      await readSetups();
      return { ok: true, said: `Removed the setup "${s.name}". No pod was touched.` };
    },
  };

  /* ---------------------------------------------------------------- drawing */

  const factsOf = (c: PodChoice, pre: string): Block[] => {
    const items: Rec[] = [
      { label: c.compute === 'gpu' ? 'GPU' : 'CPU', value: c.compute === 'gpu' ? `${c.count > 1 ? `${c.count} × ` : ''}${c.typeName}` : `${c.typeName}, ${c.count} vCPUs` },
    ];
    if (c.compute === 'gpu' && c.gpuMemoryGb) items.push({ label: 'Graphics memory', value: `${c.gpuMemoryGb} GB${c.count > 1 ? ' each' : ''}` });
    if (c.memoryGb) items.push({ label: 'Memory', value: `${c.memoryGb} GB${c.compute === 'gpu' ? ' at least' : ''}` });
    items.push(
      { label: 'Disk', value: `${c.diskGb} GB` },
      { label: 'Template', value: c.templateName },
      { label: 'Price per hour', value: money(c.perHour), chip: c.refused ? { label: 'Refused', tone: 'danger' } : { label: 'Within your limit', tone: 'success' } },
      { label: 'Stock', value: STOCK_WORDS[c.stock] ?? STOCK_WORDS.UNKNOWN! },
    );
    const plain = [c.compute === 'gpu' ? NEWPOD_PLAIN.gpu : NEWPOD_PLAIN.cpu, c.compute === 'gpu' ? NEWPOD_PLAIN.gpuMemory : NEWPOD_PLAIN.vcpu, NEWPOD_PLAIN.memory, NEWPOD_PLAIN.disk, NEWPOD_PLAIN.template, NEWPOD_PLAIN.perHour, NEWPOD_PLAIN.stock];
    return [{ kind: 'facts', id: `${pre}-facts`, items }, { kind: 'text', id: `${pre}-plain`, tone: 'muted', text: plain.join(' ') }];
  };

  const setupsBlocks = (): Block[] => {
    if (setupsProblem) return [{ kind: 'state', id: 'np-setups-away', state: 'away', title: 'The saved setups could not be read', text: `${setupsProblem} Picking from plain words still works.` }];
    if (!saved.length) return [];
    const items: Rec[] = [];
    for (const s of saved) {
      const k = slug(s.name);
      items.push(a(`np-use-${k}`, `Use ${s.name}`, NEWPOD_COMMANDS.use, { name: s.name }, { icon: 'play', hint: `Shows "${s.name}" with today's price. Nothing starts until you say yes.` }));
      items.push(a(`np-remove-${k}`, `Remove ${s.name}`, NEWPOD_COMMANDS.remove, { name: s.name, yes: true }, { icon: 'trash', tone: 'quiet', confirm: `Remove the setup "${s.name}"? No pod is touched.`, hint: 'Forgets the setup; no pod is touched' }));
    }
    const blocks: Block[] = [{ kind: 'text', id: 'np-setups-plain', tone: 'muted', text: NEWPOD_PLAIN.setup }, { kind: 'actions', id: 'np-setups-list', items }];
    if (removing) {
      const s = findSetup(removing);
      if (s) blocks.push({ kind: 'note', id: 'np-removing', tone: 'warning', title: `Remove "${s.name}"?`, text: 'Only the saved setup is forgotten. No pod is touched.',
        actions: [a('np-remove-no', 'Keep it', NEWPOD_COMMANDS.setups, {}, { hint: 'Nothing is removed' }), a('np-remove-yes', 'Yes, remove it', NEWPOD_COMMANDS.remove, { name: s.name, yes: true }, { tone: 'danger' })] });
    }
    return [{ kind: 'section', id: 'np-setups', title: `Saved setups (${saved.length})`, blocks }];
  };

  async function dialog(): Promise<Rec | null> {
    if (!up) return null;
    const blocks: Block[] = [];
    if (done) blocks.push({ kind: 'note', id: 'np-done', tone: 'success', title: 'Pod made', text: done });
    if (problem) blocks.push({ kind: 'note', id: 'np-problem', tone: problem.tone, title: problem.title, text: problem.text });

    if (!shown) {
      blocks.push(
        { kind: 'text', id: 'np-how', tone: 'muted', text: 'Say what you want the pod for. Claude picks the computer from what RunPod has now and shows you the price. Nothing starts until you say yes.' },
        { kind: 'form', id: 'np-words-form', label: 'What the pod is for', fields: [
          { id: 'words', kind: 'area', label: 'What do you want it for?', arg: 'words', value: words, required: true,
            hint: 'Plain words, like "run a chat model for me" or "train a small image model overnight". Name a part, a disk size or a count ("two 4090s, 200 GB disk") and you get exactly that.' },
        ], actions: [a('np-pick', 'Pick for me', NEWPOD_COMMANDS.pick, {}, { tone: 'primary', icon: 'sparkles', fields: ['words'], hint: 'Claude picks; nothing starts' })] },
        ...setupsBlocks(),
      );
      return {
        id: 'pods-new', title: 'New pod', size: 'wide', blocks,
        actions: [a('np-cancel', done ? 'Close' : 'Cancel', NEWPOD_COMMANDS.no, {}, { hint: 'Nothing is started' })],
        close: a('np-close', 'Close', NEWPOD_COMMANDS.no),
      };
    }

    const s = shown;
    blocks.push({ kind: 'text', id: 'np-for', text: s.setup ? `The saved setup "${s.setup}"${s.words ? `, for: ${s.words}` : ''}` : `For: ${s.words}` });
    if (s.named.length) blocks.push({ kind: 'note', id: 'np-named', tone: 'accent', title: 'What you named, you get', text: `${s.named.join('; ')}.` });
    const pickBlocks: Block[] = [...factsOf(s.pick, 'np-pick')];
    if (s.pick.reason) pickBlocks.push({ kind: 'note', id: 'np-why', title: 'Why Claude picked it', text: s.pick.reason });
    if (s.pick.refused) pickBlocks.push({ kind: 'note', id: 'np-refused', tone: 'danger', title: 'Refused', text: `${s.pick.refused} ${NEWPOD_PLAIN.limit}` });
    blocks.push({ kind: 'section', id: 'np-pick-sec', title: 'Claude\'s pick', blocks: pickBlocks });
    if (s.cheaper) {
      const cb: Block[] = [...factsOf(s.cheaper, 'np-cheap'), { kind: 'note', id: 'np-gives-up', tone: 'warning', title: 'What you give up', text: s.cheaper.givesUp ?? 'It is slower for the same work.' }];
      if (s.cheaper.refused) cb.push({ kind: 'note', id: 'np-cheap-refused', tone: 'danger', title: 'Refused', text: s.cheaper.refused });
      blocks.push({ kind: 'section', id: 'np-cheap-sec', title: `A cheaper choice: ${money(s.cheaper.perHour)} an hour, ${money(Math.max(0, s.pick.perHour - s.cheaper.perHour))} less`, blocks: cb });
    } else blocks.push({ kind: 'text', id: 'np-no-cheaper', tone: 'muted', text: 'This is already the cheapest RunPod has that does the job.' });
    blocks.push({ kind: 'form', id: 'np-save-form', label: 'Save as a setup', inline: true, fields: [
      { id: 'name', kind: 'text', label: 'Setup name', arg: 'name', value: s.setup ?? nameFrom(s.words), required: true, hint: NEWPOD_PLAIN.setup },
    ], actions: [a('np-save', s.setup ? 'Save again' : 'Save', NEWPOD_COMMANDS.save, {}, { icon: 'save', fields: ['name'], hint: 'Keeps this pick under the name; nothing starts' })] });
    blocks.push(...setupsBlocks());

    const actions: Rec[] = [
      a('np-no', 'No', NEWPOD_COMMANDS.no, {}, { hint: 'Nothing is started' }),
      a('np-again', 'Say it another way', NEWPOD_COMMANDS.again, {}, { tone: 'quiet', hint: 'Back to the words' }),
    ];
    if (s.cheaper) actions.push(a('np-cheaper', `The cheaper one, ${money(s.cheaper.perHour)} an hour`, NEWPOD_COMMANDS.cheaper, {}, s.cheaper.refused ? { disabled: s.cheaper.refused } : { hint: `Makes the ${s.cheaper.typeName} pod. It costs ${money(s.cheaper.perHour)} an hour until it is stopped.` }));
    actions.push(a('np-yes', `Yes, make it, ${money(s.pick.perHour)} an hour`, NEWPOD_COMMANDS.yes, {}, s.pick.refused ? { tone: 'primary', disabled: s.pick.refused } : { tone: 'primary', hint: `Makes the pod on RunPod. It costs ${money(s.pick.perHour)} an hour until it is stopped.` }));
    return { id: 'pods-new', title: s.setup ? `New pod: ${s.setup}` : 'New pod', text: 'Nothing starts until you say yes.', size: 'wide', blocks, actions, close: a('np-close', 'Close', NEWPOD_COMMANDS.no) };
  }

  return {
    async open() { up = true; done = null; removing = null; await readSetups(); },
    isOpen: () => up,
    dialog,
    async run(local, args = {}) {
      const fn = commands[local];
      if (!fn) return { ok: false, code: 'not_available', said: `New pod has no "${local}".` };
      try { return await fn(args); } catch (e) {
        problem = { title: 'Something did not answer', text: `${str((e as Error)?.message ?? e)} Nothing was started; try again in a minute.`, tone: 'danger' };
        return { ok: false, code: 'failed', said: problem.text };
      }
    },
  };
}
