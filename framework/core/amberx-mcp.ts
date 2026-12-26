/**
 * amberx-mcp@1: the shell's commands as MCP tools, so axHub can reach an AmberX console as one of its services.
 *
 * A command of the shell already runs the same way by a tap, by voice and by REST. This is the fourth way in: every
 * command of the owners a host offers becomes one tool, named `<owner>_<id>` (dots become underscores:
 * `build-studio.plan.add` is the tool `build-studio_plan_add`), with the command's own label, phrases and `takes` as
 * its description. Nothing is written twice: a command added to a plugin's manifest is a tool on the next start.
 *
 * What a tool may do is the command's `effect` (amberx-plugin@1, `COMMAND_EFFECTS`), and it decides how the hub
 * treats it (`policy()` is what the hub's downstream document must say, word for word):
 *
 *   read     runs at once                      MCP: readOnlyHint
 *   change   a veto call: the hub holds it for its countdown and runs it unless the owner denies it
 *   remove   a straight approval: the owner approves each call   MCP: destructiveHint
 *   host     never a tool: only the console's own host parts run it
 *
 * A command that says nothing is a `change`, so a new command is never offered more freely than it asked for.
 *
 * Only what the host offers is reachable. An owner that is not offered has no tool, and a host's own tool that runs
 * words (`say`) is checked against the same list first, so nothing gets around it: the commands a person alone may
 * run (approve, deny) stay a person's by not being offered.
 *
 * It speaks MCP's JSON-RPC over one POST (streamable HTTP without a stream: `initialize`, `ping`, `tools/list`,
 * `tools/call`; a notification gets no answer). Pure: no I/O, no clock, nothing kept between calls. Who may call is
 * the host's business (`apps/devconsole/server/host.ts`: axHub's own token).
 *
 * The Kotlin twin is deferred while Android is on hold (framework/spec/PORTING.md).
 */
import { SHELL_FRAME } from './amberx-shell';
import type { AmberxShell, ShellCommand, ShellResult } from './amberx-shell';

export const MCP_FRAME = 'amberx-mcp@1';
/** The MCP revisions this door speaks; one it does not know is answered with the newest it does. */
export const MCP_PROTOCOLS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05'] as const);
export const MCP_EFFECTS = Object.freeze(['read', 'change', 'remove', 'host'] as const);
export type McpEffect = (typeof MCP_EFFECTS)[number];
/** What axHub does with a call of each effect (`axhub-downstream@1` → `confirm`). A read is not listed: it runs. */
export const HUB_POLICY: Readonly<Record<Exclude<McpEffect, 'host'>, 'allow' | 'veto' | 'confirm'>> = Object.freeze({ read: 'allow', change: 'veto', remove: 'confirm' });
/** Who a command is told asked, when the caller names nobody. A command with `by` never moves the screen. */
export const MCP_BY = 'axHub';
/** An answer longer than this is cut, and says so: a list of hundreds of plans must not fill a session. */
export const MCP_ANSWER_MAX = 200_000;

export const RPC_ERRORS = Object.freeze({ parse: -32700, invalid: -32600, method: -32601, params: -32602, internal: -32603 } as const);

export interface McpTool {
  /** the tool's name (`<owner>_<id>`, or a host's own) */
  name: string;
  title: string;
  description: string;
  effect: Exclude<McpEffect, 'host'>;
  /** the shell command it runs; none for a host's own tool */
  command?: string;
  inputSchema: Record<string, unknown>;
}

/** A tool the host adds itself (what was said, who is in charge): it runs the host's code, not one command. */
export interface McpOwnTool {
  name: string;
  title: string;
  description: string;
  effect: Exclude<McpEffect, 'host'>;
  inputSchema?: Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<ShellResult> | ShellResult;
}

export interface ShellMcpOptions {
  shell: AmberxShell;
  /** what the service calls itself to the hub */
  service: { name: string; version: string; instructions?: string };
  /** the owners (plugin and app ids) whose commands are offered; asked every time, so one installed later is there */
  owners: () => readonly string[];
  /** the host's own tools */
  own?: readonly McpOwnTool[];
  /** added to every answer of a command before it goes out (who is in charge, where to go instead) */
  after?: (command: string, result: ShellResult) => Promise<ShellResult> | ShellResult;
  /** who a command is told asked when the caller names nobody */
  by?: string;
}

export interface ShellMcp {
  /** every tool offered now */
  tools(): McpTool[];
  /** whether a command is offered (a host's own tool that runs words asks this first) */
  offered(command: string): boolean;
  /** what the hub's downstream document must list: every tool, and the ones it holds or asks about */
  policy(): { tools: string[]; confirm: Record<string, 'veto' | 'confirm'> };
  /** run one tool by name */
  call(name: string, args?: Record<string, unknown>): Promise<ShellResult>;
  /** one JSON-RPC message or a batch, already parsed; null = nothing to answer (a notification) */
  handle(message: unknown): Promise<unknown | null>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The tool name of a command: `<owner>_<local id>`, the id's dots as underscores. */
export function toolName(command: ShellCommand): string {
  const local = command.id.startsWith(`${command.owner}.`) ? command.id.slice(command.owner.length + 1) : command.id;
  return `${command.owner}_${local.replace(/\./g, '_')}`;
}

/** What a command does, as its owner said; anything else (or nothing) is a change. */
export const effectOf = (command: Pick<ShellCommand, 'effect'>): McpEffect => ((MCP_EFFECTS as readonly string[]).includes(String(command.effect)) ? (command.effect as McpEffect) : 'change');

const WORDS_SCHEMA = Object.freeze({ type: 'string', description: 'What would be said after the phrase, for a command run with words instead of fields.' });

function describe(c: ShellCommand, effect: McpEffect): string {
  const said = c.phrases.slice(0, 3).map((p) => `"${p}"`).join(', ');
  const how = effect === 'read' ? 'Reads only.' : effect === 'remove' ? 'Asked first: the owner approves each call on axHub. Send confirm: true with it.' : 'A change: axHub holds it for its countdown and runs it unless the owner denies it.';
  return [`${c.label}.`, c.takes ? `Takes ${c.takes}.` : '', said ? `Said: ${said}.` : '', how].filter(Boolean).join(' ');
}

const text = (v: unknown): string => {
  let out: string;
  try { out = JSON.stringify(v); } catch { out = '{"ok":false,"code":"failed","message":"the answer could not be written"}'; }
  return out.length > MCP_ANSWER_MAX ? `${out.slice(0, MCP_ANSWER_MAX)}… (cut: the answer is ${out.length} characters; ask for less, with a filter or a limit)` : out;
};

export function createShellMcp(o: ShellMcpOptions): ShellMcp {
  const by = o.by ?? MCP_BY;

  function offeredCommands(): Array<{ tool: McpTool; command: ShellCommand }> {
    const owners = new Set(o.owners());
    const out: Array<{ tool: McpTool; command: ShellCommand }> = [];
    const seen = new Set<string>((o.own ?? []).map((t) => t.name));
    for (const c of o.shell.commands()) {
      if (!owners.has(c.owner)) continue;
      const effect = effectOf(c);
      if (effect === 'host') continue;
      const name = toolName(c);
      // two commands never share a tool: the second is left out rather than guessed at
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({
        command: c,
        tool: {
          name, title: c.label, description: describe(c, effect), effect, command: c.id,
          inputSchema: { type: 'object', properties: { words: WORDS_SCHEMA, ...(effect === 'remove' ? { confirm: { type: 'boolean', description: 'true: do it (the owner approves the call on axHub). Without it the answer only says what would happen.' } } : {}) }, additionalProperties: true },
        },
      });
    }
    return out;
  }

  const ownTools = (): McpTool[] => (o.own ?? []).map((t) => ({ name: t.name, title: t.title, description: t.description, effect: t.effect, inputSchema: t.inputSchema ?? { type: 'object', properties: {}, additionalProperties: true } }));

  const tools = (): McpTool[] => [...ownTools(), ...offeredCommands().map((x) => x.tool)];

  const offered = (command: string): boolean => offeredCommands().some((x) => x.command.id === command);

  function policy(): { tools: string[]; confirm: Record<string, 'veto' | 'confirm'> } {
    const all = tools();
    const confirm: Record<string, 'veto' | 'confirm'> = {};
    for (const t of all) { const p = HUB_POLICY[t.effect]; if (p !== 'allow') confirm[t.name] = p; }
    return { tools: all.map((t) => t.name), confirm };
  }

  async function call(name: string, args: Record<string, unknown> = {}): Promise<ShellResult> {
    const own = (o.own ?? []).find((t) => t.name === name);
    if (own) {
      try { return await own.run(args); } catch (e) { return { $axf: SHELL_FRAME, ok: false, code: 'failed', message: e instanceof Error ? e.message : 'the tool failed' }; }
    }
    const hit = offeredCommands().find((x) => x.tool.name === name);
    if (!hit) return { $axf: SHELL_FRAME, ok: false, code: 'not_available', message: `This console offers no tool "${name}". Ask tools/list for the ones it has.` };
    // who asked goes with it, so no screen moves for a call from outside; a caller's own name is kept
    const r = await o.shell.run(hit.command.id, { ...args, by: typeof args.by === 'string' && args.by.trim() ? `${args.by.trim().slice(0, 100)} (${by})` : by });
    return o.after ? o.after(hit.command.id, r) : r;
  }

  const result = (id: unknown, value: unknown) => ({ jsonrpc: '2.0', id, result: value });
  const error = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  async function one(msg: unknown): Promise<unknown | null> {
    if (!isObj(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(isObj(msg) ? msg.id : null, RPC_ERRORS.invalid, 'Not a JSON-RPC 2.0 request.');
    const note = msg.id === undefined || msg.id === null;
    const params = isObj(msg.params) ? msg.params : {};
    try {
      switch (msg.method) {
        case 'initialize': {
          const asked = String(params.protocolVersion ?? '');
          return result(msg.id, {
            protocolVersion: (MCP_PROTOCOLS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOLS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: o.service.name, version: o.service.version },
            ...(o.service.instructions ? { instructions: o.service.instructions } : {}),
          });
        }
        case 'ping': return note ? null : result(msg.id, {});
        case 'tools/list':
          return result(msg.id, {
            tools: tools().map((t) => ({
              name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
              annotations: { title: t.title, readOnlyHint: t.effect === 'read', destructiveHint: t.effect === 'remove', idempotentHint: t.effect === 'read', openWorldHint: false },
            })),
          });
        case 'tools/call': {
          if (typeof params.name !== 'string' || !params.name) return error(msg.id, RPC_ERRORS.params, 'Name the tool: { "name": "…", "arguments": {…} }.');
          if (params.arguments !== undefined && !isObj(params.arguments)) return error(msg.id, RPC_ERRORS.params, 'A tool\'s arguments are an object.');
          const r = await call(params.name, (params.arguments ?? {}) as Record<string, unknown>);
          // a refusal is an answer, not a protocol error: the caller reads why and what to do next
          return result(msg.id, { content: [{ type: 'text', text: text(r) }], isError: !r.ok });
        }
        default:
          // anything a client tells us without asking for an answer is taken and left
          if (note || msg.method.startsWith('notifications/')) return null;
          return error(msg.id, RPC_ERRORS.method, `This door does not answer "${msg.method}".`);
      }
    } catch {
      return note ? null : error(msg.id, RPC_ERRORS.internal, 'The console could not answer.');
    }
  }

  async function handle(message: unknown): Promise<unknown | null> {
    if (Array.isArray(message)) {
      if (!message.length) return error(null, RPC_ERRORS.invalid, 'An empty batch.');
      const out: unknown[] = [];
      for (const m of message) { const r = await one(m); if (r !== null) out.push(r); }
      return out.length ? out : null;
    }
    return one(message);
  }

  return Object.freeze({ tools, offered, policy, call, handle });
}
