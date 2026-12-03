// MCP server for the Android Builder.
//
// Tools are not written here: each action in the server's registry becomes one
// tool, with an input schema generated from the action's declared params. The
// list is re-read from the registry, so installing a builder plugin adds its
// tools with no change to this file. Projects are exposed as resources.
//
// The protocol layer (JSON-RPC 2.0 over newline-delimited stdio) is implemented
// directly so the module has no dependencies and can be peeled off with the
// builder.

import { createInterface } from 'node:readline';
import { BuilderError } from '../cli/client.mjs';
import { actionToTool, toolNames } from './schema.mjs';

export const SERVER_INFO = Object.freeze({ name: 'android-builder', title: 'Android Builder', version: '1.0.0' });
export const PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05']);
export const RESOURCE_SCHEME = 'android-builder';

export const URI = Object.freeze({
  actions: `${RESOURCE_SCHEME}://actions`,
  projects: `${RESOURCE_SCHEME}://projects`,
  project: (id) => `${RESOURCE_SCHEME}://projects/${encodeURIComponent(id)}`,
  projectTemplate: `${RESOURCE_SCHEME}://projects/{projectId}`,
});

const RPC = Object.freeze({ parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603, resourceNotFound: -32002 });

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const jsonText = (value) => JSON.stringify(value === undefined ? null : value, null, 2);

const INSTRUCTIONS = [
  'Build Android apps with the Android Builder. Every tool is an action of the builder: wizard steps, shell and settings edits, editor actions, AI edits, rolls, generate and build.',
  `Read ${URI.projects} to see the user's projects and ${URI.projectTemplate} for a project document; ${URI.actions} is the full action catalogue.`,
  'Most tools take a projectId. Create a project first if there is none. Tools marked destructive need the user\'s confirmation.',
].join(' ');

/**
 * @param {object} options
 * @param {ReturnType<import('../cli/client.mjs').createClient>} options.client
 * @param {string} [options.projectId] project used when a call names none
 * @param {boolean} [options.allowDestructive] false hides destructive actions entirely
 * @param {number} [options.cacheMs] how long a fetched catalogue is reused
 * @param {(notification: object) => void} [options.notify] sends a server → client notification
 * @param {(...args: unknown[]) => void} [options.log] diagnostics (never stdout)
 */
export function createMcpServer({ client, projectId: defaultProject, allowDestructive = true, cacheMs = 2000, notify = () => {}, log = () => {}, now = Date.now } = {}) {
  if (!client) throw new Error('createMcpServer needs a client');

  let catalogue = null; // { at, signature, byTool: Map<name, action>, tools: [] }
  let listedSignature = null; // what the client last saw from tools/list
  let initialized = false;

  async function loadCatalogue({ fresh = false } = {}) {
    if (!fresh && catalogue && now() - catalogue.at < cacheMs) return catalogue;
    const actions = (await client.listActions()).filter((a) => allowDestructive || !a.destructive);
    const names = toolNames(actions.map((a) => a.id));
    const byTool = new Map();
    const tools = actions.map((action) => {
      const name = names.get(action.id);
      byTool.set(name, action);
      return actionToTool(action, name);
    });
    const signature = JSON.stringify(tools);
    catalogue = { at: now(), signature, byTool, tools, actions };
    if (initialized && listedSignature !== null && signature !== listedSignature) {
      listedSignature = signature; // one notification per change
      notify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }
    return catalogue;
  }

  const toolError = (error) => {
    const body = error instanceof BuilderError ? error.toJSON() : { code: 'internal_error', message: String(error?.message || error) };
    const detail = Array.isArray(body.errors) ? `\n${body.errors.slice(0, 20).map((e) => `- ${e?.path ? `${e.path}: ` : ''}${e?.message ?? JSON.stringify(e)}`).join('\n')}` : '';
    return { isError: true, content: [{ type: 'text', text: `${body.code}: ${body.message}${detail}` }], structuredContent: { error: body } };
  };

  async function callTool(params) {
    if (!isPlainObject(params) || typeof params.name !== 'string') throw new RpcError(RPC.invalidParams, 'tools/call needs a tool name');
    const args = params.arguments ?? {};
    if (!isPlainObject(args)) throw new RpcError(RPC.invalidParams, 'Tool arguments must be an object');

    let cat;
    try {
      cat = await loadCatalogue();
      if (!cat.byTool.has(params.name)) cat = await loadCatalogue({ fresh: true });
    } catch (e) {
      return toolError(e);
    }
    const action = cat.byTool.get(params.name);
    if (!action) throw new RpcError(RPC.invalidParams, `Unknown tool: ${params.name}`);

    // projectId is a real param for actions that declare it and request context for the rest.
    const declaresProject = action.params.some((p) => p.name === 'projectId');
    const { projectId: givenProject, ...rest } = args;
    const projectId = givenProject ?? defaultProject;
    if (projectId !== undefined && typeof projectId !== 'string') throw new RpcError(RPC.invalidParams, 'projectId must be text');
    const sent = declaresProject && projectId !== undefined ? { ...rest, projectId } : rest;

    try {
      const result = await client.runAction(action.id, sent, { projectId });
      const out = { content: [{ type: 'text', text: typeof result === 'string' ? result : result === null || result === undefined ? 'Done.' : jsonText(result) }] };
      if (isPlainObject(result)) out.structuredContent = result;
      return out;
    } catch (e) {
      log(`tool ${params.name} failed:`, e?.code || e?.message);
      return toolError(e);
    }
  }

  const upstream = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof BuilderError) {
        if (e.code === 'not_found') throw new RpcError(RPC.resourceNotFound, e.message, e.toJSON());
        throw new RpcError(RPC.internal, e.message, e.toJSON());
      }
      throw e;
    }
  };

  async function listResources() {
    const { projects } = await upstream(() => client.projects.list());
    return {
      resources: [
        { uri: URI.projects, name: 'projects', title: 'Projects', description: 'Every Android app project of this user, newest first.', mimeType: 'application/json' },
        { uri: URI.actions, name: 'actions', title: 'Action catalogue', description: 'Every action the builder can run, with params and voice phrases.', mimeType: 'application/json' },
        ...projects.map((p) => ({
          uri: URI.project(p.id),
          name: `project-${p.id}`,
          title: p.name ?? p.id,
          description: [`Project document for "${p.name ?? p.id}"`, p.boilerplate && `boilerplate ${p.boilerplate}`, p.template && `template ${p.template}`, Number.isInteger(p.featureCount) && `${p.featureCount} features`].filter(Boolean).join(', '),
          mimeType: 'application/json',
          ...(typeof p.updatedAt === 'string' ? { annotations: { lastModified: p.updatedAt } } : {}),
        })),
      ],
    };
  }

  async function readResource(params) {
    const uri = params?.uri;
    if (typeof uri !== 'string') throw new RpcError(RPC.invalidParams, 'resources/read needs a uri');
    const contents = (value) => ({ contents: [{ uri, mimeType: 'application/json', text: jsonText(value) }] });
    if (uri === URI.projects) return contents(await upstream(() => client.projects.list()));
    if (uri === URI.actions) return contents((await upstream(() => loadCatalogue({ fresh: true }))).actions);
    const m = new RegExp(`^${RESOURCE_SCHEME}://projects/([^/?#]+)$`).exec(uri);
    if (m) {
      let id;
      try {
        id = decodeURIComponent(m[1]);
      } catch {
        throw new RpcError(RPC.invalidParams, `Not a valid resource uri: ${uri}`);
      }
      return contents(await upstream(() => client.projects.get(id)));
    }
    throw new RpcError(RPC.resourceNotFound, `Resource not found: ${uri}`, { uri });
  }

  const methods = {
    initialize(params) {
      const asked = params?.protocolVersion;
      initialized = true;
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: true }, resources: {} },
        serverInfo: { ...SERVER_INFO },
        instructions: INSTRUCTIONS,
      };
    },
    ping: () => ({}),
    async 'tools/list'() {
      const cat = await upstream(() => loadCatalogue({ fresh: true }));
      listedSignature = cat.signature;
      return { tools: cat.tools };
    },
    'tools/call': callTool,
    'resources/list': listResources,
    'resources/templates/list': () => ({
      resourceTemplates: [{ uriTemplate: URI.projectTemplate, name: 'project', title: 'Project document', description: 'The full document of one project: boilerplate, template, features, shell, settings, theme, overrides.', mimeType: 'application/json' }],
    }),
    'resources/read': readResource,
  };

  async function handleOne(message) {
    if (!isPlainObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      // A response to something we never asked, or junk: answer only if it carries an id and a method was expected.
      if (isPlainObject(message) && message.method === undefined && ('result' in message || 'error' in message)) return undefined;
      return { jsonrpc: '2.0', id: isPlainObject(message) && (typeof message.id === 'string' || typeof message.id === 'number') ? message.id : null, error: { code: RPC.invalidRequest, message: 'Not a JSON-RPC 2.0 request' } };
    }
    const isNotification = !('id' in message);
    const handler = Object.hasOwn(methods, message.method) ? methods[message.method] : undefined;
    if (isNotification) {
      // notifications/initialized, notifications/cancelled, ...: nothing to answer.
      return undefined;
    }
    if (!handler) return { jsonrpc: '2.0', id: message.id, error: { code: RPC.methodNotFound, message: `Method not found: ${message.method}` } };
    try {
      return { jsonrpc: '2.0', id: message.id, result: await handler(message.params) };
    } catch (e) {
      if (e instanceof RpcError) return { jsonrpc: '2.0', id: message.id, error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } };
      log(`${message.method} failed:`, e);
      return { jsonrpc: '2.0', id: message.id, error: { code: RPC.internal, message: 'Internal error' } };
    }
  }

  return {
    /** Handle one parsed JSON-RPC message (or a batch). Resolves the response, or undefined when none is due. */
    async handle(message) {
      if (Array.isArray(message)) {
        if (message.length === 0) return { jsonrpc: '2.0', id: null, error: { code: RPC.invalidRequest, message: 'Empty batch' } };
        const answers = (await Promise.all(message.map(handleOne))).filter(Boolean);
        return answers.length ? answers : undefined;
      }
      return handleOne(message);
    },
    /** Handle one line of text from the transport. */
    async handleLine(line) {
      const text = line.trim();
      if (text === '') return undefined;
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return { jsonrpc: '2.0', id: null, error: { code: RPC.parse, message: 'Parse error' } };
      }
      return this.handle(message);
    },
    /** Re-read the registry now; emits tools/list_changed if it differs from what the client has. */
    refresh: () => loadCatalogue({ fresh: true }),
  };
}

/**
 * Serve MCP over stdio (one JSON message per line). Resolves when the input
 * closes and every request in flight has been answered.
 */
export function serveStdio({ input = process.stdin, output = process.stdout, watchMs = 0, ...options } = {}) {
  const write = (message) => output.write(`${JSON.stringify(message)}\n`);
  const server = createMcpServer({ ...options, notify: write });
  const pending = new Set();
  const watcher = watchMs > 0 ? setInterval(() => server.refresh().catch(() => {}), watchMs) : null;
  watcher?.unref?.();
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', (line) => {
    const job = server.handleLine(line).then((answer) => {
      if (answer !== undefined) write(answer);
    }).catch((e) => options.log?.('unhandled:', e)).finally(() => pending.delete(job));
    pending.add(job);
  });
  return new Promise((resolve) => {
    lines.on('close', async () => {
      if (watcher) clearInterval(watcher);
      await Promise.allSettled([...pending]);
      resolve();
    });
  });
}
