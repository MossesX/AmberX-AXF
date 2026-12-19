/**
 * Voice Cut on the Media Drop page: pick a clip, find the sections where someone speaks, play any of them, then cut
 * and join them into one new file that lands next to the clip. Its three numbers (the buffer, the merge gap and the
 * sensitivity) are not on this screen: the panel says what they are in one line, and Configure voice cut… (also on the
 * panel's right-click / long-press menu) opens the Configure voice cut dialog (voicecutDialog.tsx) with the clip
 * picked: every setting of the voice clean-up and the cut, where the buffer, the merge gap and the sensitivity move
 * these three numbers too.
 * A thin view of the one Voice Cut tool (voicecut.ts): every button here calls it, and so do the actions of the same
 * names (index.tsx), so a tap, a menu item, voice and a remote command do the same thing. The work is done on the
 * console server. Framework controls and tokens only. The clip select is a console-control target too
 * (`setting:mediadrop.voice-cut-clip`: state reads it, set changes it); the settings are targets of the dialog.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Button, Container, Meter, Note, SelectField, useControlTargets, useRuntime } from '@console/axf/react';
import { LoadingSkeleton } from '@console/emptyState';
import { BLOB_PLAY_MAX, page, useSource } from './api';
import {
  VOICE_CUT_LABELS, filePath, formatBytes, kindOf, planSummary, sectionLabel, sectionSpan, voiceCutBusy, voiceCuttable,
  type FileRow, type VoiceCutChoices,
} from './core';
import { configureVoiceCut, field, fieldTarget, type FieldSpec } from './commands';
import { useVoiceCut, voiceCut } from './voicecut';

export function VoiceCutPanel({ files, defaults }: { files: FileRow[]; defaults: VoiceCutChoices }) {
  const rt = useRuntime();
  const v = useVoiceCut();
  const clips = useMemo(() => files.filter((f) => voiceCuttable(f.type, f.name)), [files]);
  const clip = clips.find((f) => filePath(f.folder, f.name) === v.clip) ?? null;
  const busy = voiceCutBusy(v.job);
  const ready = !!v.status?.ready;
  const box = useRef<HTMLDivElement | null>(null);
  const player = useRef<HTMLMediaElement | null>(null);
  const source = useSource(clip, BLOB_PLAY_MAX, true);
  const kind = clip ? kindOf(clip.type, clip.name) : 'other';

  // the numbers from Settings are where a run starts; what the server has is asked when the tool opens
  useEffect(() => { voiceCut.setDefaults(defaults); }, [defaults.buffer, defaults.mergeGap, defaults.sensitivity]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void voiceCut.check(); box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, []);
  // opened without a clip: the first one in the list
  useEffect(() => { if (!v.clip && clips[0]) voiceCut.setClip(filePath(clips[0].folder, clips[0].name)); }, [v.clip, clips]);

  // the joined file landed
  const saved = v.saved ? filePath(v.saved.folder, v.saved.name) : '';
  useEffect(() => {
    if (!v.saved) return;
    rt.feedback('success');
    rt.toast(`${v.saved.name} is in ${v.saved.folder}.`, 'success', 'Voice Cut saved');
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  // play one section: from its start, stopping at its end
  const playing = v.play && v.plan ? v.plan.segments[v.play.section - 1] ?? null : null;
  useEffect(() => {
    const el = player.current;
    if (!el || !playing) return;
    const [from, to] = playing;
    el.currentTime = from;
    void el.play().catch(() => { /* autoplay blocked: the position is set, Play starts it */ });
    const tick = () => { if (el.currentTime >= to) { el.pause(); el.removeEventListener('timeupdate', tick); } };
    el.addEventListener('timeupdate', tick);
    return () => el.removeEventListener('timeupdate', tick);
  }, [v.play?.n, source.src]); // eslint-disable-line react-hooks/exhaustive-deps

  // the select by address, while it shows (the three numbers are targets of their dialog)
  const paths = clips.map((f) => filePath(f.folder, f.name));
  const fields: FieldSpec[] = clips.length ? [
    field('voice-cut-clip', 'Clip', 'choice', { get: () => (clip ? v.clip : ''), options: () => paths, disabled: () => busy, keywords: ['voice cut', 'video', 'recording'],
      set: (path) => { const hit = paths.find((x) => x === path) ?? paths.find((x) => x.toLowerCase().endsWith(`/${path.toLowerCase()}`)); if (!hit) return `There is no clip ${path} in this list`; voiceCut.setClip(hit); } }),
  ] : [];
  useControlTargets(fields.map(fieldTarget), fields.map((f) => f.id).join('|'));

  const summary = v.plan ? planSummary(v.plan) : null;
  const pct = v.job ? Math.round(v.job.progress * 100) : 0;
  const setup = `${VOICE_CUT_LABELS.buffer} ${v.choices.buffer} s · ${VOICE_CUT_LABELS.mergeGap} ${v.choices.mergeGap} s · ${VOICE_CUT_LABELS.sensitivity} ${v.choices.sensitivity}%`;

  return (
    <div ref={box} data-axf-target="panel:media-drop.voice-cut">
      <Container title="Voice Cut" icon="cut" collapsible className="axp-media-drop__vc" actions={(
        <Button size="sm" icon="x" id="mediadrop-voice-cut-close" onClick={() => voiceCut.close()}>Close Voice Cut</Button>
      )}>
        <div className="fx-stack">
          <p className="fx-muted axp-media-drop__vc-lead">Keeps only the parts of a clip where someone speaks, with a little before and after each, joined into one new file next to the clip.</p>

          {v.status && !v.status.ready && (
            <Note tone="warning">
              Voice Cut needs {v.status.need.join(' and ')} on the console server.{' '}
              {v.status.canGet && <Button size="sm" icon="download" id="mediadrop-voice-cut-get" busy={v.getting} onClick={() => void voiceCut.setup()}>{v.getting ? 'Getting it…' : 'Get what\'s missing'}</Button>}
            </Note>
          )}
          {v.error && <Note tone="danger">{v.error}</Note>}

          {clips.length === 0 ? (
            <p className="fx-muted">No video or recording in this list yet. Upload a clip, or show the folder it is in.</p>
          ) : (
            <>
              <SelectField label="Clip" value={clip ? v.clip : ''} empty="Pick a clip" options={clips.map((f) => ({ value: filePath(f.folder, f.name), label: `${f.name} · ${f.folder} · ${formatBytes(f.size)}` }))} onChange={(path) => voiceCut.setClip(path)} />
              <p className="fx-small fx-muted axp-media-drop__vc-lead" data-axf-target="panel:media-drop.voice-cut-setup">{setup}{v.moved ? '' : ' (the defaults)'}</p>

              <div className="fx-row fx-row--tight fx-row--wrap">
                <Button icon="search" id="mediadrop-voice-cut-find" disabled={!clip || busy || !ready} onClick={() => void voiceCut.preview()}>Find voice</Button>
                <Button tone="primary" icon="cut" id="mediadrop-voice-cut-run" disabled={!clip || busy || !ready || (!!v.plan && !v.plan.segments.length)} onClick={() => void voiceCut.run()}>Cut and join</Button>
                {busy && <Button icon="x" id="mediadrop-voice-cut-stop" onClick={() => void voiceCut.stop()}>Stop</Button>}
                <Button icon="settings" id="mediadrop-voice-cut-configure" aria-haspopup="dialog" onClick={() => void configureVoiceCut(rt, clip ? v.clip : '')}>Configure voice cut…</Button>
              </div>

              {v.job && busy && (
                <div className="fx-stack fx-stack--sm" aria-live="polite">
                  <span className="fx-small fx-muted">{v.job.message} · {v.job.name} · {pct}%</span>
                  <Meter value={pct} active label={`Voice Cut: ${v.job.message}, ${pct}%`} />
                </div>
              )}

              {v.plan && summary && (
                <div className="fx-stack fx-stack--sm" data-axf-target="panel:media-drop.voice-cut-sections">
                  <p className="axp-media-drop__vc-found"><strong>{summary.title}</strong> <span className="fx-muted">{summary.detail}</span></p>
                  {v.plan.segments.length > 0 && (
                    <>
                      <div className="axp-media-drop__vc-bar" aria-hidden="true">
                        {v.plan.segments.map((s) => { const at = sectionSpan(s, v.plan!.duration); return <span key={`${s[0]}-${s[1]}`} className="axp-media-drop__vc-keep" style={{ left: `${at.left}%`, width: `${at.width}%` }} />; })}
                      </div>
                      <ol className="axp-media-drop__vc-sections" aria-label="Sections Voice Cut keeps">
                        {v.plan.segments.map((s, i) => (
                          <li key={`${s[0]}-${s[1]}`}>
                            <Button size="sm" tone={v.play?.section === i + 1 ? 'primary' : 'neutral'} icon="play" id={`mediadrop-voice-cut-play-${i + 1}`} aria-label={`Play section ${i + 1}`} disabled={source.state !== 'ready'} onClick={() => voiceCut.playSection(i + 1)}>{sectionLabel(i, s)}</Button>
                          </li>
                        ))}
                      </ol>
                    </>
                  )}
                </div>
              )}

              {clip && (
                <div className="axp-media-drop__stage">
                  {source.state === 'loading' && <LoadingSkeleton rows={2} label={`Loading ${clip.name}`} />}
                  {source.state === 'ready' && kind === 'video' && <video ref={(el) => { player.current = el; }} key={source.src} src={source.src} controls playsInline preload="metadata" aria-label={clip.name} />}
                  {source.state === 'ready' && kind === 'audio' && <audio ref={(el) => { player.current = el; }} key={source.src} src={source.src} controls preload="metadata" aria-label={clip.name} />}
                  {source.state === 'too-big' && <Note tone="info">This clip is {formatBytes(clip.size)}: too big to play here with only the console token. Voice Cut still works on it; the sections are listed below.</Note>}
                  {source.state === 'failed' && <Note tone="danger">The clip couldn\'t be read. It may have been moved or deleted: read the list again.</Note>}
                </div>
              )}

              {v.saved && (
                <Note tone="success">
                  Saved <strong>{v.saved.name}</strong> in {v.saved.folder} ({formatBytes(v.saved.size)}). Claude reads it at <code>{v.saved.path}</code>.{' '}
                  <Button size="sm" icon="play" id="mediadrop-voice-cut-open-saved" onClick={() => page.setPreview(saved)}>Play it</Button>
                </Note>
              )}
            </>
          )}
        </div>
      </Container>
    </div>
  );
}
