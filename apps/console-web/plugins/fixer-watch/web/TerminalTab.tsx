/**
 * Fixer watch: the Terminal tab. The session's raw output as it is written, like a terminal.
 *
 * Every `output` event is one chunk, drawn in order. What was typed into the session (`in`) and error output (`err`)
 * are marked; colour escapes are taken out, the text is otherwise as written. The view follows the newest line until
 * the reader scrolls up, and follows again from "Follow" or by scrolling back to the end. "Show in terminal" on a
 * tree row lands here on the row's first chunk; the chunks of the selected row are marked. Older output than the
 * buffer holds is read from the server on demand.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button, useRuntime } from '@console/axf/react';
import type { Chunk } from './fixerRun';
import type { Feed } from './useFixerStream';

// Colour and cursor escapes: a terminal would act on them, a page shows the text.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
export const plainText = (s: string): string => s.replace(ANSI, '').replace(/\r(?!\n)/g, '\n');

const NEAR_END_PX = 48;

/** Keep a scroll box on its last line while `following`; scrolling up stops it, scrolling back to the end resumes. */
export function useFollowTail(count: number): { box: RefObject<HTMLDivElement>; following: boolean; follow: () => void; onScroll: () => void; pause: () => void } {
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const toEnd = useCallback(() => { const el = box.current; if (el) el.scrollTop = el.scrollHeight; }, []);
  useLayoutEffect(() => { if (following) toEnd(); }, [count, following, toEnd]);
  const onScroll = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END_PX;
    setFollowing((was) => (was === atEnd ? was : atEnd));
  }, []);
  const follow = useCallback(() => { setFollowing(true); toEnd(); }, [toEnd]);
  const pause = useCallback(() => setFollowing(false), []);
  return { box, following, follow, onScroll, pause };
}

const Line = memo(function Line({ chunk, marked }: { chunk: Chunk; marked: boolean }) {
  return <span className={`axp-fixer-watch__chunk is-${chunk.stream}${marked ? ' is-marked' : ''}`} data-seq={chunk.seq}>{plainText(chunk.text)}</span>;
});

export function TerminalTab({ chunks, hasOlder, feed, selected, jump, onLoadOlder }: {
  chunks: Chunk[]; hasOlder: boolean; feed: Feed; selected: string; jump: { seq: number; n: number } | null; onLoadOlder: () => Promise<void>;
}) {
  const rt = useRuntime();
  const { box, following, follow, onScroll, pause } = useFollowTail(chunks.length);
  const [loading, setLoading] = useState(false);
  const last = chunks[chunks.length - 1]?.seq ?? 0;

  // "Show in terminal": the first chunk at or after the row's seq, brought to the top of the box.
  useEffect(() => {
    if (!jump || !box.current) return;
    const target = chunks.find((c) => c.seq >= jump.seq);
    const el = target ? box.current.querySelector<HTMLElement>(`[data-seq="${target.seq}"]`) : null;
    if (!el) return;
    pause();
    box.current.scrollTop = el.offsetTop - box.current.offsetTop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.n]);

  const loadOlder = async () => {
    const el = box.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    setLoading(true);
    pause();
    try { await onLoadOlder(); } finally { setLoading(false); }
    requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
  };
  const copyAll = () => {
    const text = chunks.map((c) => plainText(c.text)).join('');
    void navigator.clipboard?.writeText(text).then(() => rt.toast('Copied the terminal output.', 'success', 'Fixer Watch'), () => rt.toast('Could not copy: the browser refused the clipboard.', 'danger', 'Fixer Watch'));
  };

  return (
    <div className="axp-fixer-watch__pane axp-fixer-watch__pane--terminal" data-axf-target="pane:fixer-watch.terminal">
      <div className="axp-fixer-watch__bar" role="toolbar" aria-label="Terminal">
        <Button size="sm" tone={following ? 'primary' : 'neutral'} icon="arrow-right" aria-pressed={following} id="follow" title={following ? 'Following the newest output' : 'Jump to the newest output and follow it'} onClick={follow}>Follow</Button>
        <Button size="sm" tone="quiet" icon="copy" disabled={!chunks.length} id="copy-output" onClick={copyAll}>Copy</Button>
        <span className="axp-fixer-watch__barnote fx-small fx-muted" role="status">{chunks.length ? `${chunks.length.toLocaleString('en-US')} chunks · up to #${last}` : ''}</span>
      </div>
      <div ref={box} className="axp-fixer-watch__screen" role="log" aria-label="Fixer output" aria-live="off" tabIndex={0} onScroll={onScroll} data-fx-ctx-ignore>
        {hasOlder && (
          <div className="axp-fixer-watch__older">
            <Button size="sm" tone="quiet" icon="chevron-up" busy={loading} id="load-earlier" onClick={() => void loadOlder()}>Load earlier output</Button>
          </div>
        )}
        {chunks.length === 0
          ? <p className="axp-fixer-watch__empty fx-small fx-muted">{feed === 'none' ? 'The fixer has not run yet. Its output shows here the moment it starts.' : feed === 'ended' ? 'This run wrote no output.' : 'Waiting for output…'}</p>
          : <pre className="axp-fixer-watch__out">{chunks.map((c) => <Line key={c.seq} chunk={c} marked={!!selected && c.node === selected} />)}</pre>}
      </div>
    </div>
  );
}
