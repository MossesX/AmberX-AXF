/**
 * Configure captions: the dialog every setting of Captions lives in (dialog `media-drop.captions-settings`), opened by
 * Configure captions… on the Tools tab and on every file's right-click (long-press) menu. Nothing of it sits on the
 * Media Drop screen.
 *
 *   presets    load, save, rename, delete, make the default (the preset bar of voicecutDialog.tsx, on Captions' presets)
 *   preview    a frame of the video with a caption on it, drawn by the server with the run's own code (the same
 *              .ass, the same ffmpeg filter, the same font), so what shows is what a run burns in. It is drawn again
 *              whenever a setting of the look moves; the second of the clip and the words can be set
 *   sections   every setting the tool declares, in collapsible groups that start closed (captions.ts SECTIONS)
 *   foot       Reset to default, Run on this file, Save
 *
 * A thin view of the one tools store, like the Tools tab; every control is a console-control target under the page
 * while the dialog shows (`setting:mediadrop.tool-set-<key>`, `.captions-preview-at`, `.captions-preview-text`).
 * Framework controls and tokens only: the caption's own colours are in the picture, never in this screen's styles.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Button, Container, Note, TextField } from '@console/axf/react';
import { LoadingSkeleton } from '@console/emptyState';
import { captionPresets, captionsApi } from './api';
import { LOOK_KEYS, SECTIONS, TOOL_ID, captionPreview } from './captions';
import { field, type FieldSpec } from './commands';
import { PRESET_KEY, SAVE_KEY } from './voiceclean';
import { Foot, Frame, Head, PresetBar, Sections, Targets, settingFields, useToolDialog, type ToolDialogState } from './voicecutDialog';

/** how long after the last change the picture is drawn again */
const PREVIEW_WAIT_MS = 500;

function Preview({ d }: { d: ToolDialogState }) {
  const { values, file, mine } = d;
  const [at, setAt] = useState('');
  const [text, setText] = useState('');
  const again = useSyncExternalStore(captionPreview.subscribe, captionPreview.get);
  const [shown, setShown] = useState<{ src: string; state: 'idle' | 'loading' | 'ready' | 'failed'; error: string }>({ src: '', state: 'idle', error: '' });
  const settings = useMemo(() => Object.fromEntries(Object.entries(values).filter(([k]) => k !== PRESET_KEY && k !== SAVE_KEY)), [values]);
  const look = LOOK_KEYS.map((k) => String(values[k])).join('|');
  const path = file ? `${file.folder}/${file.name}` : '';

  useEffect(() => {
    if (!file || !mine) { setShown({ src: '', state: 'idle', error: '' }); return; }
    let gone = false;
    let made = '';
    setShown((s) => ({ ...s, state: 'loading', error: '' }));
    const wait = setTimeout(() => {
      const second = at.trim() === '' || !Number.isFinite(Number(at)) ? null : Math.max(0, Number(at));
      captionsApi.preview(file.folder, file.name, settings, second, text.trim()).then((png) => {
        if (gone) return;
        made = URL.createObjectURL(png);
        setShown({ src: made, state: 'ready', error: '' });
      }, (e: unknown) => { if (!gone) setShown({ src: '', state: 'failed', error: e instanceof Error && e.message ? e.message : 'The preview could not be drawn.' }); });
    }, PREVIEW_WAIT_MS);
    return () => { gone = true; clearTimeout(wait); if (made) URL.revokeObjectURL(made); };
  }, [path, mine, look, at, text, again]); // eslint-disable-line react-hooks/exhaustive-deps

  const fields: FieldSpec[] = file ? [
    field('captions-preview-at', 'Frame at', 'number', { get: () => at, set: (v) => setAt(v), min: 0, keywords: ['captions', 'preview', 'frame', 'second'] }),
    field('captions-preview-text', 'Sample words', 'text', { get: () => text, set: (v) => setText(v), keywords: ['captions', 'preview', 'sample', 'text'] }),
  ] : [];

  if (!file) return <p className="fx-muted">Pick a file to see a caption on a frame of it, the way a run would burn it in.</p>;
  return (
    <div className="fx-stack fx-stack--sm">
      <Targets fields={fields} />
      <div className="axp-media-drop__stage axp-media-drop__caption-preview" aria-busy={shown.state === 'loading'}>
        {shown.src && <img src={shown.src} alt={`A frame of ${file.name} with a caption drawn on it as these settings would`} />}
        {!shown.src && shown.state === 'loading' && <LoadingSkeleton rows={4} label="Drawing the preview" />}
        {shown.state === 'failed' && <Note tone="danger">{shown.error}</Note>}
      </div>
      <p className="fx-small fx-muted axp-media-drop__tool-hint">Drawn by the same code that burns the captions in, so a run looks like this. With the word-by-word highlight on, half the words are lit.</p>
      <div className="axp-media-drop__filters">
        <TextField label="Frame at" type="number" value={at} onChange={setAt} placeholder="Seconds into the clip" hint="Empty: a tenth of the way in." />
        <TextField label="Sample words" value={text} onChange={setText} placeholder="This is how your captions will look" hint="The words drawn on the frame." />
      </div>
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Button size="sm" icon="refresh" id="mediadrop-captions-preview-again" disabled={shown.state === 'loading'} onClick={() => captionPreview.again()}>Draw the preview again</Button>
      </div>
    </div>
  );
}

export function CaptionsDialog({ close }: { close: () => void }) {
  const d = useToolDialog(TOOL_ID);
  const { t, tool } = d;
  return (
    <Frame>
      <Targets fields={settingFields(d, ['captions', 'subtitles'])} />
      {!t.loaded && <p className="fx-muted" aria-busy="true">Reading the tools…</p>}
      {t.loaded && !tool && <Note tone="warning">Captions is not among the tools here any more.</Note>}
      {tool && (
        <>
          <Head d={d} what="Writes down what is said and makes captions of it: a transcript, captions files and a copy of the video with the captions burned in." />
          <PresetBar book={captionPresets} d={d} id="captions" />
          <div data-axf-target="panel:media-drop.captions-preview">
            <Container title="Live preview" icon="eye" collapsible>
              <Preview d={d} />
            </Container>
          </div>
          <Sections d={d} sections={SECTIONS} id="captions" />
          <Foot d={d} id="captions" close={close} />
        </>
      )}
    </Frame>
  );
}
