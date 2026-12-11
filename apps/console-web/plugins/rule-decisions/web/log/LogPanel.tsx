/**
 * A regular log panel with the console's default look: a card with a refresh action, a filter row (search, who) and
 * one line per event (time · tag · who · subject · text), newest first; a line opens to its detail rows.
 *
 * Deliberately not built on a log library (there is none yet). Its props are the guess at what that library will
 * take: lines in the LogLine shape (log-core.d.mts), loading / error state and a refresh. Nothing in here knows
 * about rule decisions; RuleDecisionLog.tsx feeds it. See the plugin README, "Rule decision log".
 */
import { useMemo, useState } from 'react';
import { Button, Container, Note, SelectField, TextField } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { filterLog, whoList, type LogLine } from './log-core.mjs';
import './log.css';

export interface LogPanelProps {
  title: string;
  icon?: string;
  /** null while the first load is running */
  lines: LogLine[] | null;
  error?: string;
  onRefresh?: () => void;
  /** what `subject` is called in this log (column title and search hint), e.g. "Rule" */
  subjectLabel?: string;
  /** sentence for an empty log */
  emptyText?: string;
  /** at most this many lines drawn before "Show more" (default 200) */
  pageSize?: number;
}

const fmtTime = (at: number) => (at ? new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');

export function LogPanel({ title, icon = 'list', lines, error, onRefresh, subjectLabel = 'Subject', emptyText = 'Nothing logged yet.', pageSize = 200 }: LogPanelProps) {
  const [q, setQ] = useState('');
  const [who, setWho] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(pageSize);
  const shown = useMemo(() => (lines ? filterLog(lines, { q, who }) : []), [lines, q, who]);
  const people = useMemo(() => (lines ? whoList(lines) : []), [lines]);

  return (
    <Container title={title} icon={icon} className="axp-rule-decisions-log"
      actions={onRefresh ? <Button size="sm" tone="ghost" icon="refresh" onClick={onRefresh} aria-label={`Refresh ${title}`}>Refresh</Button> : undefined}>
      {error && <Note tone="warning">{error}</Note>}
      {lines === null && !error && <LoadingSkeleton rows={4} label={`Loading ${title}`} />}
      {lines && lines.length === 0 && !error && <EmptyState icon="list" compact>{emptyText}</EmptyState>}
      {lines && lines.length > 0 && (
        <>
          <div className="axp-rule-decisions-log__filters">
            <TextField label="Search" type="search" value={q} onChange={(v) => { setQ(v); setLimit(pageSize); }} placeholder={`Text, ${subjectLabel.toLowerCase()}, who…`} />
            <SelectField label="Who" value={who} empty="Everyone" options={people.map((p) => ({ value: p, label: p }))} onChange={(v) => { setWho(v); setLimit(pageSize); }} />
          </div>
          <p className="fx-muted fx-small axp-rule-decisions-log__count" aria-live="polite">
            {shown.length === lines.length ? `${lines.length} ${lines.length === 1 ? 'entry' : 'entries'}` : `${shown.length} of ${lines.length} entries`}
          </p>
          {shown.length === 0 && <EmptyState icon="search" compact>No entries match.</EmptyState>}
          <ol className="axp-rule-decisions-log__lines" aria-label={title}>
            {shown.slice(0, limit).map((l) => {
              const isOpen = open === l.id;
              const canOpen = l.detail.length > 0;
              return (
                <li key={l.id} className={`axp-rule-decisions-log__line is-${l.level}${isOpen ? ' is-open' : ''}`}>
                  <span className="axp-rule-decisions-log__time">{fmtTime(l.at)}</span>
                  <span className="axp-rule-decisions-log__tag">{l.tag}</span>
                  <span className={`axp-rule-decisions-log__who is-${l.who === 'Brett' ? 'brett' : l.who === 'Amber' ? 'amber' : 'other'}`}>{l.who}</span>
                  <span className="axp-rule-decisions-log__subject" title={subjectLabel}>{l.subject || '—'}</span>
                  <span className="axp-rule-decisions-log__text">{l.text}</span>
                  {canOpen && (
                    <Button size="sm" tone="quiet" icon={isOpen ? 'chevron-up' : 'chevron-down'} aria-expanded={isOpen}
                      aria-label={isOpen ? 'Hide detail' : 'Show detail'} onClick={() => setOpen(isOpen ? null : l.id)} />
                  )}
                  {canOpen && isOpen && (
                    <dl className="axp-rule-decisions-log__detail">
                      {l.detail.map(([k, v], i) => <div key={`${k}-${i}`}><dt>{k}</dt><dd>{v}</dd></div>)}
                    </dl>
                  )}
                </li>
              );
            })}
          </ol>
          {shown.length > limit && <Button size="sm" tone="ghost" onClick={() => setLimit(limit + pageSize)}>Show {Math.min(pageSize, shown.length - limit)} more</Button>}
        </>
      )}
    </Container>
  );
}
