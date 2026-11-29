/**
 * Fixer watch: the Plain English tab. What the fixer is doing, in everyday words: no commands, no paths, no jargon.
 *
 * One line per `say` event, oldest first, with its time and a mark for its tone (good news, a warning, bad news).
 * A line about a tree row is a button: it opens the Plan tree on that row. The view follows the newest line until
 * the reader scrolls up.
 */
import { Button, Icon } from '@console/axf/react';
import { formatTime } from './format';
import type { Say, Tone } from './fixerRun';
import { useFollowTail } from './TerminalTab';
import type { Feed } from './useFixerStream';

const TONE_ICON: Record<Tone, string> = { info: 'info', good: 'check-circle', warn: 'alert', bad: 'x-circle' };
const TONE_WORD: Record<Tone, string> = { info: '', good: 'Good news: ', warn: 'Warning: ', bad: 'Problem: ' };

export function PlainTab({ says, feed, onShowRow }: { says: Say[]; feed: Feed; onShowRow: (id: string) => void }) {
  const { box, following, follow, onScroll } = useFollowTail(says.length);
  return (
    <div className="axp-fixer-watch__pane axp-fixer-watch__pane--plain" data-axf-target="pane:fixer-watch.plain">
      <div className="axp-fixer-watch__bar" role="toolbar" aria-label="Plain English">
        <Button size="sm" tone={following ? 'primary' : 'neutral'} icon="arrow-right" aria-pressed={following} id="follow-plain" title={following ? 'Following the newest line' : 'Jump to the newest line and follow it'} onClick={follow}>Follow</Button>
        <span className="axp-fixer-watch__barnote fx-small fx-muted" role="status">{says.length ? `${says.length} line${says.length === 1 ? '' : 's'}` : ''}</span>
      </div>
      <div ref={box} className="axp-fixer-watch__feed" role="log" aria-label="What the fixer is doing" aria-live="polite" tabIndex={0} onScroll={onScroll}>
        {says.length === 0
          ? <p className="axp-fixer-watch__empty fx-small fx-muted">{feed === 'none' ? 'The fixer has not run yet. This tab will say what it is doing, in plain words.' : feed === 'ended' ? 'This run said nothing.' : 'Waiting for the fixer to say what it is doing…'}</p>
          : (
            <ol className="axp-fixer-watch__says">
              {says.map((s) => (
                <li key={s.seq} className={`axp-fixer-watch__say is-${s.tone}`} data-seq={s.seq}>
                  <time className="axp-fixer-watch__saytime fx-small fx-muted" dateTime={s.at}>{formatTime(s.at)}</time>
                  <span className="axp-fixer-watch__sayicon" aria-hidden="true"><Icon name={TONE_ICON[s.tone]} size={14} /></span>
                  {s.node
                    ? <button type="button" data-fx-row className="axp-fixer-watch__saytext" data-axf-target={`row:fixer-watch.say.${s.seq}`} title="Show this in the plan tree" onClick={() => onShowRow(s.node)}><span className="axp-fixer-watch__sr">{TONE_WORD[s.tone]}</span>{s.text}</button>
                    : <p className="axp-fixer-watch__saytext"><span className="axp-fixer-watch__sr">{TONE_WORD[s.tone]}</span>{s.text}</p>}
                </li>
              ))}
            </ol>
          )}
      </div>
    </div>
  );
}
