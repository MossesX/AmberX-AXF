/**
 * Search and jump-to-date bar for the thread page (admin and share link alike).
 *
 * The chat page loads this file by glob and renders it above the messages:
 *
 *   <SearchBar base="/api/threads/42" onJump={...} />     or base="/api/share/<token>"
 *
 * - Search: typing (debounced) asks GET <base>/search?q= and lists the matches, newest data as the server orders it,
 *   each with its sender, Eastern date and time and a snippet with the match highlighted. Tapping one calls
 *   onJump({messageId}) and closes the list.
 * - Jump to date: picking a day calls onJump({around}) with the UTC ms of 00:00 that day in America/New_York.
 *
 * On a wide screen the results drop down under the bar; on a phone the search opens as a bottom sheet (framework
 * dialog surface in sheet form, portalled to the body so no transformed ancestor clips it) with its own field, so the
 * keyboard and the list share the screen. Controls are the
 * framework's TextField (search and date) and Button / IconButton; the CSS here only lays out.
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button, IconButton, Note, TextField } from '../../axf/react';
import { MIN_QUERY, searchMessages, type SearchHit } from './api';
import { easternDay, easternDayStart, formatEasternDate, formatEasternTime, highlight, parseDay, snippet } from './eastern';
import './SearchBar.css';

export type JumpTarget = { messageId: number } | { around: number };

export interface SearchBarProps {
  /** The thread's API root: /api/threads/<id> or /api/share/<token>. */
  base: string;
  onJump: (target: JumpTarget) => void;
}

const DEBOUNCE_MS = 300;
/** A date input reports every edit while someone types a year by hand; wait for the typing to settle. */
const DATE_SETTLE_MS = 450;
/** Text messages predate this by nothing useful; it stops "0002-03-08" mid-typing from jumping to year 2. */
const EARLIEST_YEAR = 1990;
const PHONE_QUERY = '(max-width: 40rem)';

type Status = 'idle' | 'loading' | 'done' | 'error';

function useIsPhone(): boolean {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(PHONE_QUERY).matches;
  const [phone, setPhone] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia(PHONE_QUERY);
    const on = () => setPhone(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

function senderLabel(hit: SearchHit): string {
  if (hit.senderName) return hit.senderName;
  return hit.direction === 'out' || hit.direction === 'sent' ? 'Sent' : 'Received';
}

function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlight(text, query).map((p, i) => (p.hit ? <mark key={i} className="tt-search__mark">{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

interface ResultsProps {
  query: string;
  status: Status;
  error: string;
  hits: SearchHit[];
  onPick: (hit: SearchHit) => void;
  listId: string;
}

function Results({ query, status, error, hits, onPick, listId }: ResultsProps) {
  const q = query.trim();
  let line = '';
  if (q.length < MIN_QUERY) line = `Type at least ${MIN_QUERY} letters to search.`;
  else if (status === 'loading' && !hits.length) line = 'Searching…';
  else if (status === 'done' && !hits.length) line = 'No messages match.';
  else if (hits.length) line = hits.length === 1 ? '1 message' : `${hits.length.toLocaleString('en-US')} messages`;
  return (
    <div className="tt-search__results fx-stack fx-stack--xs">
      {status === 'error' ? (
        <Note tone="danger">{error}</Note>
      ) : (
        <p className="tt-search__status" role="status" aria-live="polite">{line}</p>
      )}
      {hits.length > 0 && (
        <ul className="fx-menu tt-search__list" id={listId} aria-label="Matching messages">
          {hits.map((hit) => (
            <li key={hit.id}>
              <button type="button" className="fx-menu__item tt-search__hit" onClick={() => onPick(hit)}>
                <span className="tt-search__hit-body">
                  <span className="tt-search__meta">
                    <span className="tt-search__who">{senderLabel(hit)}</span>
                    <time className="tt-search__when" dateTime={new Date(hit.sentAt).toISOString()}>
                      {formatEasternDate(hit.sentAt)} · {formatEasternTime(hit.sentAt)}
                    </time>
                  </span>
                  <span className="tt-search__text">
                    {hit.body ? <Highlighted text={snippet(hit.body, q)} query={q} /> : <em>(attachment)</em>}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function SearchBar({ base, onJump }: SearchBarProps) {
  const phone = useIsPhone();
  const listId = useId();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  // Debounced search; a newer query aborts the request still in flight.
  useEffect(() => {
    const q = query.trim();
    if (q.length < MIN_QUERY) {
      setHits([]);
      setStatus('idle');
      setError('');
      return;
    }
    const ctrl = new AbortController();
    setStatus('loading');
    const timer = window.setTimeout(() => {
      searchMessages(base, q, ctrl.signal).then(
        (found) => {
          setHits(found);
          setStatus('done');
          setError('');
        },
        (e: unknown) => {
          if (ctrl.signal.aborted) return;
          setHits([]);
          setStatus('error');
          setError(e instanceof Error ? e.message : String(e));
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [base, query]);

  // Jump once a typed or picked day has settled.
  useEffect(() => {
    const d = parseDay(day);
    if (!d || d.year < EARLIEST_YEAR) return;
    const timer = window.setTimeout(() => {
      const around = easternDayStart(day);
      if (around != null) onJump({ around });
    }, DATE_SETTLE_MS);
    return () => window.clearTimeout(timer);
    // onJump is the caller's; a new function identity alone must not jump again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  // Wide screen: clicking outside the bar closes the dropdown.
  useEffect(() => {
    if (!open || phone) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open, phone]);

  useEffect(() => {
    if (open && phone) sheetRef.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [open, phone]);

  const close = useCallback(() => setOpen(false), []);

  const pick = (hit: SearchHit) => {
    setOpen(false);
    // The date field follows the result, so "jump to date" starts from where the reader now is.
    setDay(easternDay(hit.sentAt));
    onJump({ messageId: hit.id });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
    }
  };

  const changeQuery = (v: string) => {
    setQuery(v);
    if (!phone) setOpen(true);
  };

  const showDropdown = open && !phone && query.trim().length > 0;

  return (
    <div ref={rootRef} className="tt-search" role="search" aria-label="Search this conversation" onKeyDown={onKeyDown}>
      <div className="tt-search__bar">
        <div
          className="tt-search__query"
          onFocusCapture={() => {
            if (phone) setOpen(true);
            else if (query.trim()) setOpen(true);
          }}
        >
          <TextField label="Search" type="search" value={query} onChange={changeQuery} placeholder="Words in a message" />
        </div>
        <TextField className="tt-search__date" label="Jump to date" type="date" value={day} onChange={setDay} />
      </div>

      {showDropdown && (
        <div className="fx-popover tt-search__panel">
          <Results query={query} status={status} error={error} hits={hits} onPick={pick} listId={listId} />
        </div>
      )}

      {open && phone && createPortal(
        <div data-fx-dialog="sheet" className="tt-search__sheet-host">
          <div className="fx-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
            <div ref={sheetRef} className="fx-dialog tt-search__sheet" role="dialog" aria-modal="true" aria-label="Search this conversation" onKeyDown={onKeyDown}>
              <header className="fx-dialog__head">
                <h2>Search</h2>
                <IconButton icon="x" label="Close search" onClick={close} />
              </header>
              <div className="fx-dialog__body fx-stack">
                <TextField label="Search" type="search" value={query} onChange={setQuery} placeholder="Words in a message" />
                <Results query={query} status={status} error={error} hits={hits} onPick={pick} listId={listId} />
                {query && (
                  <Button tone="ghost" size="sm" icon="x" onClick={() => setQuery('')}>
                    Clear search
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
