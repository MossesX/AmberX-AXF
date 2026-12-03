#!/usr/bin/env node
// Start the Android Builder MCP server on stdio.
//
//   AXF_ANDROID_URL       server address (default http://127.0.0.1:4780)
//   AXF_ANDROID_TOKEN     API token
//   AXF_ANDROID_PROJECT   project used when a tool call names none
//   AXF_ANDROID_MCP_NO_DESTRUCTIVE=1   leave destructive actions out of the tool list
//   AXF_ANDROID_MCP_WATCH=<seconds>    poll the registry and announce tool list changes
//   AXF_ANDROID_TIMEOUT=<seconds>      per request (default 1800: builds are slow)

import { createClient, BuilderError } from '../cli/client.mjs';
import { serveStdio } from './server.mjs';

const env = process.env;
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i === -1) return undefined;
  return args[i].includes('=') ? args[i].slice(args[i].indexOf('=') + 1) : args[i + 1];
};
const log = (...parts) => process.stderr.write(`[android-builder-mcp] ${parts.map((p) => (p instanceof Error ? p.message : String(p))).join(' ')}\n`);
const seconds = (text, fallback) => {
  const n = Number(text);
  return text !== undefined && text !== '' && Number.isFinite(n) && n >= 0 ? n * 1000 : fallback;
};

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write('axf-android-mcp [--url <url>] [--project <id>] [--no-destructive] [--watch <seconds>]\nMCP server (stdio) for the Android Builder. The token comes from AXF_ANDROID_TOKEN.\n');
} else {
  try {
    const client = createClient({
      url: flag('url') ?? env.AXF_ANDROID_URL ?? (env.AB_PORT ? `http://${env.AB_HOST || '127.0.0.1'}:${env.AB_PORT}` : undefined),
      token: env.AXF_ANDROID_TOKEN,
      timeoutMs: seconds(env.AXF_ANDROID_TIMEOUT, 30 * 60_000),
      userAgent: 'axf-android-mcp/1.0.0',
    });
    log(`serving ${client.baseUrl}`);
    await serveStdio({
      client,
      projectId: flag('project') ?? env.AXF_ANDROID_PROJECT ?? undefined,
      allowDestructive: !(args.includes('--no-destructive') || /^(1|true|yes)$/i.test(env.AXF_ANDROID_MCP_NO_DESTRUCTIVE ?? '')),
      watchMs: seconds(flag('watch') ?? env.AXF_ANDROID_MCP_WATCH, 0),
      log,
    });
  } catch (e) {
    log(e instanceof BuilderError ? e.message : e);
    process.exitCode = 1;
  }
}
