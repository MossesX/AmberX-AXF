/**
 * Rule settings on the rule screen: every setting and switch any plugin registered in the settings store with
 * `rules: [...]` (settings-store@1, `/api/settings-store`), each editable in place and linked to where it also lives
 * (its plugin's sub-tab under Settings → Plugins, through the console action `plugin.settings.open:<plugin>`).
 * Pass `rule` to show one rule's settings only.
 *
 * While the settings store is not on this console (the route answers 404 or not JSON) the panel says so and shows
 * nothing else. Writes go as Brett's own signed-in session first (an owner-only key takes only that), then with the
 * console token when there is no session; the store answers what that caller may do and the row shows its refusal.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { authHeaders } from '@console/axf/libs/apiclient';
import { consoleTokens } from '@console/api';
import { Button, Chip, Container, Icon, Note, SelectField, Switch, TextField, useOptionalRuntime } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { editText, parseEdit, refusalText, ruleSettings, rulesOf, showValue, type RuleSetting } from './settings-core.mjs';
import './settings.css';

const BASE = '/api/settings-store';

type Load = { state: 'loading' } | { state: 'absent' } | { state: 'error'; message: string } | { state: 'ready'; rows: RuleSetting[] };

const isJson = (r: Response) => (r.headers.get('content-type') ?? '').includes('json');

/** Reads with the console token. */
function readStore(path: string): Promise<Response> {
  return fetch(`${BASE}${path}`, { headers: authHeaders(consoleTokens), cache: 'no-store' });
}

/** Writes as Brett's own session first (no token, so the store can see him), the console token when there is none. */
async function writeStore(path: string, init: RequestInit): Promise<Response> {
  const own = await fetch(`${BASE}${path}`, { ...init, credentials: 'same-origin', cache: 'no-store' });
  if (own.status !== 401 && !own.redirected) return own;
  return fetch(`${BASE}${path}`, { ...init, headers: authHeaders(consoleTokens, init), cache: 'no-store' });
}

/** Both store answers joined into rows; `absent` when the store is not on this console. */
export async function loadRuleSettings(rule?: string): Promise<Load> {
  const q = rule ? `?rule=${encodeURIComponent(rule)}` : '';
  const [list, reg] = await Promise.all([readStore(q), readStore('/registry')]);
  if (list.status === 404 || !isJson(list)) return { state: 'absent' };
  if (list.status === 401) return { state: 'error', message: 'Console token required (Settings → Account & security).' };
  if (!list.ok) return { state: 'error', message: `The settings store did not answer (${list.status}).` };
  const registry = reg.ok && isJson(reg) ? await reg.json() : { settings: [] };
  return { state: 'ready', rows: ruleSettings(await list.json(), registry, rule) };
}

export interface RuleSettingsProps {
  /** one rule id: only the settings tied to that rule */
  rule?: string;
}

export function RuleSettings({ rule }: RuleSettingsProps) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [pick, setPick] = useState('');
  const refresh = useCallback(() => {
    loadRuleSettings(rule).then(setLoad, (e: unknown) => setLoad({ state: 'error', message: e instanceof Error ? e.message : String(e) }));
  }, [rule]);
  useEffect(() => { setLoad({ state: 'loading' }); refresh(); }, [refresh]);

  const rows = load.state === 'ready' ? load.rows : [];
  const rules = useMemo(() => rulesOf(rows), [rows]);
  const shown = pick ? rows.filter((r) => r.rules.includes(pick)) : rows;
  const replace = (next: RuleSetting) => setLoad((l) => (l.state === 'ready' ? { state: 'ready', rows: l.rows.map((r) => (r.key === next.key ? next : r)) } : l));

  return (
    <Container title={rule ? `Settings for ${rule}` : 'Rule settings'} icon="sliders" className="axp-rule-decisions-settings"
      actions={<Button size="sm" tone="ghost" icon="refresh" onClick={refresh} aria-label="Refresh rule settings">Refresh</Button>}>
      {load.state === 'loading' && <LoadingSkeleton rows={3} label="Loading rule settings" />}
      {load.state === 'absent' && <EmptyState icon="sliders" compact>The settings store is not on this console yet. Settings tied to a rule show here once it is.</EmptyState>}
      {load.state === 'error' && <Note tone="warning">{load.message}</Note>}
      {load.state === 'ready' && rows.length === 0 && (
        <EmptyState icon="sliders" compact>{rule ? `No setting is tied to ${rule}.` : 'No setting is tied to a rule yet.'}</EmptyState>
      )}
      {load.state === 'ready' && rows.length > 0 && (
        <>
          {!rule && rules.length > 1 && (
            <div className="axp-rule-decisions-settings__filters">
              <SelectField label="Rule" value={pick} empty="Every rule" options={rules.map((r) => ({ value: r, label: r }))} onChange={setPick} />
            </div>
          )}
          <p className="fx-muted fx-small axp-rule-decisions-settings__count" aria-live="polite">
            {shown.length} {shown.length === 1 ? 'setting' : 'settings'}{pick ? ` tied to ${pick}` : ''}
          </p>
          <ul className="axp-rule-decisions-settings__rows" aria-label="Settings tied to rules">
            {shown.map((r) => <SettingRow key={r.key} row={r} onSaved={replace} />)}
          </ul>
        </>
      )}
    </Container>
  );
}

function SettingRow({ row, onSaved }: { row: RuleSetting; onSaved: (r: RuleSetting) => void }) {
  const rt = useOptionalRuntime();
  const [draft, setDraft] = useState(() => editText(row));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { setDraft(editText(row)); }, [row]);
  const dirty = draft !== editText(row);
  const path = `/key/${encodeURIComponent(row.key)}`;

  const finish = async (r: Response) => {
    const body: unknown = isJson(r) ? await r.json().catch(() => null) : null;
    if (!r.ok) { setError(refusalText(r.status, body)); return; }
    const v = (body ?? {}) as { value?: unknown; source?: string };
    onSaved({ ...row, value: 'value' in v ? v.value : row.value, source: v.source ?? row.source });
    setError('');
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2000);
  };
  const run = async (fn: () => Promise<Response>) => {
    setBusy(true);
    setSaved(false);
    try { await finish(await fn()); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const save = (input: unknown) => {
    const p = parseEdit(row, input);
    if (!p.ok) { setError(p.why); return; }
    void run(() => writeStore(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: p.value }) }));
  };
  const reset = () => void run(() => writeStore(path, { method: 'DELETE' }));
  const openHome = () => rt?.dispatch(`plugin.settings.open:${row.plugin}`);

  const hint = row.description || undefined;
  let editor;
  if (row.type === 'switch') {
    editor = <Switch label={row.label} hint={hint} checked={row.value === true} disabled={busy} onChange={(v) => save(v)} />;
  } else if (row.type === 'choice') {
    editor = <SelectField label={row.label} hint={hint} error={error || undefined} value={typeof row.value === 'string' ? row.value : ''} disabled={busy}
      options={row.options.map((o) => ({ value: o, label: o }))} onChange={(v) => save(v)} />;
  } else {
    const multi = row.type === 'list' || row.type === 'json';
    editor = (
      <form className="axp-rule-decisions-settings__edit" onSubmit={(e) => { e.preventDefault(); if (dirty) save(draft); }}>
        <TextField label={row.label} hint={row.type === 'list' ? 'One item per line.' : hint} error={error || undefined} value={draft} disabled={busy}
          type={row.type === 'number' ? 'number' : 'text'} mono={row.type === 'json'} rows={multi ? Math.min(8, Math.max(3, draft.split('\n').length)) : undefined}
          onChange={(v) => { setDraft(v); setError(''); }} />
        <Button type="submit" size="sm" tone="primary" disabled={!dirty || busy}>Save</Button>
        {dirty && <Button type="button" size="sm" tone="ghost" disabled={busy} onClick={() => { setDraft(editText(row)); setError(''); }}>Cancel</Button>}
      </form>
    );
  }

  return (
    <li className="axp-rule-decisions-settings__row">
      <div className="axp-rule-decisions-settings__tags">
        {row.rules.map((r) => <Chip key={r} tone="accent">{r}</Chip>)}
        {row.ownerOnly && <Chip tone="warning"><Icon name="lock" size={12} /> Brett only</Chip>}
        {saved && <Chip tone="success">Saved</Chip>}
      </div>
      {editor}
      {error && (row.type === 'switch') && <Note tone="warning">{error}</Note>}
      <div className="axp-rule-decisions-settings__meta fx-small fx-muted">
        <code>{row.key}</code>
        <span>{row.source === 'default' ? 'Default' : `Changed · default ${showValue(row, row.default)}`}</span>
        {row.source !== 'default' && <Button size="sm" tone="quiet" icon="undo" disabled={busy} onClick={reset}>Use default</Button>}
        {rt && <Button size="sm" tone="quiet" icon="external" onClick={openHome}>Open in {row.plugin} settings</Button>}
      </div>
    </li>
  );
}
