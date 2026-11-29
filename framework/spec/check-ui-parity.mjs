#!/usr/bin/env node
/**
 * ui-api@1 parity check (framework/cli/ui-parity.mjs), build ui-api-parity-rule: the control scan names what a map
 * keys on, refs resolve or say why, the ratchet holds, a mapped view must be full, the glossary's Demonstration
 * Designer and Book Builder (and the Demonstration Designer plugin) are at full parity, and every plugin view, dialog
 * and settings tab has a deep link (`?axf-open=`, console-control@1).
 *   node framework/spec/check-ui-parity.mjs
 */
import assert from 'node:assert/strict';
import { build, check, baselineOf, links, openLink, openTargetOf, refError, scanControls } from '../cli/ui-parity.mjs';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

/* ---- the control scan ---- */
const src = `
  <Button icon="x" onClick={go}>Save</Button>
  <Button aria-label={\`Open \${s.name}\`} onClick={o}><Icon name="x" /></Button>
  <Segmented<Kind> label="Kind of thing" value={k} onChange={setK} options={[]} />
  <Switch label="Captions" checked={c} onChange={setC} />
  <button type="button" onClick={x}>{label}</button>
  <input type="hidden" value="1" />
  <button data-axf-person-only onClick={approve}>Approve</button>
  <button onClick={x}><Icon name="y" /></button>
  <Button {...rest} />
`;
eq(scanControls(src, 'f.tsx').map((c) => c.label), ['Save', 'Open', 'Kind of thing', 'Captions', '{expr}', '(unlabelled button)'], 'labels: text, aria-label template, a generic component, a label prop, a run-time name, an unnamed one; hidden, person-only and spread ones skipped');
eq(scanControls('<Button>Up</Button><Button>Up</Button>', 'f.tsx').length, 1, 'one entry per label and file');

/* ---- deep links (console-control@1, src/native/nativeRules.mjs) ---- */
eq(openLink('view:book-builder'), '?axf-open=view:book-builder', 'a view link is the query alone');
eq(openLink('view:demo-designer', 'https://console.test/x?y=1'), 'https://console.test/x/?axf-open=view:demo-designer', "a base keeps its path and drops its own query");
eq(openTargetOf('dialog', 'glossary-index.book-wizard'), 'dialog:glossary-index.book-wizard', 'a dialog opens through the runtime dialog action');
eq(openTargetOf('settings', 'glossary-index'), 'view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=glossary-index', 'a plugin settings tab is its Settings → Plugins sub-tab address');
const L = links(build(), 'https://console.test');
ok(L.length > 50 && L.every((l) => l.url.startsWith('https://console.test/?axf-open=')), 'every plugin view, dialog and settings tab has a link');
for (const v of ['demo-designer', 'book-builder', 'glossary-index', 'demonstration-designer']) ok(L.some((l) => l.kind === 'view' && l.id === v && l.url === `https://console.test/?axf-open=view:${v}`), `${v} has its link`);

/* ---- refs ---- */
const plugin = { folder: 'p', commands: new Map([['go', {}]]) };
const ctx = { plugin, byFolder: new Map([['p', plugin], ['q', { folder: 'q', commands: new Map([['x', {}]]) }]]), actions: new Set(['demo.play']), views: new Set(['v1']), dialogs: new Set(['d.one']), sources: () => "register({ address: 'view:v1/panel:state' })" };
eq(['go', 'q/x', 'action:demo.play', 'action:demo.play:demonstration:a', 'value:glossary.designer.open', 'view:v1', 'dialog:d.one', 'settings:anything', 'control:view:v1/panel:state'].map((r) => refError(r, ctx)), Array(9).fill(''), 'good refs resolve');
ok(/no command "nope" in p/.test(refError('nope', ctx)), 'an unknown own command');
ok(/no command "y" in plugin q/.test(refError('q/y', ctx)), "another plugin's unknown command");
ok(/no console action/.test(refError('action:nope', ctx)), 'an unknown action');
ok(/no view/.test(refError('view:zz', ctx)), 'an unknown view');
ok(/registers the control target/.test(refError('control:view:v1/panel:other', ctx)), 'a state target no source registers');
ok(/not a ref/.test(refError('Has Spaces', ctx)), 'not a ref');

/* ---- the repo today ---- */
const model = build();
const gi = model.areas.find((a) => a.id === 'glossary-index');
ok(gi && gi.full && gi.errors.length === 0 && gi.gaps.length === 0, 'Glossary, Index & Demos (Demonstration Designer + Book Builder) is at full parity');
for (const v of ['demo-designer', 'book-builder']) {
  const view = gi.views.find((x) => x.id === v);
  ok(view.mapped && view.state.length >= 4 && view.actions >= 30, `${v}: mapped, its state readable, its actions named`);
  ok(view.state.some((s) => s.startsWith('value:')), `${v}: what is on screen is a setting key the API reads and sets`);
}
const dd = model.areas.find((a) => a.id === 'demonstration-designer');
ok(dd && dd.full, 'the Demonstration Designer plugin is at full parity');
ok(dd.views.find((v) => v.id === 'demonstration-designer').state.includes('control:view:demonstration-designer/panel:pitch'), 'its on-screen picks are a console-control state target');
ok(model.areas.every((a) => a.errors.length === 0), `no UI map names an op that doesn't exist: ${model.areas.flatMap((a) => a.errors.map((e) => `${a.id}: ${e}`)).join('; ')}`);
const verdict = check(model);
ok(verdict.ok, `the repo passes: ${verdict.problems.join('; ')}`);

/* ---- the ratchet ---- */
const base = baselineOf(model);
ok(!('glossary-index' in base.areas) && !('demonstration-designer' in base.areas), 'a full area has no baseline entry');
const worse = { areas: model.areas.map((a) => (a.id === 'console' ? { ...a, gaps: [...a.gaps, { what: 'action', label: 'New button', file: 'x.tsx' }] } : a)) };
ok(check(worse, base).problems.some((q) => /console: \d+ gap\(s\), the baseline allows/.test(q)), 'a new gap over the baseline fails');
const fresh = { areas: [...model.areas, { id: 'new-plugin', kind: 'plugin', views: [], gaps: [{ what: 'state', label: 'v' }], errors: [] }] };
ok(check(fresh, base).problems.some((q) => /new-plugin: new UI with 1 gap/.test(q)), 'a new plugin with any gap fails');
const half = { areas: model.areas.map((a) => (a.id === 'glossary-index' ? { ...a, views: a.views.map((v, i) => (i === 0 ? { ...v, gaps: [{ what: 'action', label: 'X' }] } : v)) } : a)) };
ok(check(half, base).problems.some((q) => /is mapped \(ui-api@1\) but not full/.test(q)), 'a mapped view must be full');

console.log(`check-ui-parity: ${n} checks passed`);
