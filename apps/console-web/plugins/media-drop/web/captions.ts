/**
 * Captions on the page, the pure part (server/captions.py declares its settings and runs it).
 *
 * Captions is a tool like any other of the Tools tab, but its settings open in a dialog of their own, Configure
 * captions (captionsDialog.tsx), grouped in the sections below (SECTIONS: which setting is in which group), with its
 * presets (the same store as Voice Clean's, voiceclean.ts createVoiceClean, made for this tool) and a picture of a
 * frame of the video with a caption drawn on it by the server, the way a run would draw it.
 *
 * OWN_DIALOGS says which tools have a dialog of their own and what the button and menu item that open it say:
 * Voice Clean's (and the Voice Cut screen's) is Configure voice cut, Captions' is Configure captions. Every other tool,
 * and any tool another plugin adds, keeps the one tool settings dialog. No React and no console imports: test.mts and
 * scripts/menu-reach.mts run this file as it is.
 */
import type { FileRow } from './core';
import { configurable, configureLabel, toolsFor, type MediaTool } from './tools.ts';
import { VOICE_CUT_DIALOG, type SettingSection } from './voiceclean.ts';

export const TOOL_ID = 'captions';
/** The dialog Captions' settings open in: Configure captions. */
export const CAPTIONS_DIALOG = 'media-drop.captions-settings';

/** The groups of the Configure captions dialog, each closed until it is tapped. */
export const SECTIONS: SettingSection[] = [
  { id: 'transcription', title: 'Transcription', icon: 'mic', keys: ['model', 'language', 'translate', 'words', 'unclearBelow', 'unclearMark', 'profanity', 'speakers'] },
  { id: 'timing', title: 'Timing', icon: 'refresh', keys: ['wordTiming', 'lineChars', 'lines', 'minDuration', 'maxDuration', 'gap', 'offset'] },
  { id: 'look', title: 'Look of burned-in captions', icon: 'type', keys: ['font', 'bold', 'size', 'color', 'outline', 'outlineColor', 'shadow', 'box', 'boxOpacity', 'position', 'margin', 'align', 'karaoke', 'karaokeColor'] },
  { id: 'output', title: 'Output', icon: 'download', keys: ['burn', 'srt', 'vtt', 'ass', 'transcript', 'namePattern', 'videoQuality'] },
  { id: 'clean', title: 'Voice Clean first', icon: 'cut', keys: ['cleanFirst', 'cleanPreset'] },
];
/** The settings the picture of the dialog shows: when one moves, the picture is drawn again. */
export const LOOK_KEYS = ['lineChars', 'lines', 'font', 'bold', 'size', 'color', 'outline', 'outlineColor', 'shadow', 'box', 'boxOpacity', 'position', 'margin', 'align', 'karaoke', 'karaokeColor', 'profanity'];

/** Asks the Configure captions dialog to draw its picture again (its button and the action of the same name). */
export const captionPreview = (() => {
  let n = 0;
  const listeners = new Set<() => void>();
  return { get: (): number => n, subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, again: (): void => { n += 1; for (const l of listeners) l(); } };
})();

export interface OwnDialog { dialog: string; label: string; tool: string; icon: string }
const VOICE: OwnDialog = { dialog: VOICE_CUT_DIALOG, label: 'Configure voice cut…', tool: 'voice-clean', icon: 'cut' };
/** The tools whose settings open in a dialog of their own: tool id → the dialog, what opens it says, and the tool the dialog sets up. */
export const OWN_DIALOGS: Record<string, OwnDialog> = {
  'voice-clean': VOICE,
  'voice-cut': VOICE,
  [TOOL_ID]: { dialog: CAPTIONS_DIALOG, label: 'Configure captions…', tool: TOOL_ID, icon: 'type' },
};

/** What the button and the menu item that open a tool's settings say. */
export const configureWord = (tool: Pick<MediaTool, 'id' | 'name'>): string => OWN_DIALOGS[tool.id]?.label ?? configureLabel(tool);

export interface ConfigureEntry { id: string; label: string; icon: string; action: string; tool: string }
/**
 * The Configure items of a menu or a row of buttons: one per settings dialog. For a file: only the tools that take
 * it, with the file picked for the run. Two tools that share a dialog (Voice Cut and Voice Clean) give one item.
 */
export function configureEntries(tools: MediaTool[], file?: Pick<FileRow, 'type' | 'name' | 'folder'>): ConfigureEntry[] {
  const out: ConfigureEntry[] = [];
  for (const t of (file ? toolsFor(tools, file) : tools)) {
    const own = OWN_DIALOGS[t.id];
    const tool = own ? own.tool : t.id;
    if (own ? !tools.some((x) => x.id === own.tool) : !configurable(t)) continue;
    if (out.some((e) => e.tool === tool)) continue;
    out.push({ id: `media-drop-tool-configure-${tool}`, label: configureWord(t), icon: own?.icon ?? 'settings', tool, action: `mediadrop.tool-configure:${tool}${file ? `:${file.folder}/${file.name}` : ''}` });
  }
  return out;
}

/** The ones with a dialog of their own (the buttons at the top of the Tools tab). */
export const ownEntries = (tools: MediaTool[]): ConfigureEntry[] => configureEntries(tools).filter((e) => Object.values(OWN_DIALOGS).some((o) => o.tool === e.tool));
