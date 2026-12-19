/**
 * The Tools tab of the Media Drop page: every tool that works on an uploaded file, each with what it takes, its
 * settings and what it outputs. Pick a tool and a file, set it up, run it; what it makes lands next to the file.
 *
 * Nothing here knows a tool by name: the list comes from the server (server/tools.py), where Media Drop registers its
 * own first tool and any other plugin adds its own through the capability axf.media-tools@1. A tool is listed only
 * while the plugin that added it is installed and switched on, so uninstalling that plugin takes its tools out of this
 * tab and out of every file's Run tool menu. A tool's settings are not on this screen: the tab says in one line how
 * the tool is set up, and its Configure button (and the Configure item of the right-click / long-press menu) opens
 * them in a dialog: the tool settings dialog (toolDialog.tsx), drawn from what the tool declares, or the dialog of
 * its own a tool has (commands.ts ownEntries lists those; their buttons are also at the top of the tab, whichever
 * tool is picked). A thin view of the one tools
 * store (api.ts `tools`): every button calls it, and so do the actions of the same names (index.tsx), so a tap, a menu
 * item, voice and a remote command do the same thing. Framework controls and tokens only. The Tool and File selects
 * are console-control targets (`setting:mediadrop.tool`, `.tool-file`: state reads them, set changes them).
 */
import { useMemo } from 'react';
import { Button, Chip, Container, Meter, Note, SelectField, useControlTargets, useRuntime } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { page, tools, useTools } from './api';
import { FOLDER, canPreview, filePath, formatBytes, kindOf, type FileRow } from './core';
import { configureTool, configureWord, copyPath, field, fieldTarget, ownEntries, runTool, type FieldSpec } from './commands';
import { acceptsLabel, configurable, jobSummary, outputLabel, settingsLine, toolBusy, toolsFor } from './tools';

export function ToolsPanel({ files }: { files: FileRow[] }) {
  const rt = useRuntime();
  const t = useTools();
  const tool = t.tools.find((x) => x.id === t.tool) ?? null;
  const takenBy = useMemo(() => (tool ? files.filter((f) => toolsFor([tool], f).length) : []), [tool, files]);
  const paths = takenBy.map((f) => filePath(f.folder, f.name));
  const file = takenBy.find((f) => filePath(f.folder, f.name) === t.file) ?? null;
  const busy = toolBusy(t.job);
  const job = t.job && tool && t.job.tool === tool.id ? t.job : null;
  const pct = job ? Math.round(job.progress * 100) : 0;
  // the tools with a settings dialog of their own: one button each, whichever tool is picked (the file picked goes with it)
  const own = useMemo(() => ownEntries(t.tools), [t.tools]);

  // the two selects by address, while they show (a tool's settings are targets of its dialog)
  const fields: FieldSpec[] = tool ? [
    field('tool', 'Tool', 'choice', { get: () => t.tool, options: () => t.tools.map((x) => x.id), disabled: () => busy, keywords: ['tools', 'run tool', ...t.tools.map((x) => x.name)],
      set: (v) => { const hit = t.tools.find((x) => x.id === v || x.name.toLowerCase() === v.toLowerCase()); if (!hit) return `There is no tool ${v}`; tools.pick(hit.id); } }),
    field('tool-file', 'File', 'choice', { get: () => (file ? t.file : ''), options: () => ['', ...paths], disabled: () => busy, keywords: ['tools', 'run tool', 'file'],
      set: (v) => { const hit = !v ? '' : paths.find((x) => x === v) ?? paths.find((x) => x.toLowerCase().endsWith(`/${v.toLowerCase()}`)); if (hit === undefined) return `${tool.name} takes no file ${v} in this list`; tools.setFile(hit); } }),
  ] : [];
  useControlTargets(fields.map(fieldTarget), fields.map((f) => f.id).join('|'));

  return (
    <div data-axf-target="panel:media-drop.tools">
      <Container title="Tools" icon="sliders" collapsible className="axp-media-drop__tools">
        <div className="fx-stack">
          <p className="fx-muted axp-media-drop__vc-lead">Tools work on a file you uploaded. Pick a tool and a file, set it up and run it. What it makes lands next to the file, and the file itself is kept.</p>
          {t.error && <Note tone="danger">{t.error}</Note>}
          {!t.loaded && <LoadingSkeleton rows={3} label="Loading the tools" />}
          {t.loaded && !t.tools.length && !t.error && <EmptyState icon="sliders" compact>No tools here yet.</EmptyState>}
          {own.length > 0 && (
            <div className="fx-row fx-row--tight fx-row--wrap" data-axf-target="panel:media-drop.tool-dialogs">
              {own.map((e) => <Button key={e.tool} icon={e.icon} id={`mediadrop-configure-${e.tool}`} aria-haspopup="dialog" onClick={() => void configureTool(rt, e.tool, tool && tool.id === e.tool ? t.file : '')}>{e.label}</Button>)}
            </div>
          )}

          {tool && (
            <>
              <SelectField label="Tool" value={t.tool} options={t.tools.map((x) => ({ value: x.id, label: x.name }))} onChange={(id) => tools.pick(id)} disabled={busy} />
              <div className="fx-stack fx-stack--sm" data-axf-target="panel:media-drop.tool-facts">
                <p className="axp-media-drop__tool-about">{tool.description}</p>
                <div className="fx-row fx-row--tight fx-row--wrap">
                  <Chip>Takes {acceptsLabel(tool)}</Chip>
                  {tool.owner !== FOLDER && <Chip tone="accent">Added by {tool.owner}</Chip>}
                </div>
                <p className="fx-small fx-muted axp-media-drop__tool-hint">Makes: {outputLabel(tool)}</p>
              </div>

              {takenBy.length ? (
                <SelectField label="File" value={file ? t.file : ''} empty="Pick a file" options={takenBy.map((f) => ({ value: filePath(f.folder, f.name), label: `${f.name} · ${f.folder} · ${formatBytes(f.size)}` }))} onChange={(path) => tools.setFile(path)} disabled={busy} />
              ) : (
                <Note tone="info">No file in this list that {tool.name} takes ({acceptsLabel(tool)}). Upload one, or show the folder it is in.</Note>
              )}

              <p className="fx-small fx-muted axp-media-drop__tool-hint" data-axf-target="panel:media-drop.tool-setup">{settingsLine(tool, t.values)}</p>

              <div className="fx-row fx-row--tight fx-row--wrap">
                {tool.runs && <Button tone="primary" icon="play" id="mediadrop-tool-run" disabled={!file || busy} onClick={() => void runTool(rt)}>Run tool</Button>}
                {busy && <Button icon="x" id="mediadrop-tool-stop" onClick={() => void tools.stop()}>Stop tool</Button>}
                {tool.opens && <Button tone={tool.runs ? 'neutral' : 'primary'} icon="external" id="mediadrop-tool-open" disabled={busy} onClick={() => rt.dispatch(file ? `${tool.opens}:${t.file}` : tool.opens)}>Open its screen</Button>}
                {configurable(tool) && <Button icon="settings" id="mediadrop-tool-configure" aria-haspopup="dialog" onClick={() => void configureTool(rt, tool.id)}>{configureWord(tool)}</Button>}
              </div>

              {job && busy && (
                <div className="fx-stack fx-stack--sm" aria-live="polite">
                  <span className="fx-small fx-muted">{job.message} · {job.name} · {pct}%</span>
                  <Meter value={pct} active label={`${job.toolName}: ${job.message}, ${pct}%`} />
                </div>
              )}
              {job && job.phase === 'cancelled' && <Note tone="info">{jobSummary(job)}</Note>}
              {job && job.phase === 'done' && (
                <div data-axf-target="panel:media-drop.tool-result">
                  <Note tone="success">
                    <div className="fx-stack fx-stack--sm">
                      <span>{jobSummary(job)}</span>
                      {job.text && <code className="axp-media-drop__tool-text">{job.text}</code>}
                      {(job.files ?? []).map((f, i) => (
                        <div key={filePath(f.folder, f.name)} className="fx-row fx-row--tight fx-row--wrap">
                          <span className="axp-media-drop__name">{f.name}</span>
                          <span className="fx-small fx-muted">{formatBytes(f.size)}</span>
                          {canPreview(f.type, f.name) && <Button size="sm" icon="play" id={`mediadrop-tool-play-result-${i + 1}`} aria-label={`${kindOf(f.type, f.name) === 'image' ? 'Look at' : 'Play'} ${f.name}`} onClick={() => page.setPreview(filePath(f.folder, f.name))}>Open it</Button>}
                          <Button size="sm" icon="copy" id={`mediadrop-tool-path-result-${i + 1}`} aria-label={`Copy the path of ${f.name}`} onClick={() => copyPath(rt, f)}>Copy its path</Button>
                        </div>
                      ))}
                    </div>
                  </Note>
                </div>
              )}
            </>
          )}
        </div>
      </Container>
    </div>
  );
}
