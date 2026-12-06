#!/usr/bin/env node
/**
 * Overlay menu CLI (overlay-menu@1): drives the drop-down menu of the phone overlay through the same routes as the
 * console screen, MCP and voice (/api/plugins/phone-connect/overlay-menu). Reaches the console at AXF_CONSOLE_URL
 * (default http://127.0.0.1:8080) with the console token in AXF_TOKEN.
 *
 *   axf overlay-menu status                              the menu's items with their live state
 *   axf overlay-menu open                                drop the menu down on the phone
 *   axf overlay-menu mute | unmute | toggle              the mic switch (Brett's microphone only)
 *   axf overlay-menu call-record start [--mode speaker-mic|open-samsung-recorder] | stop
 *   axf overlay-menu bg-video start [--camera back|front] [--quality 720p|1080p|4k] | stop
 *   axf overlay-menu bg-audio start | stop               the Audio Output Recorder, screen off
 *   axf overlay-menu capabilities                        what call record can and cannot record
 *   axf overlay-menu settings                            item order, call-record mode, camera, quality, mic track
 * Add --device <id> for one phone, --json for the raw answer. Also runs directly:
 *   node apps/console-web/plugins/phone-connect/overlay-menu.mjs status
 *
 * A recorder start that arrives from here is asked on the phone first (policy confirm); a stop and the mic switch are
 * not. The mic track of bg-audio is Brett's setting only: no flag here turns it on.
 */
import { pathToFileURL } from 'node:url';

export const cliWords = ['status', 'open', 'mute', 'unmute', 'toggle', 'call-record', 'bg-video', 'bg-audio', 'capabilities', 'settings', 'help'];

const BASE = '/api/plugins/phone-connect/overlay-menu';
const USAGE = 'axf overlay-menu status | open | mute | unmute | toggle | call-record start|stop | bg-video start|stop | bg-audio start|stop | capabilities | settings';

/** The overlay-menu@1 command names this CLI sends (framework/core/overlay-menu.mjs COMMANDS). */
export const COMMANDS = Object.freeze([
  'overlay.menu.open', 'overlay.mic.mute', 'overlay.mic.unmute', 'overlay.mic.toggle',
  'overlay.call-record.start', 'overlay.call-record.stop', 'overlay.bg-video.start', 'overlay.bg-video.stop',
  'overlay.bg-audio.start', 'overlay.bg-audio.stop',
]);
/** The optional arguments a start may carry, by recorder (each overrides its setting for that one recording). */
const START_ARGUMENTS = Object.freeze({
  'call-record': { mode: ['speaker-mic', 'open-samsung-recorder'] },
  'bg-video': { camera: ['back', 'front'], quality: ['720p', '1080p', '4k'] },
  'bg-audio': {},
});

export function parse(argv) {
  const flags = {}; const args = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2); const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) flags[k] = true; else { flags[k] = v; i++; }
    } else args.push(a);
  }
  return { flags, args };
}

/** argv → { method, path, body } (pure; the test checks it). Throws on a bad command line. */
export function request(argv) {
  const { flags, args } = parse(argv);
  const [word, verb] = args;
  const dev = typeof flags.device === 'string' ? { deviceId: flags.device } : {};
  const send = (command, extra = {}) => ({ method: 'POST', path: '/command', body: { command, ...(Object.keys(extra).length ? { arguments: extra } : {}), ...dev } });
  switch (word) {
    case 'status': return { method: 'GET', path: '' };
    case 'capabilities': return { method: 'GET', path: '/capabilities' };
    case 'settings': return { method: 'GET', path: '/settings' };
    case 'open': return send('overlay.menu.open');
    case 'mute': return send('overlay.mic.mute');
    case 'unmute': return send('overlay.mic.unmute');
    case 'toggle': return send('overlay.mic.toggle');
    case 'call-record': case 'bg-video': case 'bg-audio': {
      if (verb !== 'start' && verb !== 'stop') throw new Error(`axf overlay-menu ${word} start|stop`);
      if (flags.mic !== undefined || flags.micToo !== undefined || flags['mic-too'] !== undefined) throw new Error('the mic track is the "Record my mic too" setting in Phone Connect; no command can switch it');
      const extra = {};
      if (verb === 'start') {
        for (const [k, allowed] of Object.entries(START_ARGUMENTS[word])) {
          if (flags[k] === undefined) continue;
          if (!allowed.includes(flags[k])) throw new Error(`--${k} is one of ${allowed.join(', ')}`);
          extra[k] = flags[k];
        }
      }
      return send(`overlay.${word}.${verb}`, extra);
    }
    default: throw new Error(USAGE);
  }
}

const itemLine = (it) => `${String(it.label || it.id).padEnd(18)} ${it.state || 'off'}${it.reason ? ` (${it.reasonLabel || it.reason})` : ''}${it.since ? `  since ${it.since}` : ''}${it.file ? `  ${it.file}` : ''}`;

/** The answer in plain lines. */
export function say(r) {
  if (r.error) return `✗ ${r.error.code}: ${r.error.message}`;
  if (Array.isArray(r.items)) {
    const phone = r.phone ? `phone: ${r.phone.online === false ? 'offline' : r.phone.presence || 'online'}\n` : '';
    return `${phone}${r.items.map(itemLine).join('\n') || 'no items'}`;
  }
  if (r.command && typeof r.command === 'object') return `${r.command.command || 'command'} ${r.command.id || ''}: ${r.command.status || 'queued'}`.replace(/\s+:/, ':');
  if (typeof r.command === 'string') return `${r.command}: ${r.status || (r.queued ? 'queued' : 'sent')}${r.message ? ` (${r.message})` : ''}`;
  return JSON.stringify(r, null, 2);
}

export async function main(argv) {
  const { flags, args } = parse(argv);
  if (!args[0] || args[0] === 'help') { console.log(`${USAGE} (see apps/console-web/plugins/phone-connect/overlay-menu.mjs)`); return 0; }
  let req;
  try { req = request(argv); } catch (e) { console.error(e.message); return 2; }
  const base = (process.env.AXF_CONSOLE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
  const tok = process.env.AXF_TOKEN || '';
  let r;
  try {
    const res = await fetch(`${base}${BASE}${req.path}`, {
      method: req.method, redirect: 'error',
      headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json', 'x-axf-via': 'cli', 'x-axf-session': process.env.AXF_SESSION || process.env.AXF_BUILD_ID || 'cli' },
      ...(req.body ? { body: JSON.stringify(req.body) } : {}),
    });
    r = await res.json().catch(() => ({ error: { code: 'unexpected', message: `the console answered ${res.status}` } }));
    if (!res.ok && !r?.error) r = { error: { code: r?.detail?.code || 'unexpected', message: r?.detail?.message || (typeof r?.detail === 'string' ? r.detail : `the console answered ${res.status}`) } };
  } catch (e) {
    r = { error: { code: 'unavailable', message: `can't reach the console at ${base} (${e.message})` } };
  }
  console.log(flags.json ? JSON.stringify(r, null, 2) : say(r));
  return r.error ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(await main(process.argv.slice(2)));
