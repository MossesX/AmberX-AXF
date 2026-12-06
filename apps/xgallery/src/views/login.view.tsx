/**
 * Owner login (/login). The one person who signs in is the owner; visitors never need this screen, so it is not in
 * the nav. Signed out: one password field. Signed in: a way back to the gallery and Sign out.
 */
import { useState, type CSSProperties, type FormEvent } from 'react';
import { Button, TextField } from '../axf/react';
import { login, logout, useOwner, type AuthResult } from '../api/auth';

export const path = '/login';
export const title = 'Owner login';
export const icon = 'lock';

/* Layout only, every value a theme token: one centred card, as wide as the mockup's login card. */
const page: CSSProperties = { display: 'flex', justifyContent: 'center', padding: 'var(--fx-dens-gap-4xl) var(--fx-dens-gap-3xl)' };
const card: CSSProperties = { inlineSize: '100%', maxInlineSize: 'calc(var(--fx-row-h) * 18)' };
const body: CSSProperties = { padding: 'calc(var(--fx-space) * 4)' };
const heading: CSSProperties = { margin: 0 };

/** In-app move: the app's router follows history.pushState, so no page load. */
const goHome = () => { window.history.pushState(null, '', '/'); };

/** Where sign-in was asked from (`/login?next=/upload`): a path of this app only, never another site. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get('next') ?? '';
  return next.startsWith('/') && !next.startsWith('//') && !next.includes('\\') && !next.startsWith('/login') ? next : '/';
}

function failure(r: AuthResult): string {
  if (r.code === 'bad_password') return 'Wrong password.';
  if (r.code === 'rate_limited') {
    const minutes = r.retryAfter ? Math.ceil(r.retryAfter / 60) : 0;
    return minutes ? `Too many tries. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` : 'Too many tries. Wait and try again.';
  }
  if (r.code === 'owner_not_configured') return 'Owner login is not set up on this server.';
  if (r.code === 'network') return 'Could not reach the server. Check the connection and try again.';
  return r.message || 'Sign in failed.';
}

function SignInForm() {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!password) { setError('Enter the password.'); return; }
    setBusy(true);
    setError('');
    const r = await login(password);
    setBusy(false);
    // a fresh page load: every screen starts over with the owner session
    if (r.ok) { window.location.assign(nextPath()); return; }
    setPassword('');
    setError(failure(r));
  };

  return (
    <form className="fx-form" onSubmit={(e) => void submit(e)} noValidate>
      <div className="fx-stack fx-stack--sm">
        <h1 style={heading}>Owner sign in</h1>
        <p className="fx-muted" style={heading}>Only the owner signs in. Everyone else can look, like and comment without an account.</p>
      </div>
      <TextField
        label="Password" name="password" type="password" autoComplete="current-password"
        value={password} onChange={(v) => { setPassword(v); if (error) setError(''); }}
        error={error || undefined} disabled={busy} autoFocus
      />
      <div className="fx-form__actions" role="toolbar" aria-label="Sign in">
        <Button tone="ghost" onClick={goHome}>Back to the gallery</Button>
        <Button type="submit" tone="primary" icon="lock" busy={busy}>Sign in</Button>
      </div>
    </form>
  );
}

function SignedIn() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const signOut = async () => {
    setBusy(true);
    setError('');
    const r = await logout();
    setBusy(false);
    if (!r.ok) setError('Could not sign out. Try again.');
  };

  return (
    <div className="fx-form">
      <div className="fx-stack fx-stack--sm">
        <h1 style={heading}>Signed in</h1>
        <p className="fx-muted" style={heading}>You are signed in as the owner. You can upload, post and manage albums.</p>
        {error && <p className="fx-field__error" role="alert" style={heading}>{error}</p>}
      </div>
      <div className="fx-form__actions" role="toolbar" aria-label="Owner session">
        <Button tone="neutral" icon="logout" busy={busy} onClick={() => void signOut()}>Sign out</Button>
        <Button tone="primary" icon="home" onClick={goHome}>Go to the gallery</Button>
      </div>
    </div>
  );
}

export function Component() {
  const { owner, loading } = useOwner();
  return (
    <div style={page}>
      <section className="fx-card" style={card} aria-label="Owner login" aria-busy={loading || undefined}>
        <div style={body}>
          {loading ? <p className="fx-muted" style={heading}>Checking the session…</p> : owner ? <SignedIn /> : <SignInForm />}
        </div>
      </section>
    </div>
  );
}

