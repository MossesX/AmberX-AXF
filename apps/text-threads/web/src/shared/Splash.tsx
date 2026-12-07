import { useEffect, useState } from 'react';
import { Button, Container, Note, useRuntime } from '../axf/react';
import { PRIVATE_LINE, REFUSED_EVENT, currentPage, readSession, sessionProblem, signInPath, signInUrl, watchAdminApi, type Session } from './session';
import './shared.css';

/**
 * Who is signed in, for the whole admin area: null until the server has answered.
 *
 * It asks once on load and again whenever an admin API call is refused (the session ended while the page was open),
 * so the admin screens are replaced by the splash the moment the sign-in is gone.
 */
export function useSession(): Session | null {
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    let live = true;
    const look = async () => {
      const s = await readSession();
      if (live) setSession(s);
    };
    const unwatch = watchAdminApi();
    const refused = () => { void look(); };
    window.addEventListener(REFUSED_EVENT, refused);
    void look();
    return () => { live = false; unwatch(); window.removeEventListener(REFUSED_EVENT, refused); };
  }, []);

  return session;
}

export interface SplashProps {
  /** The session the admin area found; left out on the share page, where nobody was asked to sign in. */
  session?: Session;
  /** A line above the private notice (a share link that is gone). */
  lead?: string;
  /** Page the sign-in comes back to (default: the page the browser is on). */
  next?: string;
}

/**
 * All a visitor who is not a signed-in admin gets: the viewer's name, that it is private, and Sign in. No menu, no
 * screen and no data stands behind it. Sign in goes through the hub's sign-in and comes back to `next`.
 */
export function Splash({ session, lead, next }: SplashProps) {
  const rt = useRuntime();
  const problem = session ? sessionProblem(session) : '';
  const state = session?.state ?? 'signed-out';
  const retryOnly = state === 'unknown' || (state === 'unverified' && !session?.hubLogin);
  const signIn = () => {
    const place = { origin: window.location.origin, pathname: next ?? currentPage(window.location), search: '', hash: '' };
    window.location.assign(session ? signInUrl(session, place) : signInPath(place.pathname));
  };
  return (
    <div className="tt-splash" data-splash={state}>
      <div className="tt-shared__gate">
        <Container title={rt.manifest.app.name} icon="lock">
          <div className="tt-shared__form">
            {lead && <Note tone="warning" icon="alert">{lead}</Note>}
            <p className="tt-shared__lead">{PRIVATE_LINE}</p>
            {problem && <Note tone={state === 'not-admin' ? 'warning' : 'danger'}>{problem}</Note>}
            <div className="fx-row">
              {!retryOnly && <Button tone="primary" icon="lock" onClick={signIn}>{state === 'signed-out' ? 'Sign in' : 'Sign in at the hub'}</Button>}
              {(state === 'unknown' || state === 'unverified') && <Button tone={retryOnly ? 'primary' : 'neutral'} icon="refresh" onClick={() => window.location.reload()}>Try again</Button>}
            </div>
          </div>
        </Container>
      </div>
    </div>
  );
}
