/**
 * Fixer watch: a tree row's details, opened inline under the row by a single click.
 *
 * What a row shows depends on its type (fixer-run@1 `detail`): a plan its goal and steps; a decision its reasoning
 * and the options it weighed, the chosen one marked; an action its tool, commands, exit code, the tail of its
 * output, the error lines pulled out, the files it touched. Any row: the result in one sentence, links (PRs, CI
 * runs, logs), start and end time, how long it took and what it cost.
 */
import type { ReactNode } from 'react';
import { Button, Chip, safeHref } from '@console/axf/react';
import { formatSpan, formatTime, formatTokens, formatUsd } from './format';
import { tokenCount, type Row } from './fixerRun';
import { plainText } from './TerminalTab';

function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="axp-fixer-watch__block">
      <dt className="fx-small fx-muted">{label}</dt>
      <dd className="axp-fixer-watch__blockbody">{children}</dd>
    </div>
  );
}

export function RowDetails({ row, onShowInTerminal }: { row: Row; onShowInTerminal: (id: string) => void }) {
  const d = row.detail;
  const cost = row.type === 'plan' ? row.subtreeCost : row.cost;
  const tokens = tokenCount(cost);
  const when = [formatTime(row.startedAt), row.endedAt ? formatTime(row.endedAt) : row.status === 'running' ? 'still running' : ''].filter(Boolean).join(' → ');
  return (
    <dl className="axp-fixer-watch__details" data-axf-target={`details:fixer-watch.${row.id}`}>
      {d.summary && <Block label="Result"><p>{d.summary}</p></Block>}
      {d.goal && <Block label="Goal"><p>{d.goal}</p></Block>}
      {d.steps.length > 0 && <Block label="Steps"><ol className="axp-fixer-watch__steps">{d.steps.map((s, i) => <li key={i}>{s}</li>)}</ol></Block>}
      {d.why && <Block label="Why"><p className="axp-fixer-watch__prose">{d.why}</p></Block>}
      {d.options.length > 0 && (
        <Block label="Options considered">
          <ul className="axp-fixer-watch__options">
            {d.options.map((o) => (
              <li key={o.label} className={o.chosen ? 'is-chosen' : undefined}>
                {o.chosen ? <Chip tone="accent">Chosen</Chip> : <Chip>Not chosen</Chip>} <span>{o.label}</span>
                {o.why && <span className="fx-small fx-muted"> · {o.why}</span>}
              </li>
            ))}
          </ul>
        </Block>
      )}
      {(d.tool || d.exitCode !== null) && (
        <Block label="Tool">
          <p>{d.tool || 'unknown'}{d.exitCode !== null && <> · exit code <Chip tone={d.exitCode === 0 ? 'success' : 'danger'}>{d.exitCode}</Chip></>}</p>
        </Block>
      )}
      {d.commands.length > 0 && <Block label={d.commands.length === 1 ? 'Command' : 'Commands'}><pre className="axp-fixer-watch__code">{d.commands.join('\n')}</pre></Block>}
      {d.errors.length > 0 && <Block label="Errors"><pre className="axp-fixer-watch__code is-error">{d.errors.join('\n')}</pre></Block>}
      {d.output && <Block label="Output (the end of it)"><pre className="axp-fixer-watch__code axp-fixer-watch__code--tail">{plainText(d.output)}</pre></Block>}
      {d.files.length > 0 && <Block label="Files"><ul className="axp-fixer-watch__files">{d.files.map((f) => <li key={f}><code>{f}</code></li>)}</ul></Block>}
      {d.links.length > 0 && (
        <Block label="Links">
          <ul className="axp-fixer-watch__files">
            {d.links.map((l) => { const href = safeHref(l.url); return <li key={l.url}>{href ? <a href={href} target="_blank" rel="noreferrer noopener">{l.label || l.url}</a> : <span>{l.label || l.url}</span>}</li>; })}
          </ul>
        </Block>
      )}
      <Block label="When">
        <p>{when || 'Not started'}{row.durationMs > 0 && ` · ${formatSpan(row.durationMs)}`}</p>
      </Block>
      <Block label={row.type === 'plan' ? 'Cost of this plan (everything under it)' : 'Cost'}>
        <p>{formatUsd(cost.usd)} · {formatTokens(tokens)} tokens{row.type !== 'plan' && row.hasChildren && row.subtreeCost.usd > cost.usd && ` · ${formatUsd(row.subtreeCost.usd)} with everything under it`}</p>
      </Block>
      <div className="axp-fixer-watch__detailbtns fx-row fx-row--tight">
        <Button size="sm" tone="quiet" icon="terminal" id={`show-in-terminal-${row.id}`} onClick={() => onShowInTerminal(row.id)}>Show in terminal</Button>
      </div>
    </dl>
  );
}
