/**
 * Voice Cut (Media Drop → Tools): pick a clip, set the buffer, merge gap and sensitivity, preview the sections where
 * someone speaks, then cut and join them into one new file that lands next to the clip. The work runs on the console
 * server (server/voicecut.py: Silero VAD + ffmpeg); this panel starts jobs and polls them. Framework controls and --fx
 * tokens only. Commands (actions.ts `media-drop.voice-cut-*`) arrive as MEDIA_DROP_EVENT.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Note, SelectField, Slider, useRuntime } from '@console/axf/react';
import { fileUrl, voiceCut, type FileEntry, type VoiceCutJob, type VoiceCutOptions, type VoiceCutPlan, type VoiceCutStatus } from './api';
import { formatClock, mediaKind, sensitivityFromThreshold, thresholdFromSensitivity, voiceCuttable } from './core';
import { MEDIA_DROP_EVENT, commandOf, splitArgs, type MediaDropEvent } from './actions';

const POLL_MS = 700;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const FALLBACK: VoiceCutOptions = { buffer: 10, mergeGap: 10, threshold: 0.4, minHit: 0.2 };

export function VoiceCut({ folder, files, initial, onSaved, onClose }: {
  folder: string;
  files: FileEntry[];
  initial?: string;
  onSaved: (f: FileEntry) => void;
  onClose: () => void;
}) {
  const rt = useRuntime();
  const clips = useMemo(() => files.filter((f) => voiceCuttable(f.type, f.name)), [files]);
  const [name, setName] = useState(initial ?? clips[0]?.name ?? '');
  const [status, setStatus] = useState<VoiceCutStatus | null>(null);
  const [opts, setOpts] = useState<VoiceCutOptions>(FALLBACK);
  const [plan, setPlan] = useState<VoiceCutPlan | null>(null);
  const [job, setJob] = useState<VoiceCutJob | null>(null);
  const [error, setError] = useState('');
  const [fetching, setFetching] = useState(false);
  const [at, setAt] = useState<[number, number] | null>(null);
  const player = useRef<HTMLMediaElement | null>(null);
  const clip = clips.find((f) => f.name === name);
  const busy = !!job && (job.phase === 'queued' || job.phase === 'scanning' || job.phase === 'cutting');

  useEffect(() => { if (initial) setName(initial); }, [initial]);
  useEffect(() => { if (!clip && clips[0]) setName(clips[0].name); }, [clip, clips]);

  const loadStatus = useCallback(async () => {
    try { const s = await voiceCut.status(); setStatus(s); setOpts((o) => (o === FALLBACK ? s.defaults : o)); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void loadStatus(); }, [loadStatus]);

  // a new clip forgets the old preview
  useEffect(() => { setPlan(null); setAt(null); setError(''); }, [name, folder]);

  // poll the running job
  useEffect(() => {
    if (!job || !busy) return;
    const t = setTimeout(async () => {
      try {
        const j = await voiceCut.job(job.id);
        setJob(j);
        if (j.plan) setPlan(j.plan);
        if (j.phase === 'done' && j.kind === 'cut' && j.file) { rt.feedback('success'); rt.toast(`${j.file.name} is in ${j.file.folder || 'the top folder'}`, 'success', 'Voice Cut saved'); onSaved(j.file); }
        if (j.phase === 'error') setError(j.error ?? j.message);
      } catch (e) { setError((e as Error).message); setJob(null); }
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [job, busy, rt, onSaved]);

  // settings moved after a scan: re-plan from the kept scan (cheap, no new listening)
  const scanned = !!plan && job?.phase !== 'error';
  useEffect(() => {
    if (!scanned || busy || !clip) return;
    const t = setTimeout(() => { voiceCut.plan(clip.folder, clip.name, opts).then(setPlan, () => { /* not scanned any more: Find voice again */ }); }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.buffer, opts.mergeGap, opts.threshold, opts.minHit]);

  const preview = useCallback(async () => {
    if (!clip) return;
    setError('');
    try {
      const j = await voiceCut.scan(clip.folder, clip.name, opts);
      setJob(j);
      if (j.plan) setPlan(j.plan); // already scanned: the plan comes back at once
    } catch (e) { setError((e as Error).message); }
  }, [clip, opts]);
  const run = useCallback(async () => {
    if (!clip) return;
    setError('');
    try { setJob(await voiceCut.cut(clip.folder, clip.name, opts)); } catch (e) { setError((e as Error).message); }
  }, [clip, opts]);
  const stop = useCallback(async () => { if (job && busy) { try { await voiceCut.stop(job.id); } catch (e) { setError((e as Error).message); } } }, [job, busy]);
  const getModel = async () => {
    setFetching(true);
    try { setStatus(await voiceCut.getModel()); rt.toast('Silero VAD model is in place.', 'success', 'Voice Cut'); } catch (e) { setError((e as Error).message); } finally { setFetching(false); }
  };

  // commands from menus, voice, REST and MCP: every control on this panel (actions.ts `media-drop.voice-cut-*`)
  const command = useRef<(e: MediaDropEvent) => void>(() => {});
  command.current = ({ cmd, args }) => {
    const [first, rest] = splitArgs(args);
    if (cmd === 'voice-cut-preview') void preview();
    else if (cmd === 'voice-cut-run') void run();
    else if (cmd === 'voice-cut-stop') void stop();
    else if (cmd === 'voice-cut-close') onClose();
    else if (cmd === 'voice-cut-reset') { if (status && !busy) setOpts(status.defaults); }
    else if (cmd === 'voice-cut-get-model') void getModel();
    else if (cmd === 'voice-cut-clip') {
      const want = args.join(':');
      if (clips.some((f) => f.name === want)) setName(want); else rt.toast(`No clip named ${want || '(none given)'} in ${folder || 'the top folder'}.`, 'warning', 'Voice Cut');
    } else if (cmd === 'voice-cut-play') {
      const seg = plan?.segments[Number(first) - 1];
      if (seg) play(seg); else rt.toast(plan ? `There is no section ${first}.` : 'Find voice first.', 'warning', 'Voice Cut');
    } else if (cmd === 'voice-cut-set') {
      const v = Number(rest);
      if (!Number.isFinite(v)) { rt.toast(`Give a number for ${first}.`, 'warning', 'Voice Cut'); return; }
      if (first === 'buffer') set('buffer')(clamp(v, 0, Math.min(60, lim('buffer', 1, 60))));
      else if (first === 'merge-gap') set('mergeGap')(clamp(v, 0, Math.min(120, lim('mergeGap', 1, 120))));
      else if (first === 'sensitivity') set('threshold')(thresholdFromSensitivity(clamp(v, 5, 95)));
      else if (first === 'shortest') set('minHit')(clamp(v, 0, 2));
      else rt.toast(`Voice Cut has no setting ${first}: buffer, merge-gap, sensitivity or shortest.`, 'warning', 'Voice Cut');
    }
  };
  useEffect(() => {
    const on = (e: Event) => command.current(commandOf(e));
    window.addEventListener(MEDIA_DROP_EVENT, on);
    return () => window.removeEventListener(MEDIA_DROP_EVENT, on);
  }, []);

  const play = (seg: [number, number]) => {
    setAt(seg);
    const p = player.current;
    if (p) { p.currentTime = seg[0]; void p.play().catch(() => { /* autoplay blocked: the position is set */ }); }
  };
  useEffect(() => {
    const p = player.current;
    if (!p || !at) return;
    const tick = () => { if (p.currentTime >= at[1]) { p.pause(); setAt(null); } };
    p.addEventListener('timeupdate', tick);
    return () => p.removeEventListener('timeupdate', tick);
  }, [at]);

  const set = (k: keyof VoiceCutOptions) => (v: number) => setOpts((o) => ({ ...o, [k]: v }));
  const lim = (k: keyof VoiceCutOptions, i: 0 | 1, d: number) => status?.limits[k]?.[i] ?? d;
  const pct = job ? Math.round(job.progress * 100) : 0;
  const kind = clip ? mediaKind(clip.type, clip.name) : 'other';
  const url = clip ? fileUrl(clip.folder, clip.name) : '';

  return (
    <section className="axp-uploads__preview axp-uploads__vc" aria-label="Voice Cut">
      <div className="axp-uploads__queue-head">
        <strong>Voice Cut</strong>
        <span className="fx-muted">Keeps only the parts where someone speaks, joined into one new file in {folder || 'the top folder'}.</span>
        <span className="axp-uploads__grow" />
        <Button size="sm" tone="ghost" icon="x" onClick={onClose}>Close Voice Cut</Button>
      </div>

      {status && !status.ready && (
        <Note tone="warning">
          <div className="axp-uploads__unfinished">
            <span>Voice Cut needs {status.need.join(', ')} on the console server.</span>
            {!status.model && <div className="axp-uploads__actions"><Button size="sm" icon="download" onClick={() => void getModel()} disabled={fetching}>{fetching ? 'Getting the model…' : 'Get the model'}</Button></div>}
          </div>
        </Note>
      )}
      {error && <Note tone="danger">{error}</Note>}

      {clips.length === 0 ? (
        <p className="fx-muted">No video or audio in {folder || 'the top folder'} yet. Upload a clip, or open the folder it's in.</p>
      ) : (
        <>
          <SelectField label="Clip" value={name} options={clips.map((f) => ({ value: f.name, label: f.name }))} onChange={setName} />
          <div className="axp-uploads__vc-sliders">
            <Slider label="Buffer before and after" value={opts.buffer} onChange={set('buffer')} min={0} max={Math.min(60, lim('buffer', 1, 60))} step={1} unit=" s" />
            <Slider label="Merge gap" value={opts.mergeGap} onChange={set('mergeGap')} min={0} max={Math.min(120, lim('mergeGap', 1, 120))} step={1} unit=" s" />
            <Slider label="Sensitivity" value={sensitivityFromThreshold(opts.threshold)} onChange={(v) => set('threshold')(thresholdFromSensitivity(v))} min={5} max={95} step={5} unit="%" />
            <Slider label="Shortest sound kept" value={opts.minHit} onChange={set('minHit')} min={0} max={2} step={0.1} unit=" s" />
          </div>
          <p className="fx-muted axp-uploads__meta">Higher sensitivity catches quieter voice (and more noise). Sections closer than the merge gap become one; the buffer keeps that much before and after each.</p>

          <div className="axp-uploads__actions">
            <Button icon="search" onClick={() => void preview()} disabled={!clip || busy || !status?.ready}>Find voice</Button>
            <Button tone="primary" icon="cut" onClick={() => void run()} disabled={!clip || busy || !status?.ready || (!!plan && plan.segments.length === 0)}>Cut and join</Button>
            {busy && <Button tone="ghost" icon="x" onClick={() => void stop()}>Stop</Button>}
            <Button tone="ghost" icon="sliders" onClick={() => status && setOpts(status.defaults)} disabled={busy}>Reset settings</Button>
          </div>

          {job && busy && (
            <div className="axp-uploads__item is-sending">
              <div className="axp-uploads__item-body">
                <div className="axp-uploads__item-line"><span className="axp-uploads__cut">{job.message}</span><span className="fx-muted">{pct}%</span></div>
                <div className="axp-uploads__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Voice Cut progress"><span className="axp-uploads__fill" style={{ width: `${pct}%` }} /></div>
              </div>
            </div>
          )}

          {clip && kind === 'video' && <video ref={(el) => { player.current = el; }} className="axp-uploads__media" src={url} controls playsInline preload="metadata" />}
          {clip && kind === 'audio' && <audio ref={(el) => { player.current = el; }} className="axp-uploads__audio" src={url} controls preload="metadata" />}

          {plan && (
            <div className="axp-uploads__vc-plan">
              <div className="axp-uploads__queue-head">
                <strong>{plan.segments.length ? `${plan.segments.length} ${plan.segments.length === 1 ? 'section' : 'sections'} found` : 'No voice found'}</strong>
                <span className="fx-muted">{plan.segments.length ? `keeps ${formatClock(plan.kept)} of ${formatClock(plan.duration)}, cuts ${formatClock(plan.cut)}` : 'Try a higher sensitivity.'}</span>
              </div>
              {plan.segments.length > 0 && (
                <ol className="axp-uploads__vc-segs" aria-label="Sections Voice Cut keeps">
                  {plan.segments.map((s, i) => (
                    <li key={`${s[0]}-${s[1]}`}>
                      <Button size="sm" tone={at && at[0] === s[0] ? 'primary' : 'neutral'} icon="play" onClick={() => play(s)}>{`${i + 1}. ${formatClock(s[0])} – ${formatClock(s[1])}`}</Button>
                    </li>
                  ))}
                </ol>
              )}
              <div className="axp-uploads__vc-bar" aria-hidden="true">
                {plan.segments.map((s) => <span key={`b${s[0]}`} className="axp-uploads__vc-keep" style={{ left: `${(s[0] / plan.duration) * 100}%`, width: `${((s[1] - s[0]) / plan.duration) * 100}%` }} />)}
              </div>
            </div>
          )}

          {job?.phase === 'done' && job.kind === 'cut' && job.file && (
            <Note tone="success">Saved <code>{job.file.name}</code> in {job.file.folder || 'the top folder'} (<code>{job.file.path}</code>).</Note>
          )}
        </>
      )}
    </section>
  );
}
