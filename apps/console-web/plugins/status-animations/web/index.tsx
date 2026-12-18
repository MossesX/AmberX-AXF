/**
 * Status animations console plugin (ai.amberx.axf.console.status-animations; Brett, Dec 18 2026: "make the animations
 * [in] the orchestrator a plugin … you can configure them to the moon").
 *
 * Owns the animation of every pipeline build status and step status: the settings (Settings → Plugins → Status
 * animations, panel.tsx), the stylesheet that draws them (store.ts) and the capability `axf.status-animations@1` other
 * plugins read through web/client.ts (badges, slots-dialog rows and grid rows animate through its attributes; their
 * menus show its "Animation settings" and "Animations…" items only while it is installed and on).
 *
 * Every setting and menu item is an action (`status-animations.<verb>:<args…>`), so each is also a console-control@1
 * function: REST /api/console-control, MCP console_control_*, `axf console`, voice.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { OPTIONS, type Section, type Values } from './engine.ts';
import { appMenu } from './menu';
import { AnimationsPanel } from './panel';
import {
  FOLDER, ID, TAB, TITLE, apply, copy, fold, getState, inherit, jump, known, open, parseValue, paste, preset, preview, reload, resetAll, resetOne, setGlobal, setValues, start, swap, turn,
} from './store';
import './status-animations.css';

const d = (v = '') => { try { return decodeURIComponent(v); } catch { return v; } };
const SECTIONS_OK = new Set(['all', 'motion', 'look', 'still', 'where']);
const KEYS = new Set<string>(['on', ...OPTIONS.map((o) => o.id)]);

export const plugin: AxfWebLibrary = {
  id: ID, // equals plugin.json "id"
  label: TITLE,
  version: '0.1.0',
  appMenu,
  provides: ['axf.status-animations@1'],
  builtWith: { model: 'opus', builtAt: '2026-12-18' },
  register(rt) {
    start(rt);
    const actions = { register: (id: string, fn: (args: string[]) => unknown, meta: Record<string, unknown>) => rt.actions.register(id, (args: string[]) => fn((args ?? []).map((a) => d(a))), { params: true, ...meta } as never) };
    const need = (id: string) => { if (known(id)) return true; rt.toast(`No status ${id || '(none named)'}. Statuses look like build:building or step:running.`, 'warning', TITLE); return false; };

    actions.register('status-animations.load', () => undefined, { label: 'Status animations: load (other plugins ask for it)', params: false, searchable: false, effect: 'read' });
    actions.register('status-animations.open', () => open(), { label: 'Status animations: open the settings', params: false, effect: 'navigate' });
    actions.register('status-animations.open-status', ([id = '']) => { if (need(id)) open(id); }, { label: 'Status animations: open one status\'s animation settings (build:building, step:running…)', effect: 'navigate' });
    actions.register('status-animations.fold', ([id = '']) => fold(id), { label: 'Status animations: fold a status\'s options', searchable: false, effect: 'navigate' });
    actions.register('status-animations.reload', () => void reload(), { label: 'Status animations: reload', params: false, effect: 'read' });
    actions.register('status-animations.set', ([id = '', key = '', value = '']) => {
      if (!need(id)) return;
      if (!KEYS.has(key)) { rt.toast(`No option ${key}; options are ${[...KEYS].join(', ')}.`, 'warning', TITLE); return; }
      const v = parseValue(key, value);
      if (v === null) inherit(id, key as keyof Values); else setValues(id, { [key]: v } as Partial<Values>);
    }, { label: 'Status animations: set an option of a status (status, option, value; "default" goes back to the global default)' });
    actions.register('status-animations.global', ([key = '', value = '']) => {
      if (!['on', 'preview', ...OPTIONS.filter((o) => o.inherit).map((o) => o.id)].includes(key)) { rt.toast(`${key} is not a global default.`, 'warning', TITLE); return; }
      if (key === 'on') void turn('all', parseValue(key, value) ? 'on' : 'off');
      else setGlobal({ [key]: parseValue(key, value) });
    }, { label: 'Status animations: set a global default every status follows (option, value), or on / preview' });
    actions.register('status-animations.on', ([id = 'all', how = 'flip']) => { if (id === 'all' || need(id)) void turn(id, how === 'on' || how === 'off' ? how : 'flip'); }, { label: 'Status animations: turn a status\'s animation (or all) on, off or flip it' });
    actions.register('status-animations.preview', ([id = '']) => { if (need(id)) preview(id); }, { label: 'Status animations: preview a status\'s animation', effect: 'navigate' });
    actions.register('status-animations.copy', ([id = '']) => { if (need(id)) copy(id); }, { label: 'Status animations: copy a status\'s settings', searchable: false });
    actions.register('status-animations.paste', ([id = '', section = 'all']) => { if (need(id)) paste(id, (SECTIONS_OK.has(section) ? section : 'all') as Section | 'all'); }, { label: 'Status animations: paste copied settings onto a status (all, motion, look, still, where)', searchable: false });
    actions.register('status-animations.apply', ([from = '', section = 'all', to = 'all']) => { if (need(from)) void apply(from, (SECTIONS_OK.has(section) ? section : 'all') as Section | 'all', to); }, { label: 'Status animations: apply a section of a status to other statuses (from, section, to: ids or all)' });
    actions.register('status-animations.swap', ([a = '', b = '']) => { if (need(a) && need(b)) void swap(a, b); }, { label: 'Status animations: swap two statuses\' animations' });
    actions.register('status-animations.preset', ([id = '', p = '']) => { if (need(id)) void preset(id, p); }, { label: 'Status animations: give a status a preset from the library' });
    actions.register('status-animations.reset', ([id = '']) => { if (need(id)) void resetOne(id); }, { label: 'Status animations: reset one status to its default animation' });
    actions.register('status-animations.reset-all', () => void resetAll(), { label: 'Status animations: reset every status and the global defaults', params: false });
    actions.register('status-animations.jump', ([id = '', where = '']) => { if (need(id)) jump(id, where); }, { label: 'Status animations: show where a status plays (the page that registered it)', effect: 'navigate', searchable: false });
    actions.register('status-animations.list', () => rt.toast(getState().statuses.map((r) => `${r.id}${r.values.on ? '' : ' (off)'}`).join(', '), 'info', TITLE), { label: 'Status animations: list the statuses', params: false, effect: 'read' });
  },
  settingsTabs: [{ id: FOLDER, label: 'Status animations', icon: 'sparkles', parent: 'plugins', order: 48, description: 'The animation of every build and step status: badges, the slots dialog and grid rows.' }],
  settingsPanels: [
    { id: 'status-animations.list', tab: TAB, title: 'Animations', icon: 'sparkles', order: 10, render: () => <AnimationsPanel /> },
    { id: 'status-animations.lifecycle', tab: TAB, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
};
