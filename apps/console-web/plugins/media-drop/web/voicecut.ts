/**
 * Media Drop's one Voice Cut tool (core.ts createVoiceCut) on this plugin's server routes. It lives outside the page,
 * so a long cut carries on while Brett looks at another screen, and the joined file shows in the list when it lands.
 */
import { useSyncExternalStore } from 'react';
import { createVoiceCut, type VoiceCutState } from './core';
import { page, voiceCutApi } from './api';

export const voiceCut = createVoiceCut({
  server: voiceCutApi,
  onSaved: () => page.refresh(),
});

export const useVoiceCut = (): VoiceCutState => useSyncExternalStore(voiceCut.subscribe, voiceCut.get);
