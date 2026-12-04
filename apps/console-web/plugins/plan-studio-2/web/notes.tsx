/**
 * Plan Studio 2.0: an item's notes, clamped. Long notes show their first few lines (CSS line clamp, 4 lines) with a
 * Show more button; short notes show whole. With `edit`, Show more opens the notes field instead, so a long note never
 * pushes the editor (on a phone it sits under the tree) down the page until it is asked for.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@console/axf/react';

const B = 'axp-plan-studio-2';
/** A note counts as long past this many lines or characters (the clamp is 4 lines; a long line wraps). */
const LONG_LINES = 4;
const LONG_CHARS = 280;
export const isLongNote = (text: string) => text.length > LONG_CHARS || text.split('\n').length > LONG_LINES;

export function ClampedNotes({ text, id, className = '', edit }: { text: string; id: string; className?: string; edit?: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [id]); // another item picked: clamp again
  const body = text.trim();
  const long = isLongNote(body);
  if (edit && (open || !long)) {
    return <>{edit}{long && <div><Button size="sm" tone="quiet" icon="chevron-up" onClick={() => setOpen(false)}>Show less</Button></div>}</>;
  }
  if (!body) return null;
  return (
    <div className={`${B}__notes-box`}>
      <p className={[`${B}__notes`, className, long && !open && `${B}__notes--clamped`].filter(Boolean).join(' ')}>{body}</p>
      {long && <div><Button size="sm" tone="quiet" icon={open ? 'chevron-up' : 'chevron-down'} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</Button></div>}
    </div>
  );
}
