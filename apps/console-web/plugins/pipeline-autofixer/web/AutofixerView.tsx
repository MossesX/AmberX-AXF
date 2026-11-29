/**
 * Builds → Pipeline Autofixer (`view:pipeline-autofixer`): watch the VPS fix the build pipeline by itself.
 *
 * The totals strip on top (Totals.tsx), then the live terminal and the live activity list side by side in two
 * resizable panes (framework split + splitter; the share is kept per device in `pipeline-autofixer.split`). On a
 * phone the panes sit behind a framework TabGroup (settings id `pipeline-autofixer.panes`), one at a time.
 * console-control@1: `tab:pipeline-autofixer.panes=terminal | activity`, `separator:autofix.split`,
 * the page toolbar `view:pipeline-autofixer` (Start, Stop, Refresh), `button:autofix.confirm-stop | cancel-stop`, `pane:autofix.terminal | activity`.
 */
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { SkinScope, TabGroup, useIsPhone, useRuntime } from '@console/axf/react';
import { ActivityList } from './ActivityList';
import { TerminalPane } from './TerminalPane';
import { Totals } from './Totals';
import { useAutofix } from './useAutofix';
import './autofixer.css';

export const PLUGIN_ID = 'ai.amberx.axf.console.pipeline-autofixer';
export const VIEW_ID = 'pipeline-autofixer';
export const PANES_ID = 'pipeline-autofixer.panes';
/** The terminal pane's share of the width (0–1), per device. */
export const SPLIT_KEY = 'pipeline-autofixer.split';

type PaneTab = 'terminal' | 'activity'; // axf-not-plugin:activity (a pane tab)

const SPLIT_DEFAULT = 0.5;
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.8;
const SPLIT_STEP = 0.05;
const clampSplit = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, v)) : SPLIT_DEFAULT);

/** The split share: read once from the device's settings, written back when a drag or a key press ends. */
function useSplit(): [number, (v: number) => void, () => void] {
  const rt = useRuntime();
  const [share, setShare] = useState<number>(() => { try { return clampSplit(rt.settings.get(SPLIT_KEY)); } catch { return SPLIT_DEFAULT; } });
  const latest = useRef(share);
  const set = useCallback((v: number) => { const c = clampSplit(v); latest.current = c; setShare(c); }, []);
  const save = useCallback(() => { try { rt.settings.set(SPLIT_KEY, latest.current as never); } catch { /* the share still holds for this visit */ } }, [rt]);
  return [share, set, save];
}

function SplitPanes({ runId }: { runId: string }) {
  const [share, setShare, saveShare] = useSplit();
  const box = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging || !box.current) return;
    const r = box.current.getBoundingClientRect();
    if (r.width > 0) setShare((e.clientX - r.left) / r.width);
  };
  const up = () => { if (dragging) { setDragging(false); saveShare(); } };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = e.key === 'ArrowLeft' ? share - SPLIT_STEP : e.key === 'ArrowRight' ? share + SPLIT_STEP : e.key === 'Home' ? SPLIT_MIN : e.key === 'End' ? SPLIT_MAX : e.key === 'Enter' ? SPLIT_DEFAULT : null;
    if (next === null) return;
    e.preventDefault();
    setShare(next);
    saveShare();
  };

  return (
    <div ref={box} className={`axp-pipeline-autofixer__panes fx-split fx-split--h${dragging ? ' is-resizing' : ''}`}>
      <div className="axp-pipeline-autofixer__pane fx-split__cell" style={{ flexGrow: share, flexBasis: 0 }} data-axf-target="pane:autofix.terminal">
        <TerminalPane runId={runId} />
      </div>
      <div
        className={`fx-splitter${dragging ? ' is-active' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the terminal and the activity list"
        aria-valuemin={Math.round(SPLIT_MIN * 100)}
        aria-valuemax={Math.round(SPLIT_MAX * 100)}
        aria-valuenow={Math.round(share * 100)}
        tabIndex={0}
        data-axf-target="separator:autofix.split"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onDoubleClick={() => { setShare(SPLIT_DEFAULT); saveShare(); }}
        onKeyDown={key}
      />
      <div className="axp-pipeline-autofixer__pane fx-split__cell" style={{ flexGrow: 1 - share, flexBasis: 0 }} data-axf-target="pane:autofix.activity">
        <ActivityList runId={runId} />
      </div>
    </div>
  );
}

function TabbedPanes({ runId, running }: { runId: string; running: number }) {
  const [tab, setTab] = useState<PaneTab>('terminal');
  return (
    <TabGroup<PaneTab> id="pipeline-autofixer.panes" label="Autofixer panes" className="axp-pipeline-autofixer__tabs" value={tab} onChange={setTab}
      tabs={[{ value: 'terminal', label: 'Terminal', icon: 'terminal' }, { value: 'activity', label: 'Activity', icon: 'list', badge: running } /* axf-not-plugin:activity (a pane tab) */]}>
      <div className="axp-pipeline-autofixer__pane axp-pipeline-autofixer__pane--tab" data-axf-target={`pane:autofix.${tab}`}>
        {tab === 'terminal' ? <TerminalPane runId={runId} /> : <ActivityList runId={runId} />}
      </div>
    </TabGroup>
  );
}

export function AutofixerView() {
  const autofix = useAutofix();
  const phone = useIsPhone();
  const runId = autofix.run.id;

  return (
    <SkinScope kind="plugin" id={PLUGIN_ID} className="axp-pipeline-autofixer" attrs={{ 'data-axf-target': `view:${VIEW_ID}` }}>
      <header className="fx-pagehead axp-pipeline-autofixer__pagehead">
        <div><p className="fx-eyebrow">Builds</p><h1>Pipeline Autofixer</h1><p className="fx-muted">Watch the headless session on the VPS fix the build pipeline by itself: what it reads and writes, every action with its result, and the cost so far.</p></div>
      </header>
      <Totals autofix={autofix} />
      {phone ? <TabbedPanes runId={runId} running={autofix.totals.running} /> : <SplitPanes runId={runId} />}
    </SkinScope>
  );
}
