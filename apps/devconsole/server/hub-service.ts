/**
 * The Dev Console as its own service on axHub (amberx-mcp@1): what Claude, by text or by voice, reaches through the
 * hub. The door itself is the framework's (`framework/core/amberx-mcp.ts`); this file says what this host offers.
 *
 * **What is offered.** A plugin offers itself by saying what its commands do: any plugin with a command that names
 * an `effect` in its manifest is offered, with every command of it except the ones marked `host`. A plugin that says
 * nothing (the Sandbox: approve and deny are a person's) has no tool. This file names no plugin to offer.
 *
 * **Who is in charge.** There are two Build Studios until the driver is switched over, and the hub reaches both: the
 * old console as the service `axf-console`, this one as `devconsole`. Only one of them is in charge of the plans and
 * builds, and every answer here about them says which: before the switch the old one (what is read here is a copy
 * of it, and a change here is refused and says to make it there); after it this one. A plugin answers "who is in
 * charge" with a command named `driver` (`{ driver: { on, name, at, sync } }`); one without it is always in charge
 * of its own.
 *
 * **The host's own tools.**
 *
 *   in_charge    which Build Studio answers now, and where to go
 *   commands     every offered command with its tool, what it does, what it takes and how it is said
 *   say          run what was said, as his own voice does (the screen follows). Only an offered command, and never
 *                one that is asked first: those are run by their own tool, so the hub asks him
 *   plan_park    "put it in a plan for later": a new plan, always planned (the old console's tool of the same name)
 */
import { MCP_BY, createShellMcp, effectOf, toolName, type McpOwnTool, type ShellMcp } from '../../../framework/core/amberx-mcp';
import type { AmberxShell, ShellResult } from '../../../framework/core/amberx-shell';

/** This console's service on axHub, and its tools' prefix there. */
export const HUB_SERVICE = 'devconsole';
/** The old console's service on axHub: where the Build Studio that is in charge before the switch is reached. */
export const OLD_HUB_SERVICE = 'axf-console';
/** The command a plugin answers "who is in charge" with. */
export const IN_CHARGE_COMMAND = 'driver';
/** The command a new plan is made with, in the plugin that keeps plans. */
export const PLAN_ADD_COMMAND = 'plan.add';

const SHELL = 'amberx-shell@1';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const ok = (data: Record<string, unknown>): ShellResult => ({ ...data, $axf: SHELL, ok: true } as ShellResult);
const no = (code: 'invalid' | 'not_available' | 'failed', message: string): ShellResult => ({ $axf: SHELL, ok: false, code, message } as ShellResult);

export interface InCharge {
  /** the plugin asked */
  owner: string;
  /** true: this console is in charge of it */
  here: boolean;
  /** the axHub service to use for it now */
  service: string;
  /** in plain words: who is in charge, and where to go */
  said: string;
  /** when the other one was last read into this one (before the switch) */
  readAt?: string;
}

/** A command the loader makes for every plugin with settings (`<plugin>.settings`, `.settings.set`, `.settings.reset`). */
const isSettingsCommand = (c: { id: string; owner: string }): boolean => c.id === `${c.owner}.settings` || c.id.startsWith(`${c.owner}.settings.`);

/** The plugins that offer themselves: the owners with a command that says what it does. */
export function offeredOwners(shell: AmberxShell): string[] {
  // the settings commands every plugin gets are the loader's, not the plugin's own word: they do not count
  return [...new Set(shell.commands().filter((c) => c.effect !== undefined && !isSettingsCommand(c)).map((c) => c.owner))].sort();
}

/** Who is in charge of a plugin's rows now. A plugin with no `driver` command is in charge of its own. */
export async function inChargeOf(shell: AmberxShell, owner: string): Promise<InCharge> {
  const id = `${owner}.${IN_CHARGE_COMMAND}`;
  const label = shell.apps().find((a) => a.id === owner)?.label ?? owner;
  if (!shell.commands(owner).some((c) => c.id === id)) return { owner, here: true, service: HUB_SERVICE, said: `${label} is this console's own.` };
  const r = await shell.run(id, { by: MCP_BY });
  const d = r.ok && isObj(r.driver) ? r.driver : null;
  if (!d) return { owner, here: false, service: OLD_HUB_SERVICE, said: `${label} here could not say who is in charge (${str((r as { message?: unknown }).message) || 'no answer'}). Until it can, use the axHub service ${OLD_HUB_SERVICE}.` };
  if (d.on === true) {
    return { owner, here: true, service: HUB_SERVICE, said: `${label} in this console is in charge${str(d.at, 40) ? ` since ${str(d.at, 40)}` : ''}: read and change plans and builds here (axHub service ${HUB_SERVICE}). The one in the old console (${OLD_HUB_SERVICE}) is not in charge any more: nothing changed there is built.` };
  }
  const sync = isObj(d.sync) ? d.sync : null;
  const minutes = sync && Number.isFinite(Number(sync.minutesAgo)) ? Number(sync.minutesAgo) : null;
  return {
    owner, here: false, service: OLD_HUB_SERVICE, ...(sync && str(sync.at, 40) ? { readAt: str(sync.at, 40) } : {}),
    said: `The old ${label} is in charge until the driver is switched over: read and change plans and builds through the axHub service ${OLD_HUB_SERVICE} (its build-studio_* tools). What this console shows is a copy${minutes === null ? ' that has not been read yet' : ` read ${minutes} minute${minutes === 1 ? '' : 's'} ago`}, and it changes nothing.`,
  };
}

export interface HubServiceOptions {
  shell: AmberxShell;
  /** this host's version and commit, told to the hub */
  version: string;
}

export function createHubService(o: HubServiceOptions): ShellMcp {
  const { shell } = o;
  let mcp: ShellMcp | null = null;
  const owners = () => offeredOwners(shell);
  /** The offered plugins that answer who is in charge (today: Build Studio). */
  const led = () => owners().filter((owner) => shell.commands(owner).some((c) => c.id === `${owner}.${IN_CHARGE_COMMAND}`));

  const own: McpOwnTool[] = [
    {
      name: 'in_charge', title: 'Which Build Studio is in charge', effect: 'read',
      description: 'Which console is in charge of the plans and builds now (the old console until the driver is switched over, this one after), and which axHub service to use. Reads only. Ask this first when a change is refused.',
      run: async () => {
        const all: InCharge[] = [];
        for (const owner of led()) all.push(await inChargeOf(shell, owner));
        if (!all.length) return ok({ inCharge: [], here: true, service: HUB_SERVICE, said: 'Nothing here is shared with the old console: this console is in charge of all it shows.' });
        return ok({ inCharge: all, here: all.every((x) => x.here), service: all[0]!.service, said: all.map((x) => x.said).join(' ') });
      },
    },
    {
      name: 'commands', title: 'Every command this console offers', effect: 'read',
      description: 'Every command offered through axHub: its tool, what it does (read, change, remove), what it takes and how it is said. Takes { q?: words to find, owner?: a plugin id }. Reads only.',
      inputSchema: { type: 'object', properties: { q: { type: 'string' }, owner: { type: 'string' } }, additionalProperties: false },
      run: (args) => {
        const q = str(args.q, 120).toLowerCase();
        const only = str(args.owner, 60);
        const offered = new Set(owners());
        const list = shell.commands()
          .filter((c) => offered.has(c.owner) && effectOf(c) !== 'host' && (!only || c.owner === only))
          .map((c) => ({ tool: toolName(c), command: c.id, label: c.label, effect: effectOf(c), ...(c.takes ? { takes: c.takes } : {}), ...(c.group ? { group: c.group } : {}), say: c.phrases }))
          .filter((c) => !q || `${c.tool} ${c.label} ${c.say.join(' ')}`.toLowerCase().includes(q));
        return ok({ commands: list, count: list.length, said: list.length ? `${list.length} command${list.length === 1 ? '' : 's'}${q ? ` for "${q}"` : ''}.` : `No command here${q ? ` for "${q}"` : ''}.` });
      },
    },
    {
      name: 'say', title: 'Run what was said', effect: 'change',
      description: 'Run what was said, exactly as his own voice does in the console ("queue plan fix the banner", "show the orchestrator"): the screen follows. Takes { text }. Only commands this console offers; one that is asked first (remove) is refused here and names its own tool. A change: held for the veto countdown.',
      inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'What was said.' } }, required: ['text'], additionalProperties: false },
      run: async (args) => {
        const text = str(args.text, 600);
        if (!text) return no('invalid', 'Say something: { "text": "…" }.');
        const m = shell.match(text);
        if (!m) return no('not_available', `Nothing here answers to "${text}". The tool "commands" lists what can be said.`);
        const cmd = shell.commands().find((c) => c.id === m.command);
        if (!cmd || !mcp?.offered(m.command)) return no('not_available', `"${text}" is ${cmd ? `${cmd.label.toLowerCase()}, which` : 'something that'} is not offered through axHub: it is done in the console itself.`);
        if (effectOf(cmd) === 'remove') return no('invalid', `"${text}" (${cmd.label.toLowerCase()}) is asked first, every time: run its own tool, ${toolName(cmd)}, with confirm: true, and he approves it on axHub.`);
        // no `by`: this is his voice, so what he asked to see is shown
        const r = await shell.run(m.command, m.args);
        return after(m.command, r);
      },
    },
    {
      name: 'plan_park', title: 'Put it in a plan for later', effect: 'change',
      description: 'A new plan in Build Studio, always planned (nothing is queued or built). Takes { title, summary?, body?, category? }. A change: held for the veto countdown. Refused while the old Build Studio is in charge; the answer says where to make it.',
      inputSchema: { type: 'object', properties: { title: { type: 'string' }, summary: { type: 'string' }, body: { type: 'string' }, category: { type: 'string' } }, required: ['title'], additionalProperties: false },
      run: async (args) => {
        const title = str(args.title, 300);
        if (!title) return no('invalid', 'A plan needs a title: { "title": "…" }.');
        const owner = owners().find((x) => shell.commands(x).some((c) => c.id === `${x}.${PLAN_ADD_COMMAND}`));
        if (!owner) return no('not_available', 'No plugin that keeps plans is installed in this console.');
        const notes = [str(args.summary, 2000), typeof args.body === 'string' ? args.body.trim().slice(0, 20_000) : ''].filter(Boolean).join('\n\n');
        const command = `${owner}.${PLAN_ADD_COMMAND}`;
        return after(command, await shell.run(command, { title, ...(notes ? { notes } : {}), ...(str(args.category, 60) ? { tags: [str(args.category, 60)] } : {}), by: MCP_BY }));
      },
    },
  ];

  /** Every answer about something two consoles hold says who is in charge of it, and a refusal says where to go. */
  async function after(command: string, r: ShellResult): Promise<ShellResult> {
    const owner = command.split('.')[0] ?? '';
    if (!led().includes(owner) || command === `${owner}.${IN_CHARGE_COMMAND}`) return r;
    const c = await inChargeOf(shell, owner);
    const inCharge = { here: c.here, service: c.service, said: c.said, ...(c.readAt ? { readAt: c.readAt } : {}) };
    if (r.ok) return { ...r, inCharge } as ShellResult;
    // refused because the other one is in charge: say plainly where the change is made
    return { ...r, ...(c.here ? {} : { message: `${str((r as { message?: unknown }).message, 600)} ${c.said}`.trim() }), inCharge } as ShellResult;
  }

  mcp = createShellMcp({
    shell, owners, own, after,
    service: {
      name: `amberx-${HUB_SERVICE}`, version: o.version,
      instructions: `The AmberX Dev Console (the new console). Its Build Studio, pipeline and phone notices are reached here. Ask "in_charge" first: until the driver is switched over the old console's Build Studio (axHub service ${OLD_HUB_SERVICE}) is in charge and this one only shows a copy. "commands" lists every tool with what it takes; "say" runs what was said. Reads run at once, changes are veto calls, removals are approved one by one.`,
    },
  });
  return mcp;
}
