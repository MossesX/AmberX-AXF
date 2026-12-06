/**
 * console-control@1 voice intents (spec/CONSOLE-CONTROL.md → Transports → Voice; build full-api-and-voice-control,
 * Nov 13 2026). One spoken phrase → one console-control command, or a command whose target is still words
 * (`find`: resolved by a search, best hit first). Pure, so the console (src/actions/voice-control.ts), the console server
 * (server/console_control.py `voice_intent`, the Python twin) and AmberX map a phrase the same way.
 * Fixture: spec/fixtures/console-control-voice.json. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 *
 *   "scroll down" · "scroll up a bit" · "page down" · "go to the top" / "scroll to the bottom"
 *   "open plugins settings" · "open the pipeline tab" · "go to plan studio" · "show me <x>"
 *   "find <words>" · "search for <words>"
 *   "show step 3 of <build>" · "step three of <build>"
 *   "disable plugin <y>" · "turn off the <y> plugin" · "turn the <y> plugin off" · "enable <y> plugin"
 *   "press <button>" · "click <button>" · "tap <button>"
 *   "press <button> on the <x> toolbar" · "what's on the <x> toolbar" · "list the <x> toolbar" (page-toolbar@1)
 *   "set <setting> to <value>" · "turn <setting> on|off"
 *   "lock the console to the axHub skin" · "unlock the console from the axHub skin" (Settings → Appearance →
 *   Get my skin only from axHub)
 *   "override the axHub skin" · "stop overriding the axHub skin" (the Override switch under it)
 */

export const VOICE_FRAME = 'console-control-voice@1';
/** The words the skin lock phrases search for: the setting's label. */
export const HUB_SKIN_SETTING = 'get my skin only from axhub';
/** The words the override phrases search for: the Override switch's label (under the axHub-only switch). */
export const HUB_SKIN_OVERRIDE_SETTING = 'override axhub';
/** The console's saved place (apps/console-web/src/place/placeApi.ts): pressing it puts the place back. */
export const PLACE_ADDRESS = 'panel:console-place';
/** "put me back", "back to where I was", "restore my place", "where was I" */
export const PLACE_RESTORE_RE = /^(?:put me back(?: where i was)?|(?:take me |go |get me )?back to where i (?:was|left off)|restore (?:my |the )?(?:place|position|spot)|where was i)$/;

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
const AMOUNTS = { 'a bit': 0.25, 'a little': 0.25, 'a little bit': 0.25, 'a lot': 2, 'a page': 1, 'one page': 1, 'half a page': 0.5 };

/** Lower case, no punctuation, no politeness, single spaces. */
export function cleanPhrase(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ') // a dot, except a decimal point
    .replace(/[“”"'’,!?;:]+/g, ' ')
    .replace(/^\s*(hey |ok |okay )?(amber|amberx)\b[\s,]*/, ' ')
    .replace(/\b(please|can you|could you|would you|for me|now)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "what can I press here", "what's on screen": the UI driver's snapshot. */
export const UI_ELEMENTS_RE = /^(?:what can i (?:press|click|tap|do|touch)(?: here| on (?:this|the) screen)?|what(?: s| is) on (?:the |this )?screen)$/;

const strip = (s) => s.replace(/^(the|a|an|my)\s+/, '').replace(/\s+(screen|page|view)$/, '').trim();
const num = (w) => (/^\d+$/.test(w) ? Number(w) : NUMBERS[w] ?? null);

/**
 * A phrase → an intent, or null when it is not a console command.
 * Intent: { verb, address?, find?: { q, kinds }, step?: number, value?, scroll?, query? }. `find` = resolve the address
 * by searching these words (kinds narrow it); `step` = then append `/step:s<n>` (a build's step).
 */
export function voiceIntent(text) {
  const p = cleanPhrase(text);
  if (!p) return null;
  let m;

  // the saved place: before the "go to …" rules, so "go back to where I was" is not taken for a screen name
  if (PLACE_RESTORE_RE.test(p)) return { verb: 'press', address: PLACE_ADDRESS };

  // scrolling
  if ((m = /^(?:scroll|go|jump)(?: all the way)?(?: to)?(?: the)? (top|bottom|start|end)(?: of(?: the)? (?:page|list|screen))?$/.exec(p))) {
    return { verb: 'scroll', scroll: { dir: m[1] === 'top' || m[1] === 'start' ? 'top' : 'bottom' } };
  }
  if ((m = /^page (up|down)$/.exec(p))) return { verb: 'scroll', scroll: { dir: `page-${m[1]}` } };
  if ((m = /^scroll (up|down)(?: (a bit|a little bit|a little|a lot|a page|one page|half a page|(\d+|\w+) pages?))?$/.exec(p))) {
    const amount = m[2] ? AMOUNTS[m[2]] ?? (m[3] ? num(m[3]) : null) : null;
    return { verb: 'scroll', scroll: { dir: m[1], ...(amount ? { amount } : {}) } };
  }

  // search
  if ((m = /^(?:find|search for|search|look for|look up)\s+(.+)$/.exec(p))) return { verb: 'search', query: { q: strip(m[1]) } };

  // a build's step
  if ((m = /^(?:show (?:me )?|open |go to |focus (?:on )?)?(?:the )?(?:step (\w+)|(\w+) step) of (?:the )?(?:build )?(.+?)(?: build)?$/.exec(p))) {
    const n = num(m[1] ?? m[2] ?? '');
    if (n !== null) return { verb: 'focus', find: { q: strip(m[3]), kinds: ['row'] }, step: n, options: { expand: true } };
  }

  // plugins on / off
  if ((m = /^(enable|disable|turn on|turn off|switch on|switch off)(?: the)? (?:plugin (.+)|(.+?) plugin)$/.exec(p))) {
    const on = /enable|on/.test(m[1]);
    return { verb: on ? 'plugin.enable' : 'plugin.disable', find: { q: strip(m[2] ?? m[3]), kinds: ['plugin'] } };
  }
  if ((m = /^(?:turn|switch)(?: the)? (.+?) plugin (on|off)$/.exec(p))) return { verb: m[2] === 'on' ? 'plugin.enable' : 'plugin.disable', find: { q: strip(m[1]), kinds: ['plugin'] } };

  // the console's skin lock: Settings → Appearance → Get my skin only from axHub (`axf.lock.hubskin`)
  if ((m = /^(lock|unlock) (?:the |this )?console (?:to|from|on) (?:the )?axhub(?: skin| look)?(?: only)?$/.exec(p))) {
    return { verb: 'set', find: { q: HUB_SKIN_SETTING, kinds: ['setting'] }, value: m[1] === 'lock' };
  }
  // its Override switch (one or the other): "override the axHub skin" / "stop overriding the axHub skin"
  if ((m = /^(override|stop overriding|don't override|do not override) (?:the )?axhub(?: skin| look)?$/.exec(p))) {
    return { verb: 'set', find: { q: HUB_SKIN_OVERRIDE_SETTING, kinds: ['setting'] }, value: m[1] === 'override' };
  }

  // settings (a switch on screen that is not a registered setting is flipped by the UI driver instead: `driver`)
  if ((m = /^set (?:the )?(.+?) (?:to|at) (.+)$/.exec(p))) return { verb: 'set', find: { q: strip(m[1]), kinds: ['setting'] }, value: m[2].trim() };
  if ((m = /^(?:turn|switch) (?:the )?(.+?) (on|off)$/.exec(p))) return { verb: 'set', find: { q: strip(m[1]), kinds: ['setting'] }, value: m[2] === 'on', driver: { verb: 'toggle', query: { name: strip(m[1]) }, value: m[2] === 'on' } };
  if ((m = /^(?:turn|switch) (on|off) (?:the )?(.+)$/.exec(p))) return { verb: 'set', find: { q: strip(m[2]), kinds: ['setting'] }, value: m[1] === 'on', driver: { verb: 'toggle', query: { name: strip(m[2]) }, value: m[1] === 'on' } };

  // the UI driver (ui-driver@1): anything on screen by what it says
  if ((m = UI_ELEMENTS_RE.exec(p))) return { verb: 'driver', driver: { verb: 'elements' } };
  if ((m = /^(?:type|write|enter|put) (.+?) (?:into|in to|in|on) (?:the )?(.+?)(?: field| box)?$/.exec(p))) return { verb: 'driver', driver: { verb: 'type', query: { name: strip(m[2]) }, value: m[1].trim() } };
  if ((m = /^(?:pick|choose|select) (.+?) (?:in|from|for|on) (?:the )?(.+?)(?: menu| list| dropdown)?$/.exec(p))) return { verb: 'driver', driver: { verb: 'pick', query: { name: strip(m[2]) }, value: m[1].trim() } };
  if ((m = /^right[ -]?click(?: on)?(?: the)? (.+)$/.exec(p))) return { verb: 'driver', driver: { verb: 'open-menu', query: { name: strip(m[1]) }, menu: 'context' } };
  if ((m = /^(?:open|show(?: me)?)(?: the)? (?:menu (?:on|of|for) (?:the )?(.+)|(.+?) menu)$/.exec(p))) return { verb: 'driver', driver: { verb: 'open-menu', query: { name: strip(m[1] ?? m[2]) } } };

  // page toolbars (page-toolbar@1): a button named with its toolbar, and what a toolbar holds
  if ((m = /^(?:press|click|tap|hit|push)(?: on)?(?: the)? (.+?)(?: button)? (?:on|in|of)(?: the)? (.+?) toolbar$/.exec(p))) return { verb: 'press', find: { q: `${strip(m[2])} ${strip(m[1])}`, kinds: ['button'] }, toolbar: strip(m[2]), driver: { verb: 'click', query: { name: strip(m[1]), in: strip(m[2]) } } };
  if ((m = /^(?:what(?:'s| is) on|what does .+ hold on|list|show(?: me)?|read(?: me)?)(?: the)? (.+?) toolbar$/.exec(p))) return { verb: 'list', find: { q: strip(m[1]), kinds: ['toolbar'] } };

  // buttons and actions
  if ((m = /^(?:press|click|tap|hit|push)(?: on)?(?: the)? (.+?)(?: button)?$/.exec(p))) return { verb: 'press', find: { q: strip(m[1]), kinds: ['button', 'function'] }, driver: { verb: 'click', query: { name: strip(m[1]) } } };

  // screens, tabs, settings tabs
  if ((m = /^(?:open|go to|show(?: me)?|take me to|switch to)(?: the)? (.+?) settings?$/.exec(p))) return { verb: 'open', find: { q: strip(m[1]), kinds: ['tab', 'subtab'] }, within: 'view:settings' };
  if ((m = /^(?:open|go to|show(?: me)?|take me to|switch to)(?: the)? (.+?) tab$/.exec(p))) return { verb: 'open', find: { q: strip(m[1]), kinds: ['tab', 'subtab'] } };
  if (/^(?:open |go to |show(?: me)? |take me to )?(?:the )?settings$/.test(p)) return { verb: 'open', address: 'view:settings' };
  if ((m = /^(?:open|go to|show(?: me)?|take me to|switch to|bring up)(?: the)? (.+)$/.exec(p))) return { verb: 'open', find: { q: strip(m[1]), kinds: ['view', 'tab', 'subtab', 'plugin'] } };

  return null;
}

/** The address an intent ends at, once its words resolved to `hit` (a search hit's address), with the step appended. */
export function intentAddress(intent, hit) {
  const base = intent.address ?? hit ?? '';
  if (!base) return '';
  if (intent.step === undefined || intent.step === null) return base;
  return `${base}/step:s${intent.step}`;
}

/** The command an intent is, given the address its words resolved to (null for a search / scroll: none needed). */
export function intentCommand(intent, hit = null) {
  if (intent.verb === 'driver') return { verb: 'driver', driver: intent.driver };
  const cmd = { verb: intent.verb };
  if (intent.verb === 'search') cmd.query = intent.query;
  else if (intent.verb === 'scroll') cmd.scroll = intent.scroll;
  else cmd.address = intentAddress(intent, hit);
  if (intent.value !== undefined) cmd.value = intent.value;
  if (intent.options) cmd.options = intent.options;
  return cmd;
}

/** What to say back after the command ran (short, plain). */
export function voiceReply(intent, answer, label = '') {
  if (!answer || answer.ok === false) {
    const why = String(answer?.message ?? 'that did not work');
    if (answer?.code === 'confirmation_required') return `That deletes something. Say it again with confirm, or do it on screen.`;
    if (answer?.code === 'unavailable' && answer?.openUrl) return `No console is open. Open it and ask again.`;
    if (answer?.$axf === 'ui-driver@1' || intent.verb === 'driver') {
      const name = intent.driver?.query?.name ?? 'that';
      if (answer?.code === 'denied') return `That one is yours to press.`;
      if (answer?.code === 'not_found') return `I can't see ${name} on screen.${answer.nearest?.length ? ` Closest: ${answer.nearest.slice(0, 3).map((n) => n.name).join(', ')}.` : ''}`;
      if (answer?.code === 'ambiguous') return `There are ${answer.candidates?.length ?? 'several'} called ${name}. Say which: in the dialog, the toolbar, or the second one.`;
      if (answer?.code === 'validation' && answer.options?.length) return `Options are: ${answer.options.slice(0, 6).join(', ')}.`;
    }
    return `Couldn't: ${why}`;
  }
  const what = label || answer.address || '';
  switch (intent.verb) {
    case 'scroll': { const s = answer.scroll ?? answer.state?.scroll; return s ? (s.atBottom ? 'At the bottom.' : s.atTop ? 'At the top.' : `Scrolled, ${Math.round((s.fraction ?? 0) * 100)} percent down.`) : 'Scrolled.'; }
    case 'search': { const n = answer.hits?.length ?? 0; return n ? `${n} result${n === 1 ? '' : 's'}. Top: ${answer.hits[0].label}.` : 'Nothing found.'; }
    case 'open': return `Opened ${what}.`;
    case 'focus': return `Showing ${what}.`;
    case 'press': return answer.address === PLACE_ADDRESS || intent.address === PLACE_ADDRESS ? 'Back where you were.' : `Pressed ${what}.`;
    case 'list': { const n = answer.targets?.length ?? 0; return n ? `${n} item${n === 1 ? '' : 's'}: ${answer.targets.slice(0, 6).map((t) => t.label).join(', ')}.` : `Nothing on ${what || 'it'}.`; }
    case 'set': return `Set ${what} to ${typeof answer.value === 'boolean' ? (answer.value ? 'on' : 'off') : String(answer.value ?? intent.value)}.`;
    case 'driver': return driverReply(intent.driver ?? {}, answer);
    case 'plugin.enable': return `${what} is on.`;
    case 'plugin.disable': return `${what} is off.${answer.effects?.loses?.length ? ` ${answer.effects.loses.map((d) => d.name).join(', ')} lose${answer.effects.loses.length === 1 ? 's' : ''} a feature.` : ''}`;
    default: return 'Done.';
  }
}

/** What to say after a UI driver command (ui-driver@1) ran. */
export function driverReply(d, answer) {
  const name = answer.element?.name ?? d.query?.name ?? '';
  const ch = answer.changes ?? {};
  switch (d.verb) {
    case 'elements': { const n = answer.count ?? answer.elements?.elements?.length ?? 0; const names = (answer.elements?.elements ?? []).slice(0, 6).map((e) => e.text ?? e.label ?? e.ariaLabel).filter(Boolean); return n ? `${n} thing${n === 1 ? '' : 's'} you can press${names.length ? `, like ${names.join(', ')}` : ''}.` : 'Nothing to press here.'; }
    case 'click': return answer.awaiting === 'confirm-dialog' ? `${ch.dialogOpened} is asking. That one is yours to confirm.` : ch.dialogOpened ? `Clicked ${name}. ${ch.dialogOpened} opened.` : ch.screenChanged ? `Clicked ${name}. Now on ${ch.screen}.` : `Clicked ${name}.`;
    case 'type': return `Typed into ${name}.`;
    case 'toggle': { const on = ch.state?.checked ?? ch.state?.pressed ?? d.value; return answer.changed === false ? `${name} was already ${on === false ? 'off' : 'on'}.` : `Turned ${name} ${on === false ? 'off' : 'on'}.`; }
    case 'pick': return answer.changed === false ? `${name} was already set to that.` : `Picked ${d.value} in ${name}.`;
    case 'open-menu': return answer.menu?.items?.length ? `The menu has ${answer.menu.items.slice(0, 8).join(', ')}.` : `Opened the menu on ${name}.`;
    default: return 'Done.';
  }
}
