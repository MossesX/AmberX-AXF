/**
 * Voice control, the console side (Phone Connect 2.0). The server keeps the list (server/voice.py): every command the
 * AmberX shell and its apps registered through axf.phone@1, each with the phrase that runs it from the phone. Here:
 *   - each registered command is a loaded item with an address (a row, id `voice/<site>/<id>`), so Ctrl+K, console_open,
 *     console_show and a spoken phrase find it by its title, its phrases and its site;
 *   - `phone.voice` with no phrase (or "what can I say") says how many commands can be said and a few to try;
 *     `phone.voice:<phrase>` runs the phrase like Ctrl+K, as before (the phone's own phrases reach it when no
 *     registered command fits, see service.voice_in).
 * Nothing is kept in the browser: the list is read from the plugin's status each time it is needed.
 * Approve / deny are never voice commands (the server refuses to register one) and never console actions.
 */
import { formatAddress, type AxfRuntime } from '@console/axf/core';
import { addLoadedSource, consoleSearch, type LoadedItem } from '@console/control/search';
import { executeControl } from '@console/control/executor';
import { phone, type Site } from './client';

/** One command that can be said on the phone (server/voice.py `_view`). */
export interface VoiceCommand {
  key: string; site: string; siteTitle: string; id: string; title: string; say: string; phrases: string[];
  effect: 'read' | 'navigate' | 'write' | 'destructive'; open: string; takes: '' | 'text'; confirm: boolean;
}
/** What status carries: how many commands, from which sites, the list (the first ones; `more` = how many it left out). */
export interface VoiceState {
  on: boolean; commands: number; more: number; examples: string[]; help: string;
  sites: { id: string; title: string; by: string; commands: number }[]; list: VoiceCommand[];
}

const TITLE = 'Phone voice';
const REFRESH_MS = 60000;
/** The phrases that ask for the list instead of running something. */
export const HELP_PHRASE = /^(what can i say|what can you do|voice commands|commands|help)?$/i;
/** The address of a registered command's loaded item. */
export const voiceAddress = (c: Pick<VoiceCommand, 'site' | 'id'>): string => formatAddress([{ kind: 'row', id: `voice/${c.site}/${c.id}` }]);

/** The line `phone.voice` answers with no phrase: how many, where from, a few to try. */
export function voiceSummary(v: VoiceState | undefined): string {
  if (!v) return 'No answer from Phone Connect';
  if (!v.on) return 'Voice is switched off in Settings → Plugins → Phone Connect → Features';
  if (!v.commands) return 'Nothing has registered voice commands yet. Any console screen or action can still be said on the phone.';
  const from = v.sites.map((s) => `${s.title} (${s.commands})`).join(', ');
  return `${v.commands} voice command${v.commands === 1 ? '' : 's'} from ${from}. Try: ${v.examples.map((e) => `"${e}"`).join(', ')}.`;
}

/** Where a command with `open` opens: its site at that address (free text left empty). '' = the site has not said where it lives. */
export function voiceUrl(c: VoiceCommand, sites: Site[]): string {
  const base = sites.find((s) => s.id === c.site)?.origin ?? '';
  return base && c.open ? `${base}/?axf-open=${encodeURIComponent(c.open.replace('{text}', '')).replace(/%3A/gi, ':').replace(/%2F/gi, '/').replace(/%3D/gi, '=')}` : '';
}

export function registerVoice(rt: AxfRuntime): void {
  const say = (text: string, kind: 'success' | 'info' | 'warning' = 'info') => rt.toast(text, kind, TITLE);
  let voice: VoiceState | undefined;
  let sites: Site[] = [];
  const refresh = async () => {
    const s = await phone<{ voice?: VoiceState; sites?: Site[] }>('status');
    if (!s.error) { voice = s.voice; sites = s.sites ?? []; }
    return s;
  };
  void refresh().catch(() => undefined);
  setInterval(() => { if (document.visibilityState === 'visible') void refresh().catch(() => undefined); }, REFRESH_MS);

  /** Run one registered command from the console: a page opens on the phone; a server command is said there. */
  const run = async (c: VoiceCommand) => {
    const url = voiceUrl(c, sites);
    if (!c.open) { say(`${c.title} (${c.siteTitle}): say "${c.say}" on your phone`); return; }
    if (!url) { say(`${c.siteTitle} is not available: it has not said where it lives`, 'warning'); return; }
    const r = await phone('open', { url });
    say(r.error ? r.error.message : `${c.title}: opening on your phone`, r.error ? 'warning' : 'success');
  };

  addLoadedSource('phone-connect-voice', (): LoadedItem[] => (voice?.on ? voice.list : []).map((c) => ({
    address: voiceAddress(c), kind: 'row', label: c.title, detail: `Say "${c.say}" · ${c.siteTitle}`, icon: 'mic',
    keywords: ['voice', 'say', 'phone', c.site, c.siteTitle, c.id, ...c.phrases],
    open: () => run(c),
  })));

  // phone.voice — no phrase (or "what can I say"): what can be said on the phone. phone.voice:<phrase>: the phrase run
  // like Ctrl+K: the best match opens (screens, tabs, rows, a registered voice command) or runs (console actions).
  rt.actions.register('phone.voice', async (args) => {
    const q = args.join(':').trim();
    if (HELP_PHRASE.test(q)) {
      const s = await refresh().catch(() => undefined);
      say(s?.error ? s.error.message : voiceSummary(voice), voice?.on && voice.commands ? 'success' : 'info');
      return;
    }
    const hit = consoleSearch(rt, { q, limit: 1 })[0];
    if (!hit) { say(`Nothing matches "${q}"`, 'warning'); return; }
    if (hit.kind === 'function') { rt.dispatch(hit.value ? `${hit.address.replace(/^function:/, '')}:${hit.value}` : hit.address.replace(/^function:/, '')); return; }
    const r = await executeControl(rt, { verb: 'open', address: hit.address });
    say(r.ok ? `Opened ${hit.label}` : `Couldn't open ${hit.label}`, r.ok ? 'success' : 'warning');
  }, { label: 'Phone voice: what can I say, or run a phrase (phone.voice[:<phrase>])', params: true });
}
