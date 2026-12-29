/**
 * lib-skins (ai.amberx.axf.skins): every skin the framework ships, the parts a skin sets, how one is checked and how
 * one is put on (library.json says where each lives). The skins are the asset@1 files in framework/assets/skin; the
 * desktop's parts are desk-skin@1 (framework/core/engines/desk-skin.mjs); a look is compiled from a skin by
 * framework/core/amberx-look.ts. An app or plugin reads them from here, on the desktop or when it runs by itself, and
 * gets the same result. No settings of its own (library.json `settingsNone` says why).
 */
import type { AxfWebLibrary } from '../../react/library';
import library from './library.json';

export {
  DESK_SKIN_FRAME, DESK_SKIN_FRAMEWORK, DESK_SKIN_PARTS, DESK_SKIN_PART_IDS, DESK_SKIN_DEFAULTS, DESK_SKIN_VARS, DESK_SKIN_ATTRS, DESK_WALL_STYLES,
  deskSkin, deskSkinParts, deskSkinProblems, deskSkinDistance, contrast, parseColor,
} from '../../core/engines/desk-skin.mjs';
export { shellLook, lookCss, previewLook, skinShips, STARTER_SKIN } from '../../core/amberx-look';

/** The skins every app and the desktop offer, in order (the library's presets). */
export const SKIN_PRESETS: readonly string[] = Object.freeze([...library.skins.presets]);
/** Where the skins are: one copy, the asset files. */
export const SKINS_DIR = library.skins.dir;

export const skinsLibrary: AxfWebLibrary = {
  id: library.id,
  label: 'Skins',
  version: library.version,
};

export default skinsLibrary;
