/**
 * The rule decision log on the rule screen: every decision, change and note on a rule, newest first, from the
 * plugin's own log route (`GET /api/plugins/rule-decisions/log`, namespace `plugins/rule-decisions/log`). Pass
 * `rule` to show one rule's history only.
 *
 * Drawn by LogPanel (a plain log panel, not the log library; see the plugin README).
 */
import { useCallback, useEffect, useState } from 'react';
import { pluginFetch } from '@console/plugins';
import { LogPanel } from './LogPanel';
import { normaliseLog, type LogLine } from './log-core.mjs';

const FOLDER = 'rule-decisions';

export interface RuleDecisionLogProps {
  /** one rule id: only that rule's entries */
  rule?: string;
  /** refresh every N ms while mounted (0 = only on demand; default 0) */
  pollMs?: number;
}

export async function loadRuleDecisionLog(rule?: string): Promise<LogLine[]> {
  const r = await pluginFetch(FOLDER, rule ? `log?rule=${encodeURIComponent(rule)}` : 'log');
  if (r.status === 401) throw new Error('Console token required (Settings → Account & security).');
  if (r.status === 404) throw new Error('The rule decisions server is not running, so the log cannot be read.');
  if (!r.ok) throw new Error(`The log did not load (${r.status}).`);
  const lines = normaliseLog(await r.json());
  return rule ? lines.filter((l) => l.subject === rule) : lines;
}

export function RuleDecisionLog({ rule, pollMs = 0 }: RuleDecisionLogProps) {
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    loadRuleDecisionLog(rule).then((l) => { setLines(l); setError(''); }, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)); setLines((prev) => prev ?? []); });
  }, [rule]);
  useEffect(() => {
    setLines(null);
    load();
    if (!pollMs) return undefined;
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') load(); }, pollMs);
    return () => window.clearInterval(t);
  }, [load, pollMs]);
  return (
    <LogPanel title={rule ? `Decision log · ${rule}` : 'Decision log'} icon="clock" lines={lines} error={error} onRefresh={load}
      subjectLabel="Rule" emptyText={rule ? `Nothing logged on ${rule} yet.` : 'No rule decisions logged yet.'} />
  );
}
