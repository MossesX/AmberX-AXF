/**
 * headless-context@1 — what a headless Claude Code run took in, as the session meter (deploy/claude-meter.mjs) records it:
 * what the stream's init event says actually loaded (`loadedFrom`), the start tokens of a run (`startOf`, the context of
 * its first request) and a warning line when a run starts above the warning level (`startWarning`).
 *
 * Pure: no file or process access.
 */
export const FRAME = 'headless-context@1';

/** Defaults. */
export const DEFAULTS = Object.freeze({
  startTokenWarn: 25000,                   // a run that starts above this gets a warning on its meter
});

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The settings, cleaned: `headless.startTokenWarn` (or `startTokenWarn`) over the default. */
export function policyOf(values = {}) {
  const raw = values['headless.startTokenWarn'] !== undefined ? values['headless.startTokenWarn'] : values.startTokenWarn;
  const n = Number(raw);
  return { startTokenWarn: Number.isFinite(n) && n >= 1000 && n <= 500000 ? Math.round(n) : DEFAULTS.startTokenWarn };
}

/** What the stream's `system/init` event says the run actually loaded. */
export function loadedFrom(init) {
  const e = isObj(init) ? init : {};
  const names = (a) => (Array.isArray(a) ? a.map((x) => (isObj(x) ? x.name : x)).filter((x) => typeof x === 'string') : []);
  const tools = names(e.tools);
  const mcp = Array.isArray(e.mcp_servers) ? e.mcp_servers.map((m) => (isObj(m) ? `${m.name}${m.status && m.status !== 'connected' ? ` (${m.status})` : ''}` : String(m))) : [];
  return {
    model: typeof e.model === 'string' ? e.model : '',
    tools: tools.length, mcpTools: tools.filter((t) => t.startsWith('mcp__')).length, mcp,
    slashCommands: names(e.slash_commands).length, skills: names(e.skills).length, agents: names(e.agents).length,
    plugins: names(e.plugins).length, memory: names(e.memory_paths ?? e.memory_files).length,
  };
}

/** The start of a run: the whole context of its first request (input + cache read + cache write). */
export function startOf(usage) {
  const u = isObj(usage) ? usage : {};
  const input = u.input_tokens ?? 0; const read = u.cache_read_input_tokens ?? 0; const write = u.cache_creation_input_tokens ?? 0;
  return { tokens: input + read + write, input, cacheRead: read, cacheWrite: write };
}

/** A line for a meter / log when a run started above the warning level. */
export const startWarning = (tokens, policy = policyOf()) => (tokens > policy.startTokenWarn ? `started with ${tokens} tokens of context, over the ${policy.startTokenWarn} warning level` : '');
