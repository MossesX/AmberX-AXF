/**
 * lib-dropdown (ai.amberx.axf.dropdown): the framework's drop-down for web apps. The component is the framework's own
 * (framework/react/components/Dropdown.tsx on framework/core/dropdown.mjs), for new apps (SelectField, which only
 * the old console's pieces use, stays a native select: rule 24); this library adds its settings (Settings → Plugins → Drop-downs) and re-exports what an app uses.
 * Contract: framework/spec/DROPDOWN.md. The Android half: axf-ui AxfDropdown / AxfDropdownView.
 */
import type { AxfWebLibrary } from '../../react/library';
import { DROPDOWN_SETTING_KEYS } from '../../react/components/Dropdown';
import { DROPDOWN_DEFAULTS } from '../../core/dropdown.mjs';

export { Dropdown, Select, optionsFromChildren, DROPDOWN_SETTING_KEYS, type DropdownProps, type SelectProps } from '../../react/components/Dropdown';
export { askYesNo, tellMessage, createDropdown, closeOpenDropdown, dropdownAt, listDropdowns, voicePick, timeOptions, monthGrid, DROPDOWN, DROPDOWN_DEFAULTS } from '../../core/dropdown.mjs';

export const DROPDOWN_TAB = 'dropdown';

export const dropdownLibrary: AxfWebLibrary = {
  id: 'ai.amberx.axf.dropdown',
  label: 'Drop-downs',
  version: '1.0.0',
  builtWith: { model: 'claude-opus-5-5', builtAt: '2026-12-27' },
  settingsTabs: [{ id: DROPDOWN_TAB, label: 'Drop-downs', icon: 'chevron-down', parent: 'plugins', order: 60 }],
  settings: [{
    id: 'dropdown.behaviour', tab: DROPDOWN_TAB, label: 'Drop-downs', icon: 'chevron-down', order: 10,
    description: 'How every drop-down in this app behaves. Each one still follows the theme: its colours, sizes, shape and motion come from the look in force.',
    settings: [
      { key: DROPDOWN_SETTING_KEYS.searchAt, label: 'Search box from this many choices', description: 'A list this long or longer shows a search box at its top.', kind: 'number', default: DROPDOWN_DEFAULTS.searchAt, min: 2, max: 100, step: 1, scope: 'device' },
      { key: DROPDOWN_SETTING_KEYS.phoneSheet, label: 'Long lists open as a sheet on a phone', description: 'On a phone a long list opens from the bottom of the screen, above the keyboard, where a thumb reaches it.', kind: 'toggle', default: true, scope: 'device' },
    ],
  }],
};

export default dropdownLibrary;
