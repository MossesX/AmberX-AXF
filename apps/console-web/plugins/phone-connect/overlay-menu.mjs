#!/usr/bin/env node
/**
 * Overlay menu CLI (overlay-menu@1): drives the drop-down menu of the phone overlay through the same routes as the
 * console screen, MCP and voice (/api/plugins/phone-connect/overlay-menu). Reaches the console at AXF_CONSOLE_URL
 * (default http://127.0.0.1:8080) with the console token in AXF_TOKEN.
 *
 *   axf overlay-menu status                              the menu's items with their live state
 *   axf overlay-menu open                                drop the menu down on the phone
 *   axf overlay-menu mute | unmute | toggle              the mic switch (Brett's microphone only)
 *   axf overlay-menu call-record start [--mode both-sides|speaker-mic] | stop   both-sides = our own capture, no Cube/Samsung
 *   axf overlay-menu bg-video start [--camera back|front] [--quality 720p|1080p|4k] [--fps 24|30|60] [--bitrate auto|low|high] [--orientation auto|portrait|landscape] | stop
 *   axf overlay-menu bg-audio start | stop               the Audio Output Recorder, screen off
 *   axf overlay-menu notifications [--limit n]           the Notifications row at the top of the menu: how many are
 *                                                        not seen yet, then each one, newest first, Eastern time
 *   axf overlay-menu notifications seen [id …]           mark those (or all) seen: the badge count goes down
 *   axf overlay-menu notifications dismiss <id>          take one off the list
 *   axf overlay-menu notifications clear                 clear all (the ones still waiting for an answer stay)
 *   axf overlay-menu look                                the overlay's own settings (what holding the overlay opens):
 *                                                        look, colors, position, animations, behavior, each with its value
 *   axf overlay-menu look set <key> <value> [<key> <value> …]   change some, e.g. look set look.shape pill colors.background accent
 *   axf overlay-menu look reset [look|colors|position|animations|behavior]   Reset to default: one group, or everything
 *   axf overlay-menu look presets                        the presets: built-in looks and colour sets, and the saved ones
 *   axf overlay-menu look preset save <name> | apply <id> | delete <id>
 *   axf overlay-menu bubble show | hide                  bring the bubble back on the phone, or put it away
 *                                                        (no force-stop of the app needed)
 *   axf overlay-menu capabilities                        what call record can and cannot record
 *   axf overlay-menu settings                            item order, call-record mode, camera, quality, mic track
 * Add --device <id> for one phone, --json for the raw answer. Also runs directly:
 *   node apps/console-web/plugins/phone-connect/overlay-menu.mjs status
 *
 * A recorder start that arrives from here is asked on the phone first (policy confirm); a stop and the mic switch are
 * not. The mic track of bg-audio is Brett's setting only: no flag here turns it on. A notification's own buttons
 * (Approve, Deny, Kill it …) are Brett's tap only, on the phone or the console's Overlay menu screen: no line here
 * presses one.
 */
import { pathToFileURL } from 'node:url';

export const cliWords = ['status', 'open', 'mute', 'unmute', 'toggle', 'call-record', 'bg-video', 'bg-audio', 'notifications', 'look', 'bubble', 'capabilities', 'settings', 'help'];

const BASE = '/api/plugins/phone-connect/overlay-menu';
const USAGE = 'axf overlay-menu status | open | mute | unmute | toggle | call-record start|stop | bg-video start|stop | bg-audio start|stop | notifications [seen [id …] | dismiss <id> | clear] | look [set <key> <value> … | reset [group] | presets | preset save <name>|apply <id>|delete <id>] | bubble show|hide | capabilities | settings';

/** The overlay-menu@1 command names this CLI sends (framework/core/overlay-menu.mjs COMMANDS). */
export const COMMANDS = Object.freeze([
  'overlay.menu.open', 'overlay.mic.mute', 'overlay.mic.unmute', 'overlay.mic.toggle',
  'overlay.call-record.start', 'overlay.call-record.stop', 'overlay.bg-video.start', 'overlay.bg-video.stop',
  'overlay.bg-audio.start', 'overlay.bg-audio.stop',
]);
/** The optional arguments a start may carry, by recorder (each overrides its setting for that one recording). */
const START_ARGUMENTS = Object.freeze({
  'call-record': { mode: ['both-sides', 'speaker-mic'] },
  'bg-video': { camera: ['back', 'front'], quality: ['720p', '1080p', '4k'], fps: ['24', '30', '60'], bitrate: ['auto', 'low', 'high'], orientation: ['auto', 'portrait', 'landscape'] },
  'bg-audio': {},
});

const LOOK_USAGE = 'axf overlay-menu look [set <key> <value> … | reset [look|colors|position|animations|behavior] | presets | preset save <name> | preset apply <id> | preset delete <id>]';
const LOOK_GROUPS = ['look', 'colors', 'position', 'animations', 'behavior'];
/** A value as typed on the command line: true / false, a number, else the word itself. */
const typed = (v) => (v === 'true' ? true : v === 'false' ? false : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);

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
    case 'notifications': {
      const ids = args.slice(2);
      if (verb === undefined) {
        if (flags.limit !== undefined && !/^[1-9]\d{0,2}$/.test(String(flags.limit))) throw new Error('--limit is a number from 1 to 500');
        return { method: 'GET', path: `/notifications${flags.limit !== undefined ? `?limit=${flags.limit}` : ''}` };
      }
      if (verb === 'seen') return { method: 'POST', path: '/notifications/seen', body: ids.length ? { ids } : {} };
      if (verb === 'clear' && !ids.length) return { method: 'POST', path: '/notifications/clear', body: {} };
      if (verb === 'dismiss' && ids.length === 1) return { method: 'POST', path: `/notifications/${encodeURIComponent(ids[0])}/dismiss`, body: {} };
      throw new Error('axf overlay-menu notifications [seen [id …] | dismiss <id> | clear]');
    }
    case 'look': {
      const rest = args.slice(2);
      if (verb === undefined) return { method: 'GET', path: '/look' };
      if (verb === 'set') {
        if (!rest.length || rest.length % 2) throw new Error('axf overlay-menu look set <key> <value> [<key> <value> …], e.g. look set look.shape pill');
        const body = {};
        for (let i = 0; i < rest.length; i += 2) {
          if (!/^[A-Za-z][\w.]*\.[A-Za-z]\w*$/.test(rest[i])) throw new Error(`${rest[i]} is not a setting key: use group.name, e.g. look.shape, colors.background, behavior.haptics`);
          body[rest[i]] = typed(rest[i + 1]);
        }
        return { method: 'PUT', path: '/look', body };
      }
      if (verb === 'reset' && rest.length <= 1) {
        if (rest.length && !LOOK_GROUPS.includes(rest[0])) throw new Error(`a group is one of ${LOOK_GROUPS.join(', ')} (leave it out for everything)`);
        return { method: 'POST', path: '/look/reset', body: rest.length ? { group: rest[0] } : {} };
      }
      if (verb === 'presets' && !rest.length) return { method: 'GET', path: '/look/presets' };
      if (verb === 'preset') {
        const [what, ...name] = rest;
        if (what === 'save' && name.length) return { method: 'POST', path: '/look/presets', body: { name: name.join(' ') } };
        if ((what === 'apply' || what === 'delete') && name.length === 1) return { method: 'POST', path: `/look/presets/${encodeURIComponent(name[0])}/${what}`, body: {} };
      }
      throw new Error(LOOK_USAGE);
    }
    case 'bubble': {
      if ((verb !== 'show' && verb !== 'hide') || args.length > 2) throw new Error('axf overlay-menu bubble show|hide');
      return { method: 'PUT', path: '/bubble', body: { shown: verb === 'show' } };
    }
    case 'open': return send('overlay.menu.open');
    case 'mute': return send('overlay.mic.mute');
    case 'unmute': return send('overlay.mic.unmute');
    case 'toggle': return send('overlay.mic.toggle');
    case 'call-record': case 'bg-video': case 'bg-audio': {
      if (verb !== 'start' && verb !== 'stop') throw new Error(`axf overlay-menu ${word} start|stop`);
      if ([flags.mic, flags.micToo, flags['mic-too'], flags.recordMic, flags['record-mic']].some((v) => v !== undefined)) throw new Error('the mic track is a setting in Phone Connect ("Record my mic too", "Record the mic with the video"); no command can switch it');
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

/** The phone behind an answer: its presence, whether its drop-down is down, and what stops the menu from working. */
const phoneLine = (r) => {
  const p = r.phone;
  if (!p) return '';
  if (p.paired === false) return 'phone: not paired (pair the Phone Connect app in Settings → Plugins → Phone Connect)\n';
  const head = `phone: ${p.name ? `${p.name}, ` : ''}${p.online === false ? 'offline' : p.presence || 'online'}${r.open ? ', menu open' : ''}`;
  const why = p.capable === false ? '\n! this phone\'s Phone Connect app does not have the overlay menu yet: update the app on the phone (overlay commands are refused until then)'
    : r.reported === false ? '\n! the phone has not reported its overlay menu yet: what is on or off is not known' : '';
  return `${head}${why}\n`;
};

/** One notification: its time (Eastern), what it is, its one line; then what can be pressed, or what became of it. */
const noteLine = (n) => {
  const what = n.kind === 'veto' && n.open ? `veto, runs in ${n.secondsLeft ?? 0} s` : n.kind;
  const does = n.open ? (n.buttons || []).map((b) => b.label).join(' / ') : n.outcome;
  return `${n.seen ? ' ' : '•'} ${String(n.time || n.at || '').padEnd(20)} [${what}] ${n.line || n.title || ''}${does ? `  (${does})` : ''}  ${n.id}`;
};

/** One preset: the loaded one marked, its id, its name, what it covers. */
const presetLine = (loaded) => (p) => `${p.id === loaded ? '•' : ' '} ${String(p.id).padEnd(18)} ${p.label}${p.scope === 'colors' ? '  (colours only)' : ''}${p.builtin ? '' : '  (saved)'}`;

/** The answer in plain lines. */
export function say(r) {
  if (r.error) return `✗ ${r.error.code}: ${r.error.message}`;
  if (r.$axf === 'overlay-menu-notifications@1') {
    const did = r.cleared !== undefined ? `cleared ${r.cleared}${r.kept ? `, ${r.kept} still waiting for an answer` : ''}\n` : r.dismissed ? `dismissed ${r.dismissed}\n` : r.marked !== undefined ? `marked ${r.marked} seen\n` : '';
    const head = `Notifications: ${r.unseen ?? 0} not seen, ${r.count ?? 0} in all${r.waiting ? `, ${r.waiting} waiting for an answer` : ''}`;
    return `${did}${head}\n${(r.items || []).map(noteLine).join('\n') || 'none'}`;
  }
  if (r.$axf === 'overlay-bubble@1') return `bubble ${r.shown ? 'shown' : 'hidden'}: ${r.pushed?.sent ? 'sent to the phone' : `the phone picks it up when it connects${r.pushed?.why ? ` (${r.pushed.why})` : ''}`}`;
  if (r.$axf === 'overlay-look-presets@1') return (r.presets || []).map(presetLine(r.preset)).join('\n') || 'no presets';
  if (r.$axf === 'overlay-look@1') {
    const did = r.reset ? `reset ${r.reset === 'all' ? 'everything' : r.reset} to default\n` : r.applied ? `loaded preset ${r.applied}\n` : r.saved ? `saved preset ${r.saved}\n` : r.deleted ? `deleted preset ${r.deleted}\n` : '';
    const changed = new Set(r.changed || []);
    const lines = Object.values(r.catalog || {}).map((d) => `${changed.has(d.path) ? '•' : ' '} ${String(d.path).padEnd(28)} ${String(r.flat?.[d.key])}`);
    return `${did}Overlay settings${r.preset ? ` (preset ${r.preset})` : ''}: ${changed.size} changed from the default\n${lines.join('\n')}`;
  }
  if (r.$axf === 'overlay-menu-capabilities@1') {
    // what Record call can and cannot record, in the server's own words (never the item list: these are not states)
    const c = r.callRecord || {};
    const lines = [c.statement, c.records && `Records: ${c.records}`, c.cannot && `Does not record: ${c.cannot}`, ...(c.never || []).map((n) => `Never: ${n}`), r.screenOff, r.bgAudio?.note].filter(Boolean);
    return `${phoneLine(r)}Record call${c.mode ? ` (mode ${c.mode})` : ''}\n${lines.join('\n') || 'nothing said'}`;
  }
  if (Array.isArray(r.items)) {
    // a phone that has not reported its menu has no known states: say so instead of printing made-up "off" lines
    const unknown = !!r.phone && r.phone.paired !== false && r.reported === false;
    const items = unknown ? r.items.map((it) => `${String(it.name || it.label || it.id).padEnd(18)} not reported`) : r.items.map(itemLine);
    return `${phoneLine(r)}${items.join('\n') || 'no items'}`;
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
