#!/usr/bin/env node
/** Checks for the rule settings core and the decision log core: node apps/console-web/plugins/rule-decisions/web/settings/settings-core.check.mjs */
import assert from 'node:assert/strict';
import { editText, parseEdit, refusalText, ruleOrder, ruleSettings, rulesOf, showValue } from './settings-core.mjs';
import { filterLog, normaliseLog, whoList, whoOf } from '../log/log-core.mjs';

let n = 0;
const t = (name, fn) => { fn(); n += 1; };

const list = { items: [
  { key: 'gate.retries', plugin: 'gate', id: 'retries', type: 'number', value: 2, source: 'saved', ownerOnly: false, rules: ['r79', 'r15'], label: 'Retries' },
  { key: 'gate.mode', plugin: 'gate', id: 'mode', type: 'choice', value: 'auto', source: 'default', ownerOnly: true, rules: ['r2'], label: 'Mode' },
  { key: 'gate.free', plugin: 'gate', id: 'free', type: 'switch', value: true, source: 'default', ownerOnly: false, rules: [], label: 'Free' },
] };
const registry = { settings: [
  { plugin: 'gate', id: 'retries', type: 'number', default: 1, min: 0, max: 5, integer: true, rules: ['r79', 'r15'], description: 'How many tries.' },
  { plugin: 'gate', id: 'mode', type: 'choice', default: 'auto', options: ['auto', 'manual'], rules: ['r2'] },
] };

t('only settings tied to a rule, in rule order', () => {
  const rows = ruleSettings(list, registry);
  assert.deepEqual(rows.map((r) => r.key), ['gate.mode', 'gate.retries']);
  assert.deepEqual(rows[1].rules, ['r15', 'r79']);
  assert.equal(rows[1].description, 'How many tries.');
  assert.equal(rows[1].default, 1);
  assert.equal(rows[0].ownerOnly, true);
  assert.deepEqual(rows[0].options, ['auto', 'manual']);
  assert.deepEqual(rulesOf(rows), ['r2', 'r15', 'r79']);
});
t('one rule', () => assert.deepEqual(ruleSettings(list, registry, 'r79').map((r) => r.key), ['gate.retries']));
t('no registry still lists', () => assert.equal(ruleSettings(list, null).length, 2));
t('garbage in, nothing out', () => { assert.deepEqual(ruleSettings(null, null), []); assert.deepEqual(ruleSettings({ items: [1, null, 'x'] }, {}), []); });
t('rule order', () => assert.deepEqual(['r10', 'r2', 'new-a', 'r1'].sort(ruleOrder), ['r1', 'r2', 'r10', 'new-a']));

const [mode, retries] = ruleSettings(list, registry);
t('number edits', () => {
  assert.deepEqual(parseEdit(retries, '3'), { ok: true, value: 3 });
  assert.equal(parseEdit(retries, '9').ok, false);
  assert.equal(parseEdit(retries, '1.5').ok, false);
  assert.equal(parseEdit(retries, 'x').ok, false);
  assert.equal(parseEdit(retries, '').ok, false);
});
t('choice edits', () => { assert.equal(parseEdit(mode, 'manual').ok, true); assert.equal(parseEdit(mode, 'other').ok, false); });
t('switch edits', () => { const s = { ...mode, type: 'switch' }; assert.deepEqual(parseEdit(s, false), { ok: true, value: false }); assert.equal(parseEdit(s, 'true').ok, false); });
t('list edits', () => {
  const l = { ...mode, type: 'list', options: [] };
  assert.deepEqual(parseEdit(l, 'a\n b ,c\n\n'), { ok: true, value: ['a', 'b', 'c'] });
  assert.equal(editText(l, ['a', 'b']), 'a\nb');
  assert.equal(showValue(l, []), 'none');
});
t('json edits', () => {
  const j = { ...mode, type: 'json' };
  assert.deepEqual(parseEdit(j, '{"a":1}'), { ok: true, value: { a: 1 } });
  assert.equal(parseEdit(j, '[1]').ok, false);
  assert.equal(parseEdit(j, '{').ok, false);
});
t('text max length', () => { const x = { ...mode, type: 'text', maxLength: 3 }; assert.equal(parseEdit(x, 'abcd').ok, false); assert.equal(parseEdit(x, 'abc').ok, true); });
t('refusals read plainly', () => {
  assert.match(refusalText(403, { code: 'owner_only' }), /Only Brett/);
  assert.match(refusalText(404, { code: 'unknown_key' }), /No plugin/);
  assert.match(refusalText(400, { message: 'below the minimum 0' }), /minimum/);
});

t('log: entries normalised newest first', () => {
  const lines = normaliseLog({ items: [
    { at: '2026-12-07T10:00:00Z', rule: 'r15', action: 'decided', by: 'brett', decision: 'kept', summary: 'Keep one fix attempt' },
    { at: '2026-12-07T11:00:00Z', rule: 'r79', action: 'changed', by: { name: 'Amber', kind: 'session' }, from: 3, to: 1, text: 'Retries down' },
    { at: 0, rule: 'r2', action: 'weird' },
    null,
  ] });
  assert.deepEqual(lines.map((l) => l.subject), ['r79', 'r15', 'r2']);
  assert.equal(lines[0].who, 'Amber');
  assert.equal(lines[0].level, 'warn');
  assert.deepEqual(lines[0].detail, [['Change', '3 → 1']]);
  assert.equal(lines[1].who, 'Brett');
  assert.equal(lines[1].tag, 'Decided');
  assert.equal(lines[2].tag, 'Weird');
  assert.deepEqual(whoList(lines), ['Brett', 'Amber', 'system']);
  assert.deepEqual(filterLog(lines, { q: 'fix attempt' }).map((l) => l.subject), ['r15']);
  assert.deepEqual(filterLog(lines, { who: 'Amber' }).map((l) => l.subject), ['r79']);
  assert.deepEqual(filterLog(lines, { subject: 'r2' }).length, 1);
});
t('log: bare arrays and empty answers', () => { assert.equal(normaliseLog([{ rule: 'r1', note: 'x' }]).length, 1); assert.deepEqual(normaliseLog(null), []); assert.equal(whoOf(''), 'system'); });

console.log(`✓ rule-decisions web cores: ${n} checks`);
