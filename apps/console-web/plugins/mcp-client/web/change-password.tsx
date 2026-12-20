/**
 * Change password (`view:mcp-account`, and the same form in Settings → Plugins → MCP servers → Your account): James
 * changes his hub password any time once signed in, also after the first-sign-in change. Current password, new password,
 * new password again; it saves at once, keeps this browser signed in and signs out every other one.
 *
 * The password is his hub's (axHub): server/account.py carries this browser's own hub session to the hub's account API,
 * so this page never stores, logs or sends a password anywhere else. Passwords are never console-control values: the
 * fields can be focused by address, never set or read.
 *
 * Framework controls and engine classes only (Button, Container, Note, TextField; fx-row, fx-stack), token-driven,
 * phone first. Every button is a console-control@1 target by its id; the actions are commands by name
 * (`function:mcpaccount.<x>`, registerAccountActions).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Container, Note, TextField, useRuntime } from '@console/axf/react';
import { LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';

export const ACCOUNT_VIEW = 'mcp-account';
export const ACCOUNT_TITLE = 'Change password';
const FOLDER = 'mcp-client';
const api = pluginApi(FOLDER, 'Your account', { tokenHome: 'Home → Console token' });
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/* ---------- the server ---------- */

export interface AccountInfo {
  username: string; name: string; passwordChangedAt: string | null; mustChangePassword: boolean;
  passwordMin: number; otherBrowsers: number | null; hubAccountUrl: string;
}

export const accountApi = {
  get: () => api.call<AccountInfo>('account'),
  change: (body: { current: string; password: string; confirm: string }) => api.post<{ ok: boolean; message: string }>('account/password', body),
};

/* ---------- one state for the page, the settings panel and the commands ---------- */

interface AccountState { info: AccountInfo | null; error: string }
let state: AccountState = { info: null, error: '' };
const subs = new Set<() => void>();
const set = (patch: Partial<AccountState>) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

async function load(): Promise<void> {
  try { set({ info: await accountApi.get(), error: '' }); } catch (e) { set({ error: say(e, 'Your account couldn\'t be read from your hub.') }); }
}

export function registerAccountActions(rt: AxfRuntime): void {
  rt.actions.register('mcpaccount.password', () => rt.navigate(ACCOUNT_VIEW), { label: 'Change my password', effect: 'navigate' });
  rt.actions.register('mcpaccount.refresh', () => void load(), { label: 'Your account: read it again from the hub', effect: 'read' });
}

const when = (iso: string | null | undefined): string => { if (!iso) return 'never'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(); };

/* ---------- the form ---------- */

export function ChangePasswordForm() {
  const rt = useRuntime();
  const s = useSyncExternalStore(subscribe, () => state);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  useEffect(() => { void load(); }, []);
  const refresh = useCallback(() => void load(), []);

  if (s.error && !s.info) {
    return (
      <div className="fx-stack">
        <Note tone="danger">{s.error}</Note>
        <div className="fx-row fx-row--wrap">
          <Button icon="refresh" id="mcpaccount-retry" onClick={refresh}>Try again</Button>
        </div>
      </div>
    );
  }
  if (!s.info) return <LoadingSkeleton rows={3} label="Loading your account" />;
  const min = s.info.passwordMin;
  const mismatch = confirm.length > 0 && password !== confirm;
  const short = password.length > 0 && password.length < min;
  const same = password.length > 0 && password === current;
  const valid = current.length > 0 && password.length >= min && password === confirm && !same;

  const save = async () => {
    setBusy(true); setError(''); setDone('');
    try {
      const r = await accountApi.change({ current, password, confirm });
      setCurrent(''); setPassword(''); setConfirm('');
      setDone(r.message);
      rt.toast(r.message, 'success', ACCOUNT_TITLE);
      void load();
    } catch (e) { setError(say(e, 'Your hub didn\'t change the password.')); }
    setBusy(false);
  };

  return (
    <form className="fx-stack" onSubmit={(e) => { e.preventDefault(); if (valid && !busy) void save(); }}>
      <span className="fx-muted">Signed in as {s.info.name || s.info.username}{s.info.name ? ` (${s.info.username})` : ''} · password last changed {when(s.info.passwordChangedAt)}</span>
      {s.info.mustChangePassword && <Note tone="warning">Your hub still wants a new password from your first sign-in. Pick one here.</Note>}
      <TextField label="Current password" type="password" name="current-password" autoComplete="current-password" value={current} onChange={setCurrent} disabled={busy} required />
      <TextField label="New password" type="password" name="new-password" autoComplete="new-password" value={password} onChange={setPassword} disabled={busy} required
        hint={`At least ${min} characters; 12 or more is better.`} error={short ? `At least ${min} characters` : same ? 'Pick a password that isn\'t your current one' : undefined} />
      <TextField label="New password again" type="password" name="confirm-password" autoComplete="new-password" value={confirm} onChange={setConfirm} disabled={busy} required
        error={mismatch ? 'The new passwords don\'t match' : undefined} />
      {error && <Note tone="danger">{error}</Note>}
      {done && <Note tone="success">{done}</Note>}
      <div className="fx-row fx-row--wrap">
        <Button tone="primary" icon="key" id="mcpaccount-save" type="submit" busy={busy} disabled={!valid}>Change password</Button>
      </div>
      <span className="fx-muted">Changing it keeps you signed in here and signs out every other browser and phone.</span>
    </form>
  );
}

/* ---------- the page and the settings panel ---------- */

export function ChangePasswordPage() {
  return (
    <div className="fx-stack">
      <Container title="Change password" icon="key">
        <ChangePasswordForm />
      </Container>
    </div>
  );
}

export function AccountSettingsPanel() {
  return <ChangePasswordForm />;
}
