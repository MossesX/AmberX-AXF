/**
 * Rejected builds (build-id@1, framework/spec/BUILD-ID.md). The intake gate refuses a build that has no build ID, a bad
 * one, one Plan Studio did not make, or one that was already built. It is parked as Rejected with the reason and never
 * runs again until a person un-rejects it. This panel shows each one with its reason; Un-reject is Brett's own signed-in
 * console session only (two presses: the first arms it), and the server refuses everything else.
 *
 * The same list and the same action over REST (GET /api/plugins/build-orchestrator/rejected, POST …/rejected/unreject),
 * the plugin commands rejected-list / rejected-unreject (MCP, CLI, voice) and `pipeline.mjs rejected | unreject`.
 * Shown only while something is rejected.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Note, useRuntime } from '@console/axf/react';
import { onBuildsUpdated } from './live';
import { Section } from './Section';

type Api = { call: <T>(path: string) => Promise<T>; post: <T>(path: string, body: unknown) => Promise<T> };
type Rejected = { kind: 'build' | 'request'; key: string; id?: string; title?: string; reason: string; detail: string; line: string; at: string };
type Res = { ok: boolean; error?: string; rejected?: Rejected[]; canUnreject?: boolean };

const when = (v: string) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };

export function RejectedPanel({ api }: { api: Api }) {
  const rt = useRuntime();
  const [list, setList] = useState<Rejected[]>([]);
  const [can, setCan] = useState(false);
  const [armed, setArmed] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(() => { void api.call<Res>('rejected').then((r) => { setList(r.rejected ?? []); setCan(!!r.canUnreject); }, () => { /* the table still shows the Rejected status; the next refresh tries again */ }); }, [api]);
  useEffect(() => { load(); return onBuildsUpdated(load); }, [load]);
  if (!list.length) return null;
  const unreject = (r: Rejected) => {
    if (armed !== r.key) { setArmed(r.key); return; }
    setArmed(''); setErr('');
    void api.post<{ ok: boolean; error?: string; id?: string; to?: string }>('rejected/unreject', { key: r.key, confirm: true }).then((o) => {
      if (!o.ok) { setErr(o.error || 'not un-rejected'); return; }
      rt.toast(`Un-rejected ${o.id || r.title || r.key}${o.to ? `: back to ${o.to}` : ''}`, 'success', 'Build orchestrator'); load();
    }, (e: Error) => setErr(e.message));
  };
  return (
    <Section id="rejected" count={list.length} countLabel="rejected">
    <section className="fx-stack" aria-label="Rejected builds" data-axf-target="build-orchestrator.rejected">
      <Note tone="danger">
        {list.length} build{list.length === 1 ? '' : 's'} rejected at intake. A rejected build does not run until you un-reject it{can ? '' : ' from your own signed-in console session'}.
      </Note>
      {err && <Note tone="warning">{err}</Note>}
      {list.map((r) => (
        <div key={r.key} className="fx-row fx-row--wrap">
          <div className="fx-stack">
            <strong>{r.title || r.id || 'A build with no ID'}</strong>
            <span className="fx-muted">{r.line}{r.id ? ` Build ID: ${r.id}.` : ''} {when(r.at)}</span>
          </div>
          <Button tone={armed === r.key ? 'danger' : undefined} icon="undo" disabled={!can} onClick={() => unreject(r)}>{armed === r.key ? `Confirm: un-reject ${r.title || r.key}` : `Un-reject ${r.title || r.key}`}</Button>
        </div>
      ))}
    </section>
    </Section>
  );
}
