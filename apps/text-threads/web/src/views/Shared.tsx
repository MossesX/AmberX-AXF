import { Component, Suspense, lazy, useCallback, useEffect, useState, type ComponentType, type FormEvent, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { Button, Container, Note, TextField } from '../axf/react';
import { fetchShare, limitedMessage, shareBase, unlockShare, type SharedThread } from '../shared/api';
import { ensureNoindex, setPageTitle } from '../shared/page';
import { Splash } from '../shared/Splash';
import '../shared/shared.css';

export const route = { path: '/s/:token', title: 'Conversation', public: true };

/** What the chat page takes: where its data lives, its heading, and whether anything may be changed. */
interface ThreadPageProps {
  base: string;
  title: string;
  readOnly: boolean;
}

type ThreadPageModule = { default?: ComponentType<ThreadPageProps>; ThreadPage?: ComponentType<ThreadPageProps> };

// Found by pattern, not by import: the chat page is its own piece and this file builds with or without it.
const threadPageLoader = Object.values(import.meta.glob<ThreadPageModule>('../thread/ThreadPage.tsx'))[0];

const ThreadPage = threadPageLoader
  ? lazy(async () => {
      const mod = await threadPageLoader();
      const page = mod.default ?? mod.ThreadPage;
      if (!page) throw new Error('ThreadPage.tsx exports no component');
      return { default: page };
    })
  : null;

const GONE = 'This link is no longer available. It may have expired or been turned off by the person who shared it.';
const CHAT_FAILED = 'The conversation could not be shown. Reload the page to try again.';

type View =
  | { kind: 'loading' }
  | { kind: 'gone' }
  | { kind: 'error'; message: string }
  | { kind: 'locked' }
  | { kind: 'open'; thread: SharedThread };

/** Shows a note instead of a blank page when the chat page fails to load or draw. */
class ChatBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <Gate title="Conversation" icon="alert"><Note tone="danger" icon="alert">{CHAT_FAILED}</Note></Gate>;
  }
}

/** The small centred card every state but the open conversation is drawn in. */
function Gate({ title, icon, children }: { title: string; icon: string; children: ReactNode }) {
  return (
    <div className="tt-shared__gate">
      <Container title={title} icon={icon}>{children}</Container>
    </div>
  );
}

function PasscodeForm({ token, onOpen, onGone }: { token: string; onOpen: (t: SharedThread) => void; onGone: () => void }) {
  const [passcode, setPasscode] = useState('');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState('');
  const [failure, setFailure] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !passcode) return;
    setBusy(true);
    setWrong('');
    setFailure('');
    const result = await unlockShare(token, passcode);
    setBusy(false);
    switch (result.kind) {
      case 'open': onOpen(result.thread); break;
      case 'gone': onGone(); break;
      case 'wrong': setWrong('Wrong passcode. Check it and try again.'); setPasscode(''); break;
      case 'limited': setFailure(limitedMessage(result.retryAfterSeconds)); break;
      case 'error': setFailure(result.message); break;
    }
  };

  return (
    <Gate title="Passcode needed" icon="lock">
      <form className="tt-shared__form" onSubmit={(e) => void submit(e)} noValidate>
        <p className="tt-shared__lead">This conversation is protected. Enter the passcode you were given to read it.</p>
        <TextField
          label="Passcode"
          type="password"
          name="passcode"
          value={passcode}
          onChange={(v) => { setPasscode(v); setWrong(''); }}
          error={wrong || undefined}
          autoComplete="off"
          autoFocus
          required
          disabled={busy}
        />
        {failure && <Note tone="danger" icon="alert">{failure}</Note>}
        <div className="fx-row">
          <Button tone="primary" icon="lock" type="submit" busy={busy} disabled={!passcode}>Open conversation</Button>
        </div>
      </form>
    </Gate>
  );
}

/**
 * A shared conversation, for someone who is not signed in: the one thread behind the link, read-only. A link that
 * is unknown, revoked or expired says so and nothing more; a protected one asks for its passcode first. Nothing here
 * leads into the admin area.
 */
export default function Shared({ params }: { params?: Readonly<Record<string, string | undefined>> }) {
  const routed = useParams();
  const token = params?.token ?? routed.token ?? '';
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => { ensureNoindex(); }, []);

  useEffect(() => {
    if (!token) { setView({ kind: 'gone' }); return; }
    const abort = new AbortController();
    setView({ kind: 'loading' });
    fetchShare(token, abort.signal).then(
      (found) => { if (!abort.signal.aborted) setView(found); },
      () => { /* aborted: a newer lookup owns the screen */ },
    );
    return () => abort.abort();
  }, [token, attempt]);

  const threadName = view.kind === 'open' ? view.thread.name : '';
  useEffect(() => setPageTitle(threadName || route.title), [threadName]);

  const onOpen = useCallback((thread: SharedThread) => setView({ kind: 'open', thread }), []);
  const onGone = useCallback(() => setView({ kind: 'gone' }), []);

  let body: ReactNode;
  switch (view.kind) {
    case 'loading':
      body = <div className="fx-empty" role="status" aria-live="polite">Loading…</div>;
      break;
    case 'gone':
      // a link that is wrong, expired or turned off opens nothing: the same splash every other visitor gets
      body = <Splash lead={GONE} next="/" />;
      break;
    case 'error':
      body = (
        <Gate title="Conversation" icon="alert">
          <div className="fx-stack">
            <Note tone="danger" icon="alert">{view.message}</Note>
            <div className="fx-row">
              <Button tone="primary" icon="refresh" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
            </div>
          </div>
        </Gate>
      );
      break;
    case 'locked':
      body = <PasscodeForm token={token} onOpen={onOpen} onGone={onGone} />;
      break;
    case 'open':
      body = ThreadPage ? (
        <ChatBoundary>
          <Suspense fallback={<div className="fx-empty" role="status" aria-live="polite">Loading…</div>}>
            <div className="tt-shared__thread">
              <ThreadPage base={shareBase(token)} title={view.thread.name || route.title} readOnly />
            </div>
          </Suspense>
        </ChatBoundary>
      ) : (
        <Gate title="Conversation" icon="alert"><Note tone="danger" icon="alert">{CHAT_FAILED}</Note></Gate>
      );
      break;
  }

  return <div className="tt-shared" data-share-state={view.kind}>{body}</div>;
}
