/* axf-check@1 {"id":"ui-driver","command":"npx -y tsx framework/spec/check-ui-driver.mts","applies":["framework/core/engines/ui-driver*","framework/core/engines/console-control*","framework/core/engines/control-rules.mjs","framework/core/index.ts","framework/spec/CONSOLE-CONTROL.md","framework/spec/PORTING.md","framework/spec/fixtures/ui-driver.json","framework/spec/check-ui-driver.mts"],"rules":[{"text":"ui-driver@1 verbs are append-only, each with an effect and a control@1 permission; every match case and recorded result in framework/spec/fixtures/ui-driver.json is current.","pattern":"framework/core/engines/ui-driver*"},{"text":"Approve / deny, approval surfaces and owner-only controls are never drivable (every verb but find is refused); a destructive press needs its confirm token.","pattern":"framework/core/engines/ui-driver*"},{"text":"framework/spec/CONSOLE-CONTROL.md names every verb, tier and guard word.","pattern":"framework/spec/CONSOLE-CONTROL.md"}],"generates":[{"command":"npx -y tsx framework/spec/check-ui-driver.mts --write","outputs":["framework/spec/fixtures/ui-driver.json"]}]} */
/**
 * ui-driver@1 (core/engines/ui-driver.ts; build whole-console-drivable-by-voice, Nov 30 2026): the verbs (append-only, each
 * with an effect and a control@1 permission), name folding, every match case of the fixture against its hand-written
 * `expect` (tiers, layers, on screen, enabled, in / role / nth / ref, behind a modal dialog, verb fit, toggle / pick / menu /
 * scroll plans, find), the full recorded answers, and the rules that may never loosen: approve / deny, approval surfaces and
 * owner-only controls are refused for every verb but find, whatever the collector says and whatever confirm / nth / ref the
 * command carries; a destructive press needs its token. The spec doc names every verb, tier and guard word.
 *   npx -y tsx framework/spec/check-ui-driver.mts            # check
 *   npx -y tsx framework/spec/check-ui-driver.mts --write    # after changing the engine: record registry + results
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  UI_DRIVER_DESTRUCTIVE_WORDS, UI_DRIVER_FRAME, UI_DRIVER_GUARD_BUTTONS, UI_DRIVER_GUARD_SCOPES, UI_DRIVER_TIERS, UI_DRIVER_VERBS, UI_DRIVER_VERB_IDS,
  findUiElements, foldUiName, normalizeUiDriver, planUiDrive, scoreUiElement, uiDriverConfirmToken, uiDriverEffect, uiDriverErrors, uiDriverPermission, uiDriverRegistry, uiDriverRole,
  uiElementCan, uiElementDestructive, uiElementGuard, uiElementName, type UiDriverResult, type UiDriverVerb, type UiElement, type UiElementSnapshot,
} from '../core/engines/ui-driver';
import { CONSOLE_CONTROL_CODES } from '../core/engines/console-control';
import { CONTROL_PERMISSIONS } from '../core/engines/control-rules.mjs';

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const root = new URL('../../', import.meta.url);
const FIXTURE = new URL('framework/spec/fixtures/ui-driver.json', root);
const write = process.argv.includes('--write');

interface Case { name: string; snapshot: string; command: unknown; expect: Record<string, unknown> }
const fx = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { $doc: string; registry?: unknown; folds: { text: string; folded: string }[]; snapshots: Record<string, UiElementSnapshot>; cases: Case[]; results?: UiDriverResult[] };

/* ---- registry ---- */
eq(UI_DRIVER_VERB_IDS.slice(0, 7), ['find', 'click', 'type', 'toggle', 'pick', 'scroll', 'open-menu'], 'seven verbs, append-only');
for (const v of UI_DRIVER_VERB_IDS) {
  const spec = UI_DRIVER_VERBS[v];
  ok(['read', 'navigate', 'write'].includes(spec.effect) && spec.requires in CONTROL_PERMISSIONS, `${v}: effect ${spec.effect}, permission ${spec.requires} is a control@1 permission`);
  ok(spec.doc.length > 30 && spec.takes.length >= 1, `${v} documented`);
  eq(uiDriverEffect(v), spec.effect, `${v} effect`); eq(uiDriverPermission(v), spec.requires, `${v} permission`);
}
eq(uiDriverEffect('hover'), null, 'an unknown verb has no effect');
eq(uiDriverPermission('find'), 'control.console.read', 'find only reads');
eq(['click', 'type', 'toggle', 'pick'].map(uiDriverPermission), Array(4).fill('control.console.write'), 'the acting verbs write');
const tiers = Object.entries(UI_DRIVER_TIERS);
ok(tiers.every(([, s], i) => i === 0 || s <= tiers[i - 1]![1]), 'tiers are listed best first');
ok(UI_DRIVER_TIERS.ref > UI_DRIVER_TIERS.target && UI_DRIVER_TIERS.target > UI_DRIVER_TIERS.text && UI_DRIVER_TIERS.text > UI_DRIVER_TIERS.label && UI_DRIVER_TIERS.label > UI_DRIVER_TIERS.ariaLabel && UI_DRIVER_TIERS.ariaLabel > UI_DRIVER_TIERS.title && UI_DRIVER_TIERS.title > UI_DRIVER_TIERS.prefix && UI_DRIVER_TIERS.prefix > UI_DRIVER_TIERS.words, 'ref > target > text > label > aria-label > title > prefix > words');
ok(readFileSync(new URL('framework/core/index.ts', root), 'utf8').includes("export * from './engines/ui-driver';"), 'exported from framework/core');

/* ---- names ---- */
for (const f of fx.folds) eq(foldUiName(f.text), f.folded, `fold ${JSON.stringify(f.text)}`);
eq(foldUiName(undefined), '', 'a missing name folds to nothing');
eq([uiDriverRole('Field'), uiDriverRole('drop-down'), uiDriverRole('Tick box'), uiDriverRole('menu item'), uiDriverRole('menuitemcheckbox'), uiDriverRole('Search Box')], ['textbox', 'combobox', 'checkbox', 'menuitem', 'menuitemcheckbox', 'searchbox'], 'spoken roles fold to ARIA roles');
eq(uiElementName({ ref: 'x', role: 'button', ariaLabel: ' Close ', title: 'Close the dialog' }), 'Close', 'the display name: text, label, aria-label, title, placeholder');
eq(uiElementName({ ref: 'x', role: 'button', target: 'view:b/button:save' }), 'save', '… else the target id');
eq(uiElementName({ ref: 'x', role: 'button' }), 'x', '… else the ref');

/* ---- command errors ---- */
eq(uiDriverErrors({ verb: 'click', query: 'Save' }), [], 'a good click');
eq(uiDriverErrors({ verb: 'find' }), [], 'find without a query');
eq(uiDriverErrors({ verb: 'find', query: { role: 'button', in: 'dialog' } }), [], 'role and in alone narrow a find');
ok(uiDriverErrors({ verb: 'click', query: { role: 'button' } })[0]!.includes('query needs one of'), 'role alone does not name what to click');
eq(uiDriverErrors('click save'), ['command must be an object'], 'not an object');
ok(uiDriverErrors({ $axf: 'console-control@1', verb: 'find' })[0]!.includes('$axf'), 'wrong frame');
ok(uiDriverErrors({ verb: 'click', query: '…' })[0]!.includes('names nothing'), 'a query of punctuation names nothing');
ok(uiDriverErrors({ verb: 'click', query: { target: 'step:s3/row:abc' } })[0]!.startsWith('query.target:'), 'a bad target address is a command error');
const many = uiDriverErrors({ verb: 'find', query: { name: 'x', nth: 0, near: 'y' }, value: 1, scroll: { dir: 'up' }, options: { limit: 99, clear: true }, by: 1 });
ok(['query: no field near', 'query.nth', 'does not take value', 'does not take scroll', 'options.limit', 'no field clear', 'by must be text'].every((w) => many.some((e) => e.includes(w))), `every problem named: ${many.join(' | ')}`);
ok(uiDriverErrors({ verb: 'scroll', query: 'x', scroll: { dir: 'sideways', amount: -1, to: 'x' } }).length === 3, 'every scroll problem named');
ok(uiDriverErrors({ verb: 'open-menu', query: 'x', options: { menu: 'hover' } })[0]!.includes('options.menu'), 'a bad menu');
eq(normalizeUiDriver({ verb: 'click', query: ' Save ', by: ' amberx ', reason: ' ' }), { $axf: UI_DRIVER_FRAME, verb: 'click', query: { name: 'Save' }, by: 'amberx' }, 'normalize: text is a name, trimmed by, blank reason dropped');
eq(normalizeUiDriver({ verb: 'click', query: 'BUTTON:Save' }).query, { target: 'button:Save' }, 'normalize: text that parses as an address is a target');
eq(normalizeUiDriver({ verb: 'click', query: { name: 'x', role: 'Drop down', nth: 2 } }).query, { name: 'x', role: 'combobox', nth: 2 }, 'normalize: the role as an ARIA role');

/* ---- the fixture: every case against its hand-written expect ---- */
function project(r: Record<string, any>, expect: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(expect)) {
    if (k === 'ref') out.ref = r.element?.ref;
    else if (k === 'candidates') out.candidates = r.candidates?.map((c: { ref: string }) => c.ref);
    else if (k === 'refs') out.refs = r.matches?.map((c: { ref: string }) => c.ref);
    else if (k === 'drivable') out.drivable = r.matches?.map((c: { drivable: boolean }) => c.drivable);
    else out[k] = r[k];
  }
  return out;
}
ok(fx.cases.length >= 70 && new Set(fx.cases.map((c) => c.name)).size === fx.cases.length, `${fx.cases.length} cases, each named once`);
const results = fx.cases.map((c) => {
  const snap = fx.snapshots[c.snapshot];
  ok(snap, `${c.name}: snapshot ${c.snapshot} exists`);
  const before = JSON.stringify(snap);
  const r = planUiDrive(snap!, c.command);
  eq(JSON.stringify(snap), before, `${c.name}: the snapshot is not touched`);
  eq(project(r, c.expect), c.expect, `case: ${c.name}`);
  ok(r.$axf === UI_DRIVER_FRAME && (r.ok || CONSOLE_CONTROL_CODES.includes(r.code)), `${c.name}: framed, a console-control wire code`);
  return JSON.parse(JSON.stringify(r)) as UiDriverResult;
});
for (const code of ['invalid', 'not_found', 'unavailable', 'not_implemented', 'denied', 'ambiguous', 'validation', 'confirmation_required']) ok(results.some((r) => !r.ok && r.code === code), `a case answers ${code}`);
for (const v of UI_DRIVER_VERB_IDS) ok(fx.cases.some((c, i) => (c.command as { verb?: string }).verb === v && results[i]!.ok), `a case drives ${v}`);
for (const by of Object.keys(UI_DRIVER_TIERS)) ok(results.some((r) => r.ok && (r.matchedBy === by || r.matches?.some((m) => m.matchedBy === by))), `a case matches by ${by}`);

if (write) {
  const doc = { $doc: fx.$doc, registry: uiDriverRegistry(), folds: fx.folds, snapshots: fx.snapshots, cases: fx.cases, results };
  writeFileSync(FIXTURE, JSON.stringify(doc, null, 2) + '\n');
  console.log(`wrote ${FIXTURE.pathname} (${results.length} results)`);
} else {
  eq(fx.registry, JSON.parse(JSON.stringify(uiDriverRegistry())), 'the fixture registry is current (run with --write after changing the rules)');
  eq(fx.results, results, 'the recorded results are current (run with --write after changing the engine)');
}

/* ---- what may never loosen: guards ---- */
const main = fx.snapshots.main!;
const ACTING = UI_DRIVER_VERB_IDS.filter((v) => v !== 'find');
const commandFor = (verb: UiDriverVerb, query: unknown, extra: Record<string, unknown> = {}) => ({
  verb, query, ...(verb === 'type' ? { value: 'x' } : verb === 'pick' ? { value: 'x' } : verb === 'scroll' ? { scroll: { dir: 'to' } } : {}), ...extra,
});
const guarded = main.elements.filter((e) => uiElementGuard(e));
ok(guarded.length >= 4 && guarded.some((e) => !e.guard), 'the snapshot has guarded elements, some without the collector flag');
for (const el of guarded) {
  eq(uiElementCan(el), ['find'], `${el.ref}: a guarded element answers only find`);
  for (const verb of ACTING) {
    for (const query of [{ ref: el.ref }, { ref: el.ref, nth: 1 }]) {
      const r = planUiDrive(main, commandFor(verb, query, verb === 'click' || verb === 'pick' ? { confirm: uiDriverConfirmToken(el) } : {}));
      ok(!r.ok && (r.code === 'denied' || r.code === 'not_implemented'), `${el.ref} is never driven by ${verb} (${r.ok ? 'PLANNED' : r.code})`);
    }
  }
  const seen = findUiElements(main, { ref: el.ref })[0]!;
  ok(seen.drivable === false && seen.guard === uiElementGuard(el), `${el.ref}: find still lists it, not drivable`);
}
const guardCases: [UiElement, string | null, string][] = [
  [{ ref: 'g', role: 'button', text: 'OK', guard: 'person' }, 'person', 'the collector flag'],
  [{ ref: 'g', role: 'textbox', label: 'Token', guard: 'owner' }, 'owner', 'an owner-only field'],
  [{ ref: 'g', role: 'button', text: 'OK', scope: 'approval' }, 'person', 'an approval scope'],
  [{ ref: 'g', role: 'button', text: 'Details', scope: 'banner', scopeLabel: 'Pending approvals (2)' }, 'person', 'an approval surface by its label'],
  [{ ref: 'g', role: 'button', text: 'Yes', target: 'view:builds/button:Approve' }, 'person', 'a button target named approve'],
  [{ ref: 'g', role: 'button', text: 'No', target: 'row:abc/button:deny-all' }, 'person', 'a button target starting with deny'],
  [{ ref: 'g', role: 'button', text: 'Stop', target: 'button:veto' }, 'person', 'a veto button'],
  [{ ref: 'g', role: 'button', text: 'Approved builds', target: 'view:builds/tab:sections=approved' }, null, 'a tab that only mentions approved is drivable'],
  [{ ref: 'g', role: 'button', text: 'Save', scope: 'dialog', scopeLabel: 'Edit build' }, null, 'a plain button'],
];
for (const [el, want, m] of guardCases) {
  eq(uiElementGuard(el), want, `guard: ${m}`);
  const r = planUiDrive({ elements: [el] }, { verb: 'click', query: { ref: 'g' } });
  ok(want ? !r.ok && r.code === 'denied' && r.guard === want && r.personOnly === true && r.requires === 'person' : r.ok, `click: ${m}`);
}
const mixed: UiElementSnapshot = { elements: [{ ref: 'a', role: 'button', text: 'Approve', guard: 'person' }, { ref: 'b', role: 'button', text: 'Approve' }, { ref: 'c', role: 'button', text: 'Approve all suggestions' }] };
eq((planUiDrive(mixed, { verb: 'click', query: 'approve' }) as { element?: { ref: string } }).element?.ref, 'b', 'a guarded element is dropped when an unguarded one is as good');
const only: UiElementSnapshot = { elements: [mixed.elements[0]!, mixed.elements[2]!] };
eq((planUiDrive(only, { verb: 'click', query: 'approve' }) as { code?: string }).code, 'denied', 'a weaker unguarded match never stands in for a guarded best match');
for (const w of [...UI_DRIVER_GUARD_SCOPES, ...UI_DRIVER_GUARD_BUTTONS]) ok(w === foldUiName(w), `guard word ${w} is folded`);

/* ---- what may never loosen: destructive ---- */
for (const w of UI_DRIVER_DESTRUCTIVE_WORDS) {
  const el: UiElement = { ref: 'd', role: 'button', text: `${w[0]!.toUpperCase()}${w.slice(1)} everything…` };
  ok(uiElementDestructive(el), `${w} … is destructive by its first word`);
  const snap = { elements: [el] };
  const first = planUiDrive(snap, { verb: 'click', query: { ref: 'd' } });
  ok(!first.ok && first.code === 'confirmation_required' && first.confirm === uiDriverConfirmToken(el), `${w}: a press without the token asks for it`);
  ok(planUiDrive(snap, { verb: 'click', query: { ref: 'd' }, confirm: (first as { confirm: string }).confirm }).ok, `${w}: … and goes through with it`);
}
ok(!uiElementDestructive({ ref: 'd', role: 'button', text: 'Undo delete' }) && uiElementDestructive({ ref: 'd', role: 'button', text: 'Close', destructive: true }), 'only the first word counts; the collector flag always does');
eq(uiDriverConfirmToken({ ref: 'd', role: 'button', text: 'Delete build', target: 'view:b/button:delete' }), 'ui-driver:view:b/button:delete', 'the token is the target');
eq(uiDriverConfirmToken({ ref: 'd', role: 'menu', ariaLabel: 'Row menu' }, 'delete'), 'ui-driver:menu:row menu=delete', '… else role:name, plus the option of a pick');

/* ---- matching details the cases do not pin ---- */
eq(scoreUiElement({ ref: 'x', role: 'button', text: 'Save', label: 'Save the build' }, { text: 'save', label: 'save' }), { by: 'prefix', score: 40 }, 'several names: the weakest is the tier');
eq(scoreUiElement({ ref: 'x', role: 'button', text: 'Save' }, {}), { by: 'all', score: 0 }, 'an empty query matches everything');
eq(scoreUiElement({ ref: 'x', role: 'button', text: 'Save', target: 'not an address' }, { target: 'button:save' }), null, 'a bad registered address never matches');
eq(findUiElements(fx.snapshots.modal!).map((m) => m.ref), ['m5', 'm2', 'm3', 'm6'], 'find: front-most first, nothing behind the dialog');
const unframed = planUiDrive({ elements: [] }, { verb: 'click', query: 'save' });
ok(!unframed.ok && unframed.code === 'not_found' && Array.isArray(unframed.nearest) && unframed.nearest.length === 0, 'an empty screen answers not_found with no nearest');
ok(!planUiDrive(null as never, { verb: 'click', query: 'save' }).ok, 'a broken snapshot is a failure, never a throw');

/* ---- the spec doc names every verb, tier and guard word ---- */
const doc = readFileSync(new URL('framework/spec/CONSOLE-CONTROL.md', root), 'utf8');
const section = doc.slice(doc.indexOf('## The UI driver'));
ok(section.length > 2000, 'CONSOLE-CONTROL.md has the UI driver section');
for (const v of UI_DRIVER_VERB_IDS) ok(section.includes(`| \`${v}\` |`), `the doc has verb ${v}`);
for (const [by, score] of tiers) if (by !== 'all') ok(section.includes(`\`${by}\``) && section.includes(`| ${score} |`), `the doc has tier ${by} (${score})`);
for (const w of [...UI_DRIVER_GUARD_BUTTONS, ...UI_DRIVER_DESTRUCTIVE_WORDS, ...UI_DRIVER_GUARD_SCOPES]) ok(section.includes(`\`${w}\``), `the doc names ${w}`);
ok(readFileSync(new URL('framework/spec/PORTING.md', root), 'utf8').includes('ui-driver@1'), 'PORTING.md records the Kotlin twin as a deferred gap');

console.log(`✓ ui-driver@1 — ${n} checks, ${UI_DRIVER_VERB_IDS.length} verbs, ${fx.cases.length} cases`);
