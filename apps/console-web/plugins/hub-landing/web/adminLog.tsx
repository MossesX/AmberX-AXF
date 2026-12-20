/**
 * Brett's admin login on James's hub and its access log (Brett, Dec 20 2026: "Login admin, password admin that I
 * change on the first login" and "Only admin can see the logs."). A normal, disclosed admin login: the first sign-in
 * is admin / admin and asks for a new admin password right then; after that the new one. Signed in, it shows the
 * access log (every admin sign-in, failed try, password change and admin action). Signed out, as James sees it, the
 * panel is only the sign-in form: the log is never fetched or drawn (the server refuses it too, server/admin_auth.py).
 *
 * Framework controls and engine classes only (Button, Container, Note, TextField, Chip; fx-row, fx-stack, fx-table).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Chip, Container, Note, TextField, useRuntime } from '@console/axf/react';
import { LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';
import { ViewAsJamesPanel } from './viewAsJames';

const FOLDER = 'hub-landing';
const TITLE = 'Admin login';
const api = pluginApi(FOLDER, 'The landing page', { tokenHome: 'Home → Console token' });
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/**
 * Walled (Brett, Dec 20 2026: "Keep it walled"): while this browser is signed in only with the admin login (no hub
 * session of its own), the landing page shows AdminHome instead of James's page, and the shell draws none of James's
 * pages. The server refuses James's files and galleries to the admin login too (server/hub_files.py, admin_wall).
 * The one way through is View as James (viewAsJames.tsx): his app as he sees it, read-only, from a button here.
 */
let adminOnlyNow = false;
const adminListeners = new Set<() => void>();
export const adminOnly = {
  get: (): boolean => adminOnlyNow,
  set: (v: boolean): void => { if (v === adminOnlyNow) return; adminOnlyNow = v; for (const l of adminListeners) l(); },
  subscribe: (l: () => void) => { adminListeners.add(l); return () => { adminListeners.delete(l); }; },
};
export const useAdminOnly = (): boolean => useSyncExternalStore(adminOnly.subscribe, adminOnly.get);

export interface AdminStatus { signedIn: boolean; user: string; firstLogin: boolean; passwordMin: number; viewing?: boolean }
export interface AccessLine { at: string; event: string; user: string; ok: boolean; detail: string; ip: string; agent: string }
interface LoginAnswer { signedIn: boolean; mustChange: boolean; ticket?: string; passwordMin?: number }

export const adminApi = {
  status: () => api.call<AdminStatus>('landing/admin'),
  login: (username: string, password: string) => api.post<LoginAnswer>('landing/admin/login', { username, password }),
  password: (body: { ticket?: string; current?: string; password: string; confirm: string }) => api.post<AdminStatus>('landing/admin/password', body),
  logout: () => api.post<{ signedIn: boolean }>('landing/admin/logout', {}),
  log: (limit = 500) => api.call<{ log: AccessLine[] }>(`landing/admin/log?limit=${limit}`),
  access: () => api.call<AccessAnswer>('landing/access'),
  resetPassword: (body: { username: string; password: string; confirm: string }) => api.post<{ ok: boolean; message: string }>('landing/access/reset-password', body),
};
interface AccessAnswer { admin: boolean; accounts: { username: string; resettable: boolean }[] | null; tempPasswordMin?: number }

/** The new-password form: on the first sign-in (with its ticket) or later (with the current password). */
function NewPassword({ ticket, min, onDone, onCancel }: { ticket?: string; min: number; onDone: () => void; onCancel?: () => void }) {
  const rt = useRuntime();
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try {
      await adminApi.password(ticket ? { ticket, password: pw, confirm } : { current, password: pw, confirm });
      rt.toast('Admin password set. You are signed in as admin.', 'success', TITLE);
      onDone();
    } catch (e) { setError(say(e, 'The admin password wasn\'t set.')); }
    setBusy(false);
  };
  return (
    <div className="fx-stack">
      {ticket && <Note tone="warning">First sign-in: set your own admin password now. admin / admin stops working once it is set.</Note>}
      {!ticket && <TextField label="Current admin password" type="password" value={current} onChange={setCurrent} autoComplete="current-password" />}
      <TextField label="New admin password" type="password" value={pw} onChange={setPw} autoComplete="new-password" hint={`At least ${min} characters, not admin.`} />
      <TextField label="New admin password again" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
      {error && <Note tone="danger">{error}</Note>}
      <div className="fx-row fx-row--wrap">
        <Button tone="primary" icon="check" id="hub-landing-admin-password-save" busy={busy} disabled={!pw || !confirm} onClick={() => void save()}>Set admin password</Button>
        {onCancel && <Button icon="x" id="hub-landing-admin-password-cancel" onClick={onCancel}>Cancel</Button>}
      </div>
    </div>
  );
}

/** The access log, newest first. Only rendered while signed in as admin. */
function AccessLog() {
  const [rows, setRows] = useState<AccessLine[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setRows((await adminApi.log()).log); setError(''); } catch (e) { setError(say(e, 'The access log couldn\'t be read.')); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return (
    <Container title="Admin access log" icon="list" actions={<Button size="sm" icon="refresh" id="hub-landing-admin-log-refresh" onClick={() => void load()}>Refresh</Button>}>
      {error && <Note tone="danger">{error}</Note>}
      {!rows && !error && <LoadingSkeleton rows={3} label="Loading the access log" />}
      {rows && rows.length === 0 && <Note>No admin sign-ins yet.</Note>}
      {rows && rows.length > 0 && (
        <table className="fx-table" aria-label="Admin access log">
          <thead><tr><th>When (UTC)</th><th>What</th><th>User</th><th>Detail</th><th>From</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.at}-${i}`}>
                <td>{r.at.replace('T', ' ').replace('Z', '')}</td>
                <td><Chip tone={r.ok ? 'success' : 'danger'}>{r.event}</Chip></td>
                <td>{r.user}</td>
                <td>{r.detail}</td>
                <td title={r.agent}>{r.ip}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Note>Only the admin login sees this log. It is never turned off or cleared.</Note>
    </Container>
  );
}

export function AdminPanel({ onSignedOut }: { onSignedOut?: () => void } = {}) {
  const rt = useRuntime();
  const [st, setSt] = useState<AdminStatus | null>(null);
  const [error, setError] = useState('');
  const [user, setUser] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [ticket, setTicket] = useState('');
  const [changing, setChanging] = useState(false);
  const load = useCallback(async () => {
    try { setSt(await adminApi.status()); setError(''); } catch (e) { setError(say(e, 'The admin login couldn\'t be read.')); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const signIn = async () => {
    setBusy(true); setError('');
    try {
      const r = await adminApi.login(user, pw);
      setPw('');
      if (r.mustChange && r.ticket) setTicket(r.ticket);
      else { rt.toast('Signed in as admin.', 'success', TITLE); await load(); }
    } catch (e) { setError(say(e, 'That user name and password don\'t match.')); }
    setBusy(false);
  };
  const signOut = async () => {
    try { await adminApi.logout(); } catch { /* the cookie ends anyway at its expiry */ }
    setChanging(false); await load();
    onSignedOut?.();
  };
  const done = () => { setTicket(''); setChanging(false); void load(); };
  if (error && !st) return <Note tone="danger">{error}</Note>;
  if (!st) return <LoadingSkeleton rows={2} label="Loading the admin login" />;
  if (ticket) return <NewPassword ticket={ticket} min={st.passwordMin} onDone={done} />;
  if (!st.signedIn) {
    return (
      <div className="fx-stack">
        <Note>Brett's admin login for this hub, to fix or help. Every admin sign-in and action is logged, and only the admin login sees that log.</Note>
        <TextField label="User name" value={user} onChange={setUser} autoComplete="username" />
        <TextField label="Password" type="password" value={pw} onChange={setPw} autoComplete="current-password" />
        {error && <Note tone="danger">{error}</Note>}
        <div className="fx-row fx-row--wrap">
          <Button tone="primary" icon="user" id="hub-landing-admin-sign-in" busy={busy} disabled={!user || !pw} onClick={() => void signIn()}>Sign in as admin</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="fx-stack">
      <div className="fx-row fx-row--wrap">
        <Chip tone="accent">Signed in as {st.user}</Chip>
        <Button icon="edit" id="hub-landing-admin-change-password" onClick={() => setChanging(true)}>Change admin password</Button>
        <Button icon="x" id="hub-landing-admin-sign-out" onClick={() => void signOut()}>Sign out</Button>
      </div>
      {changing && <NewPassword min={st.passwordMin} onDone={done} onCancel={() => setChanging(false)} />}
      <AccessLog />
    </div>
  );
}

/**
 * Resetting James's password from the admin panel: a temporary password he changes at his next sign-in. The hub
 * decides who may (server/password_reset.py carries this browser's own hub session); without a hub admin session
 * here it says so instead of drawing a form that can't work.
 */
function ResetJames() {
  const rt = useRuntime();
  const [acc, setAcc] = useState<AccessAnswer | null>(null);
  const [who, setWho] = useState('james');
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void adminApi.access().then(setAcc, () => setAcc({ admin: false, accounts: null })); }, []);
  const reset = async () => {
    setBusy(true); setError('');
    try {
      const r = await adminApi.resetPassword({ username: who.trim(), password: pw, confirm });
      setPw(''); setConfirm('');
      rt.toast(r.message, 'success', TITLE);
    } catch (e) { setError(say(e, 'The password wasn\'t reset.')); }
    setBusy(false);
  };
  const names = (acc?.accounts ?? []).filter((a) => a.resettable).map((a) => a.username);
  return (
    <Container title="Reset James's password" icon="key">
      {!acc && <LoadingSkeleton rows={2} label="Loading the hub's accounts" />}
      {acc && !acc.admin && <Note>Resetting a password needs a hub admin sign-in on this browser as well: the hub checks that itself. Sign in on the hub with your own hub account, then come back here.</Note>}
      {acc?.admin && (
        <form className="fx-stack" aria-label="Reset a password" onSubmit={(e) => { e.preventDefault(); void reset(); }}>
          <TextField label="Account" value={who} onChange={setWho} hint={names.length ? `Can be reset: ${names.join(', ')}` : undefined} />
          <TextField label="Temporary password" type="password" value={pw} onChange={setPw} autoComplete="new-password" hint={`At least ${acc.tempPasswordMin ?? 8} characters; they pick their own at the next sign-in.`} />
          <TextField label="Temporary password again" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" error={error || undefined} />
          <div className="fx-row fx-row--wrap">
            <Button type="submit" tone="primary" icon="key" id="hub-landing-admin-reset-password" busy={busy} disabled={!who.trim() || !pw || !confirm}>Reset password</Button>
          </div>
        </form>
      )}
    </Container>
  );
}

/** Where the admin login lands on James's hub: the admin panel only (log, admin password, James's password reset),
 * and the View as James button, which opens his app as he sees it, read-only. */
export function AdminHome({ done }: { done: () => void }) {
  return (
    <div className="fx-stack fx-stack--lg" data-axf-target="panel:mcplanding.admin-home">
      <Note>Signed in as admin. This is the admin panel: James's files and galleries aren't shown here. View as James opens his app as he sees it, read-only. Sign out to see the sign-in box again.</Note>
      <ViewAsJamesPanel />
      <Container title={TITLE} icon="shield"><AdminPanel onSignedOut={done} /></Container>
      <ResetJames />
    </div>
  );
}
