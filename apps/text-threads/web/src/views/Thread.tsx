import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ViewProps, ViewRoute } from '../App';
import { Button, Note } from '../axf/react';
import ThreadPage from '../thread/ThreadPage';

/** One conversation as a chat page, for the admin. */
export const route: ViewRoute = { path: '/threads/:id', title: 'Thread' };

interface ThreadInfo {
  id: number | string;
  name: string;
  numbers: string[];
  isGroup: boolean;
}

type State =
  | { status: 'loading' }
  | { status: 'ready'; thread: ThreadInfo }
  | { status: 'missing' }
  | { status: 'error'; message: string };

async function getThread(base: string, signal: AbortSignal): Promise<State> {
  let res: Response;
  try {
    res = await fetch(base, { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal });
  } catch (e) {
    if ((e as { name?: string } | null)?.name === 'AbortError') throw e;
    return { status: 'error', message: 'The server could not be reached. Check the connection and try again.' };
  }
  let data: unknown = null;
  try { data = await res.json(); } catch { /* not JSON: an error page or the sign-in wall */ }
  if (res.status === 404) return { status: 'missing' };
  if (res.status === 401) return { status: 'error', message: 'You are signed out. Sign in again.' };
  if (res.status === 403) return { status: 'error', message: 'Only an admin can open this thread.' };
  const t = data as Partial<ThreadInfo> | null;
  if (!res.ok || !t || typeof t !== 'object' || t.id === undefined) {
    const detail = (data as { detail?: unknown } | null)?.detail;
    return { status: 'error', message: typeof detail === 'string' && detail ? detail : `The server answered ${res.status}.` };
  }
  return {
    status: 'ready',
    thread: {
      id: t.id,
      name: typeof t.name === 'string' ? t.name : '',
      numbers: Array.isArray(t.numbers) ? t.numbers.filter((n): n is string => typeof n === 'string') : [],
      isGroup: !!t.isGroup,
    },
  };
}

export default function Thread({ params }: ViewProps) {
  const id = params.id ?? '';
  const base = `/api/threads/${encodeURIComponent(id)}`;
  const navigate = useNavigate();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setState({ status: 'loading' });
    getThread(base, ctl.signal).then(setState, () => { /* aborted: another thread is loading */ });
    return () => ctl.abort();
  }, [base, attempt]);

  const thread = state.status === 'ready' ? state.thread : null;
  const title = thread ? thread.name || thread.numbers.join(', ') || `Thread ${thread.id}` : 'Thread';

  return (
    <div className="fx-stack fx-stack--sm">
      <div className="fx-row fx-row--tight" role="toolbar" aria-label="Thread">
        <Button size="sm" icon="chevron-left" onClick={() => navigate('/threads')}>All threads</Button>
      </div>
      {state.status === 'loading' && <div className="fx-empty" role="status" aria-live="polite">Loading the thread…</div>}
      {state.status === 'missing' && <Note tone="warning">There is no thread at this address. It may have been deleted.</Note>}
      {state.status === 'error' && (
        <div className="fx-stack fx-stack--sm">
          <Note tone="danger">The thread could not be loaded: {state.message}</Note>
          <div className="fx-row">
            <Button size="sm" icon="refresh" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </div>
        </div>
      )}
      {thread && <ThreadPage key={base} base={base} title={title} isGroup={thread.isGroup} />}
    </div>
  );
}
