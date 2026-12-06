import { memo } from 'react';
import { easternDay, isoTime } from './paging';

/** The line between two days of a conversation: "Monday, March 4, 2024" (Eastern). */
function DayDivider({ at, dayKey }: { at: number; dayKey: string }) {
  return (
    <div className="tt-thread__day" role="separator" data-day={dayKey}>
      <time className="tt-thread__day-label" dateTime={isoTime(at)}>{easternDay(at)}</time>
    </div>
  );
}

export default memo(DayDivider);
