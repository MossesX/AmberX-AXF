/**
 * Media Drop's one Voice Cut tool (core.ts createVoiceCut) on this plugin's server routes. It lives outside the page,
 * so a long cut carries on while Brett looks at another screen, and the joined file shows in the list when it lands.
 */
import { useSyncExternalStore } from 'react';
import { createVoiceCut, type VoiceCutState } from './core';
import { page, tools, voiceCutApi, voiceCutSetupApi } from './api';
import { SECTIONS_KEY, TOOL_ID, createVoiceCutSetup, formatParts, type VoiceCutSetupState } from './voiceclean';

export const voiceCut = createVoiceCut({
  server: voiceCutApi,
  onSaved: () => page.refresh(),
});

export const useVoiceCut = (): VoiceCutState => useSyncExternalStore(voiceCut.subscribe, voiceCut.get);

/**
 * The waveform of the Configure voice cut dialog (voiceclean.ts createVoiceCutSetup): the clip's loudness, the parts a
 * run keeps, 30 seconds of the result. It lives outside the dialog, so closing and opening it again keeps the parts
 * that were found and edited. What it shows is written to the tool's `sections` setting: the run keeps those parts.
 */
export const voiceCutSetup = createVoiceCutSetup({
  server: voiceCutSetupApi,
  write: (sections) => { if (tools.get().tool === TOOL_ID) tools.set(SECTIONS_KEY, sections); },
});

// The parts belong to one clip. When another file is picked (in the dialog, in the Tools tab, by a command) they are
// let go of, and the `sections` the waveform wrote for the old clip are emptied, so a run never cuts one clip by the
// parts of another. A `sections` value that was typed or said by hand is not the waveform's and is left alone.
let stale = '';
tools.subscribe(() => {
  const s = tools.get();
  const w = voiceCutSetup.get();
  if (w.file && s.file !== w.file) {
    stale = formatParts(w.parts);
    voiceCutSetup.forget();
  }
  if (stale && s.tool === TOOL_ID) {
    const was = stale;
    stale = '';
    if (String(s.values[SECTIONS_KEY] ?? '') === was) tools.set(SECTIONS_KEY, '');
  }
});

export const useVoiceCutSetup = (): VoiceCutSetupState => useSyncExternalStore(voiceCutSetup.subscribe, voiceCutSetup.get);
