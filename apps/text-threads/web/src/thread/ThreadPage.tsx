import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { Button, Note } from '../axf/react';
import Bubble, { type AttachmentsProps } from './Bubble';
import DayDivider from './DayDivider';
import {
  EMPTY_WINDOW, appendPage, fetchPage, fetchPageWith, firstMessage, hasMessage, lastMessage, looksLikeGroup, pageRows, prependPage, resetWindow, sameId,
  type JumpTarget, type Message, type MessageId, type MessageWindow, type WindowPage,
} from './paging';
import './thread.css';

/**
 * The chat page of one conversation, for the admin (`base` = /api/threads/<id>) and for a shared link
 * (`base` = /api/share/<token>, `readOnly`).
 *
 * It opens at the newest messages and pages both ways as the reader scrolls: a sentinel above and below the list
 * asks for the next page before the edge is reached, the reader's place is kept when a page is added on top, and
 * pages far from the viewport are dropped from the DOM (they load again when scrolled back to), so a thread of
 * thousands of messages stays light on a phone.
 *
 * The page scrolls inside whatever already scrolls around it (the shell's main region, or the document).
 *
 * Two optional parts are picked up when their files exist:
 *   ./media/Attachments.tsx   default export, props {base, attachments}: inline photos, video and audio
 *                             (without it attachments are plain download links <base>/media/<id>)
 *   ./search/SearchBar.tsx    default export, props {base, onJump}: search and jump to a date
 *                             (without it the header shows the title alone)
 */

export interface ThreadPageProps {
  /** API root of the conversation, without a trailing slash. */
  base: string;
  /** The conversation's name. */
  title: string;
  /** A shared link: nothing on the page changes the conversation or leads out of it. */
  readOnly?: boolean;
  /** Group thread (incoming messages carry the sender's name). Left out, it is told from the messages. */
  isGroup?: boolean;
}

export interface ThreadPageHandle {
  /** Shows the messages around a moment (`{around}`, UTC ms) or one message (`{messageId}`), loading them if needed. */
  jumpTo: (target: JumpTarget) => Promise<void>;
}

/** What the optional search slot (src/thread/search/SearchBar.tsx) is given. */
export interface SearchBarProps {
  base: string;
  onJump: (target: JumpTarget) => void | Promise<void>;
}

export type { AttachmentsProps, JumpTarget };

const mediaSlot = import.meta.glob<{ default?: ComponentType<AttachmentsProps> }>('./media/Attachments.tsx', { eager: true });
const searchSlot = import.meta.glob<{ default?: ComponentType<SearchBarProps> }>('./search/SearchBar.tsx', { eager: true });
const Attachments = Object.values(mediaSlot)[0]?.default;
const SearchBar = Object.values(searchSlot)[0]?.default;

/** How far ahead of the edge (px of scroll distance, not a design size) the next page is asked for. */
const AHEAD = 900;
/** Scroll distance from the end that still counts as being at the newest message. */
const AT_END = 48;
const HIGHLIGHT_MS = 2600;

type Busy = 'first' | 'older' | 'newer' | 'jump' | null;
type AfterRender =
  | { type: 'end' }
  | { type: 'message'; id: MessageId }
  | { type: 'time'; at: number }
  | { type: 'keep'; id: string; top: number };

/** The element that scrolls the page: the nearest scrolling ancestor, else the document. */
function scrollerOf(el: HTMLElement | null): HTMLElement {
  for (let p = el?.parentElement ?? null; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

const isDocument = (s: HTMLElement) => s === document.scrollingElement || s === document.documentElement;

/** Top and bottom of the scroller's visible box, in viewport coordinates. */
function viewOf(s: HTMLElement): { top: number; bottom: number } {
  if (isDocument(s)) return { top: 0, bottom: window.innerHeight };
  const r = s.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom };
}

interface PageViewProps {
  base: string;
  page: WindowPage;
  prev?: Message;
  next?: Message;
  showSender: boolean;
  highlight: string | null;
}

/** One page of rows. Memoised: a page that did not change is not rendered again when another is added or dropped. */
const PageView = memo(function PageView({ base, page, prev, next, showSender, highlight }: PageViewProps) {
  const rows = useMemo(() => pageRows(page.messages, prev, next), [page.messages, prev, next]);
  return (
    <>
      {rows.map((row) => row.type === 'day'
        ? <DayDivider key={row.key} at={row.at} dayKey={row.dayKey} />
        : (
          <Bubble
            key={row.key}
            base={base}
            message={row.message}
            showSender={showSender}
            firstOfRun={row.firstOfRun}
            lastOfRun={row.lastOfRun}
            highlighted={highlight !== null && highlight === String(row.message.id)}
            Attachments={Attachments}
          />
        ))}
    </>
  );
});

const ThreadPage = forwardRef<ThreadPageHandle, ThreadPageProps>(function ThreadPage({ base, title, readOnly = false, isGroup }, ref) {
  const [win, setWin] = useState<MessageWindow>(EMPTY_WINDOW);
  const [busy, setBusy] = useState<Busy>('first');
  const [error, setError] = useState<{ where: Exclude<Busy, null>; message: string } | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const [group, setGroup] = useState(false);

  const rootRef = useRef<HTMLElement | null>(null);
  const headRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const topRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);

  const winRef = useRef(win);
  winRef.current = win;
  /** One request at a time: a second sentinel waits for the first to finish. */
  const lock = useRef(false);
  /** Bumped by every reset (first load, jump, another thread): answers of an older generation are dropped. */
  const gen = useRef(0);
  const abort = useRef<AbortController | null>(null);
  /** What to do with the scroll position once the next window is in the DOM. */
  const after = useRef<AfterRender | null>(null);
  /** At the newest message: stay there while late media makes the list taller. */
  const stick = useRef(true);
  const highlightTimer = useRef<number | undefined>(undefined);
  /** The last jump asked for, so a failed one can be tried again. */
  const lastJump = useRef<JumpTarget | null>(null);

  const scroller = useCallback((): HTMLElement => {
    if (!scrollerRef.current || !scrollerRef.current.isConnected) scrollerRef.current = scrollerOf(rootRef.current);
    return scrollerRef.current;
  }, []);

  /** The first message on screen and where it sits, so it can be put back after the list changes above it. */
  const capture = useCallback((): AfterRender | null => {
    const list = listRef.current;
    if (!list) return null;
    const top = Math.max(viewOf(scroller()).top, headRef.current?.getBoundingClientRect().bottom ?? 0);
    for (const el of list.querySelectorAll<HTMLElement>('[data-mid]')) {
      const r = el.getBoundingClientRect();
      if (r.bottom > top) return { type: 'keep', id: el.dataset.mid ?? '', top: r.top };
    }
    return null;
  }, [scroller]);

  const flash = useCallback((id: MessageId) => {
    window.clearTimeout(highlightTimer.current);
    setHighlight(String(id));
    highlightTimer.current = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
  }, []);

  const messageEl = useCallback((id: MessageId): HTMLElement | null => {
    const want = String(id);
    for (const el of listRef.current?.querySelectorAll<HTMLElement>('[data-mid]') ?? []) if (el.dataset.mid === want) return el;
    return null;
  }, []);

  /** Scrolls one message into the visible part of the page: centred, or just under the header. */
  const reveal = useCallback((el: HTMLElement, where: 'center' | 'start') => {
    const s = scroller();
    const view = viewOf(s);
    const top = Math.max(view.top, headRef.current?.getBoundingClientRect().bottom ?? view.top);
    const r = el.getBoundingClientRect();
    const room = view.bottom - top;
    const target = where === 'center' && r.height < room ? top + (room - r.height) / 2 : top + Math.min(room / 6, r.height);
    s.scrollTop += r.top - target;
  }, [scroller]);

  const toEnd = useCallback(() => {
    const s = scroller();
    s.scrollTop = s.scrollHeight;
  }, [scroller]);

  const fail = useCallback((where: Exclude<Busy, null>, e: unknown) => {
    setError({ where, message: e instanceof Error && e.message ? e.message : 'The messages could not be loaded.' });
  }, []);

  /** Replaces the window with one page: the newest (`query` empty), or the page a jump asks for. */
  const reset = useCallback(async (where: 'first' | 'jump', load: (signal: AbortSignal) => ReturnType<typeof fetchPage>, then: AfterRender) => {
    const mine = ++gen.current;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    lock.current = true;
    setBusy(where);
    setError(null);
    try {
      const page = await load(ctl.signal);
      if (mine !== gen.current) return;
      after.current = then;
      setWin((w) => resetWindow(page, w.seq));
    } catch (e) {
      if (mine !== gen.current) return;
      fail(where, e);
    } finally {
      if (mine === gen.current) {
        lock.current = false;
        setBusy(null);
      }
    }
  }, [fail]);

  const loadNewest = useCallback(() => reset('first', (signal) => fetchPage(base, {}, signal), { type: 'end' }), [base, reset]);

  const more = useCallback(async (where: 'older' | 'newer') => {
    const w = winRef.current;
    const edge = where === 'older' ? firstMessage(w) : lastMessage(w);
    if (lock.current || !edge || !(where === 'older' ? w.hasMoreBefore : w.hasMoreAfter)) return;
    const mine = gen.current;
    lock.current = true;
    setBusy(where);
    try {
      const page = await fetchPage(base, where === 'older' ? { before: edge.id } : { after: edge.id }, abort.current?.signal);
      if (mine !== gen.current) return;
      after.current = capture();
      setWin((cur) => (where === 'older' ? prependPage(cur, page) : appendPage(cur, page)));
    } catch (e) {
      if (mine !== gen.current) return;
      fail(where, e);
    } finally {
      if (mine === gen.current) {
        lock.current = false;
        setBusy(null);
      }
    }
  }, [base, capture, fail]);

  const jumpTo = useCallback(async (target: JumpTarget) => {
    lastJump.current = target;
    if ('messageId' in target) {
      const el = hasMessage(winRef.current, target.messageId) ? messageEl(target.messageId) : null;
      if (el) {
        stick.current = false;
        reveal(el, 'center');
        flash(target.messageId);
        return;
      }
      const { messageId, around } = target;
      await reset('jump', (signal) => fetchPageWith(base, messageId, around, signal), { type: 'message', id: messageId });
      return;
    }
    const at = target.around;
    if (!Number.isFinite(at)) return;
    await reset('jump', (signal) => fetchPage(base, { around: at }, signal), { type: 'time', at });
  }, [base, flash, messageEl, reset, reveal]);

  useImperativeHandle(ref, () => ({ jumpTo }), [jumpTo]);

  const toLatest = useCallback(() => {
    if (winRef.current.hasMoreAfter) {
      void loadNewest();
      return;
    }
    stick.current = true;
    toEnd();
  }, [loadNewest, toEnd]);

  // first load, and again when the page is pointed at another conversation
  useEffect(() => {
    setWin(EMPTY_WINDOW);
    setGroup(false);
    setHighlight(null);
    stick.current = true;
    void loadNewest();
    return () => {
      gen.current += 1;
      abort.current?.abort();
      lock.current = false;
      window.clearTimeout(highlightTimer.current);
    };
  }, [loadNewest]);

  // a thread seen to be a group stays one while other pages are in the window
  useEffect(() => {
    if (isGroup === undefined && !group && looksLikeGroup(win)) setGroup(true);
  }, [win, group, isGroup]);
  const showSender = isGroup ?? group;

  // the window changed: put the scroll position where the change wants it, before the browser paints
  useLayoutEffect(() => {
    const todo = after.current;
    after.current = null;
    if (!todo) return;
    if (todo.type === 'end') {
      stick.current = true;
      toEnd();
      return;
    }
    if (todo.type === 'keep') {
      const el = messageEl(todo.id);
      if (el) scroller().scrollTop += el.getBoundingClientRect().top - todo.top;
      return;
    }
    stick.current = false;
    if (todo.type === 'message') {
      const el = messageEl(todo.id);
      if (el) {
        reveal(el, 'center');
        flash(todo.id);
      }
      return;
    }
    // a moment: the first message at or after it, else the last one before it
    let hit: Message | undefined;
    for (const p of win.pages) {
      hit = p.messages.find((m) => m.sentAt >= todo.at);
      if (hit) break;
    }
    hit ??= lastMessage(win);
    const el = hit ? messageEl(hit.id) : null;
    if (hit && el) {
      reveal(el, 'start');
      flash(hit.id);
    }
  }, [win, flash, messageEl, reveal, scroller, toEnd]);

  // the sentinels: ask for the next page a little before either edge comes into view
  useEffect(() => {
    if (busy || error || !win.pages.length || typeof IntersectionObserver === 'undefined') return;
    const s = scroller();
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        void more(entry.target === topRef.current ? 'older' : 'newer');
      }
    }, { root: isDocument(s) ? null : s, rootMargin: `${AHEAD}px 0px` });
    if (win.hasMoreBefore && topRef.current) io.observe(topRef.current);
    if (win.hasMoreAfter && bottomRef.current) io.observe(bottomRef.current);
    return () => io.disconnect();
  }, [win, busy, error, more, scroller]);

  // where the reader is: at the newest message (stay there while media loads in) or away from it
  useEffect(() => {
    const s = scroller();
    const target: HTMLElement | Window = isDocument(s) ? window : s;
    let frame = 0;
    const read = () => {
      frame = 0;
      const atEnd = s.scrollHeight - s.scrollTop - s.clientHeight <= AT_END;
      stick.current = atEnd && !winRef.current.hasMoreAfter;
      setAway(!stick.current && winRef.current.pages.length > 0);
    };
    const onScroll = () => { frame ||= window.requestAnimationFrame(read); };
    target.addEventListener('scroll', onScroll, { passive: true });
    const list = listRef.current;
    const ro = typeof ResizeObserver !== 'undefined' && list
      ? new ResizeObserver(() => { if (stick.current && !winRef.current.hasMoreAfter) s.scrollTop = s.scrollHeight; })
      : null;
    if (ro && list) ro.observe(list);
    return () => {
      target.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
      ro?.disconnect();
    };
  }, [scroller]);

  const retry = useCallback(() => {
    const where = error?.where;
    setError(null);
    if (where === 'jump' && lastJump.current) void jumpTo(lastJump.current);
    else if (where === 'first' || where === 'jump') void loadNewest();
    // older / newer: clearing the error re-arms the sentinels
  }, [error, jumpTo, loadNewest]);

  const empty = !win.pages.length;
  const errorNote = error && (
    <div className="tt-thread__note" role="alert">
      <Note tone="danger">{error.message}</Note>
      <Button size="sm" icon="refresh" onClick={retry}>Try again</Button>
    </div>
  );

  return (
    <section
      ref={rootRef}
      className="tt-thread"
      aria-label={title}
      data-readonly={readOnly ? '' : undefined}
      data-group={showSender ? '' : undefined}
      aria-busy={busy !== null}
    >
      <header ref={headRef} className="tt-thread__head">
        <h1 className="tt-thread__title" title={title}>{title}</h1>
        {SearchBar && <div className="tt-thread__search"><SearchBar base={base} onJump={jumpTo} /></div>}
      </header>

      {empty && busy && <div className="fx-empty" role="status" aria-live="polite">Loading the conversation…</div>}
      {empty && !busy && !error && <div className="fx-empty" role="status">This conversation has no messages.</div>}
      {error && (empty || error.where !== 'newer') && errorNote}

      {!empty && (
        <>
          <div ref={topRef} className="tt-thread__edge" data-edge="top" role="status" aria-live="polite">
            {win.hasMoreBefore
              ? <span data-on={busy === 'older' ? '' : undefined}>Loading earlier messages…</span>
              : <span data-on="">Start of the conversation</span>}
          </div>
          <div ref={listRef} className="tt-thread__list" role="list" aria-label="Messages">
            {win.pages.map((page, i) => {
              const before = win.pages[i - 1]?.messages;
              return (
                <PageView
                  key={page.key}
                  base={base}
                  page={page}
                  prev={before?.[before.length - 1]}
                  next={win.pages[i + 1]?.messages[0]}
                  showSender={showSender}
                  highlight={highlight !== null && page.messages.some((m) => sameId(m.id, highlight)) ? highlight : null}
                />
              );
            })}
          </div>
          <div ref={bottomRef} className="tt-thread__edge" data-edge="bottom" role="status" aria-live="polite">
            {win.hasMoreAfter && <span data-on={busy === 'newer' ? '' : undefined}>Loading later messages…</span>}
          </div>
          {error?.where === 'newer' && errorNote}
          <div className="tt-thread__latest" data-on={away ? '' : undefined}>
            <Button tone="primary" icon="chevron-down" tabIndex={away ? 0 : -1} aria-hidden={!away} onClick={toLatest}>Latest</Button>
          </div>
        </>
      )}
    </section>
  );
});

export default ThreadPage;
