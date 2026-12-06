import { memo, type ComponentType } from 'react';
import { Icon } from '../axf/react';
import { easternFull, easternTime, formatSize, isoTime, mediaUrl, senderLabel, type Attachment, type Message } from './paging';

/** What the optional media slot (src/thread/media/Attachments.tsx) is given. */
export interface AttachmentsProps {
  base: string;
  attachments: Attachment[];
}

/** Attachments without the media slot: plain download links. */
export function AttachmentLinks({ base, attachments }: AttachmentsProps) {
  return (
    <ul className="tt-thread__files">
      {attachments.map((a) => (
        <li key={String(a.id)}>
          <a className="tt-thread__file" href={mediaUrl(base, a.id)} target="_blank" rel="noopener noreferrer" download={a.filename ?? undefined}>
            <Icon name="download" />
            <span className="tt-thread__file-name">{a.filename || a.contentType || 'Attachment'}</span>
            {a.size > 0 && <span className="tt-thread__file-size">{formatSize(a.size)}</span>}
          </a>
        </li>
      ))}
    </ul>
  );
}

export interface BubbleProps {
  base: string;
  message: Message;
  /** Group thread: incoming runs carry the sender's name. */
  showSender: boolean;
  /** First / last message of a run from one sender (name on the first, tail and time on the last). */
  firstOfRun: boolean;
  lastOfRun: boolean;
  /** The message a jump landed on. */
  highlighted?: boolean;
  /** The media slot when it is built in, else the download links. */
  Attachments?: ComponentType<AttachmentsProps>;
}

/** One message: out on the right, in on the left. */
function Bubble({ base, message, showSender, firstOfRun, lastOfRun, highlighted, Attachments = AttachmentLinks }: BubbleProps) {
  const out = message.direction === 'out';
  const sender = out ? 'You' : senderLabel(message);
  const named = showSender && !out && firstOfRun;
  const hasFiles = message.attachments.length > 0;
  const empty = !message.body && !hasFiles;
  return (
    <div
      className="tt-thread__msg"
      role="listitem"
      data-mid={String(message.id)}
      data-dir={out ? 'out' : 'in'}
      data-first={firstOfRun ? '' : undefined}
      data-last={lastOfRun ? '' : undefined}
      data-highlight={highlighted ? '' : undefined}
    >
      {named ? <div className="tt-thread__sender">{sender}</div> : <span className="tt-thread__sr">{sender}: </span>}
      <div className="tt-thread__bubble">
        {hasFiles && <div className="tt-thread__media"><Attachments base={base} attachments={message.attachments} /></div>}
        {message.body && <div className="tt-thread__body">{message.body}</div>}
        {empty && <div className="tt-thread__body tt-thread__body--empty">Empty message</div>}
      </div>
      <time className="tt-thread__time" dateTime={isoTime(message.sentAt)} title={easternFull(message.sentAt)}>{easternTime(message.sentAt)}</time>
    </div>
  );
}

export default memo(Bubble);
