/**
 * The builder's Settings dialog: a framework dialog with its own level toolbar (search, reset), a section list
 * and the section's fields. The shell's sections come from ./model.mjs; a plugin adds a section with
 * host.menus.add('settings', { id, title, icon, order, render(el, host) }).
 */
import { el, icon, clear, trapFocus } from '../menus/dom.mjs';
import { eventCombo } from '../menus/shortcuts.mjs';
import { SECTIONS } from './model.mjs';

export function createSettingsDialog(api) {
  let backdrop = null, release = null, section = SECTIONS[0].id, query = '', capture = null;

  const title = el('h2', { id: 'ab-settings-title', text: 'Settings' });
  const closeBtn = el('button', { class: 'fx-iconbtn', type: 'button', title: 'Close', aria: { label: 'Close settings' } }, icon('x', 16));
  const searchInput = el('input', { type: 'search', placeholder: 'Search settings', aria: { label: 'Search settings' } });
  const resetSection = el('button', { class: 'fx-toolbtn', type: 'button', title: 'Reset this section to its defaults' }, icon('refresh', 16), el('span', { class: 'fx-toolbtn__label', text: 'Reset section' }));
  const resetAll = el('button', { class: 'fx-toolbtn', type: 'button', title: 'Reset every builder setting to its default' }, icon('undo', 16), el('span', { class: 'fx-toolbtn__label', text: 'Reset all' }));
  const toolbar = el('div', { class: 'fx-toolbar ab-settings__toolbar', role: 'toolbar', aria: { label: 'Settings toolbar' }, 'data-axf-toolbar': 'android-builder.settings' },
    el('div', { class: 'fx-search ab-settings__search' }, icon('search', 16), searchInput), el('div', { class: 'ab-toolbar__grow' }), el('div', { class: 'fx-toolbar__group' }, resetSection, resetAll));
  const nav = el('nav', { class: 'fx-nav fx-nav--list ab-settings__nav', aria: { label: 'Settings sections' }, 'data-axf-nav': 'android-builder.settings' });
  const picker = el('select', { class: 'fx-input ab-settings__picker', aria: { label: 'Settings section' } });
  const pane = el('div', { class: 'ab-settings__pane fx-stack', tabindex: '-1' });
  const dialog = el('div', { class: 'fx-dialog ab-settings', role: 'dialog', tabindex: '-1', 'data-fx-dialog-size': 'wide', aria: { modal: 'true', labelledby: 'ab-settings-title' } },
    el('div', { class: 'fx-dialog__head' }, icon('settings', 18), title, closeBtn), toolbar,
    el('div', { class: 'ab-settings__body' }, nav, el('div', { class: 'ab-settings__main' }, picker, pane)));

  const sections = () => {
    const extra = (api.getExtraSections?.() ?? []).filter((s) => s && s.id && typeof s.render === 'function')
      .map((s) => ({ id: String(s.id), title: s.title ?? s.label ?? String(s.id), icon: s.icon || 'sliders', description: s.description ?? '', order: s.order ?? 100, render: s.render }))
      .sort((a, b) => a.order - b.order);
    const base = SECTIONS.filter((s) => s.id !== 'plugins' && s.id !== 'about');
    return [...base, ...extra, ...SECTIONS.filter((s) => s.id === 'plugins' || s.id === 'about')];
  };

  const matches = (...texts) => !query || texts.some((t) => String(t ?? '').toLowerCase().includes(query));

  function fieldRow(f, values) {
    const id = `ab-set-${f.key.replace(/[^a-z0-9]+/gi, '-')}`;
    const text = el('div', { class: 'ab-settings__text' }, el('label', { class: 'ab-settings__label', for: id, id: `${id}-label`, text: f.label }), f.description ? el('span', { class: 'fx-muted fx-small', text: f.description }) : null);
    let control;
    if (f.type === 'switch') {
      const input = el('input', { class: 'fx-switch__input', type: 'checkbox', role: 'switch', id, checked: values[f.key] === true });
      input.addEventListener('change', () => api.setValue(f.key, input.checked));
      control = el('span', { class: 'fx-switch' }, input, el('span', { class: 'fx-switch__track' }, el('span', { class: 'fx-switch__thumb' })));
    } else if (f.type === 'segmented') {
      control = el('div', { class: 'fx-seg', role: 'radiogroup', id, aria: { labelledby: `${id}-label` } }, f.options.map((o) => {
        const on = values[f.key] === o.value;
        const b = el('button', { class: ['fx-seg__opt', on && 'is-on'], type: 'button', role: 'radio', aria: { checked: String(on) }, text: o.label });
        b.addEventListener('click', () => api.setValue(f.key, o.value));
        return b;
      }));
    } else {
      control = el('select', { class: 'fx-input ab-settings__select', id }, f.options.map((o) => el('option', { value: o.value, text: o.label, selected: values[f.key] === o.value })));
      control.addEventListener('change', () => api.setValue(f.key, control.value));
    }
    return el('div', { class: 'ab-settings__row', dataset: { key: f.key } }, text, control);
  }

  function renderFields(sectionId) {
    const values = api.getValues();
    const rows = api.schema.filter((f) => f.section === sectionId && (!f.showWhen || f.showWhen(values)) && matches(f.label, f.description)).map((f) => fieldRow(f, values));
    return rows;
  }

  function renderWorkspace() {
    const out = [];
    const layout = api.getLayout?.();
    if (layout?.options?.length && matches('IDE layout', 'layout', ...layout.options.map((o) => o.label))) {
      out.push(el('div', { class: 'fx-section' },
        el('div', { class: 'ab-settings__intro' }, el('span', { class: 'ab-settings__label', id: 'ab-set-layout-label', text: 'IDE layout' }), el('span', { class: 'fx-muted fx-small', text: 'How the windows of the builder are arranged.' })),
        el('div', { class: 'fx-choices', role: 'radiogroup', aria: { labelledby: 'ab-set-layout-label' } }, layout.options.map((o) => {
          const on = layout.current === o.value;
          const b = el('button', { class: ['fx-choice', on && 'is-active'], type: 'button', role: 'radio', aria: { checked: String(on) } },
            el('span', { class: 'fx-choice__top' }, icon(o.icon || 'layout', 16), el('span', { class: 'fx-choice__title', text: o.label }), on ? icon('check', 14) : null),
            o.description ? el('span', { class: 'fx-choice__text', text: o.description }) : null);
          b.addEventListener('click', () => api.setLayout(o.value));
          return b;
        }))));
    }
    return [...out, ...renderFields('workspace')];
  }

  function renderKeyboard() {
    const { rows, conflicts } = api.getKeyboard();
    const out = [];
    if (conflicts.length) {
      out.push(el('div', { class: 'fx-note is-warning', role: 'status' }, icon('alert', 16), el('div', { class: 'fx-note__body' },
        el('p', { text: `${conflicts.length} shortcut${conflicts.length === 1 ? ' is' : 's are'} used twice. The first command keeps it:` }),
        conflicts.map((c) => el('p', { class: 'fx-small', text: `${c.label}: ${c.keptTitle} (not ${c.droppedTitle})` })))));
    }
    const shown = rows.filter((r) => matches(r.title, r.category, r.label, r.action));
    let category = null;
    const table = el('div', { class: 'ab-keys', role: 'list' });
    for (const r of shown) {
      if (r.category !== category) { category = r.category; table.append(el('div', { class: 'fx-eyebrow ab-keys__head', text: category })); }
      const change = el('button', { class: 'fx-btn fx-btn--ghost fx-btn--sm', type: 'button', text: r.label ? 'Change' : 'Set' });
      const keys = el('span', { class: 'ab-keys__combo' }, r.label ? el('kbd', { class: 'fx-kbd', text: r.label }) : el('span', { class: 'fx-muted fx-small', text: 'None' }));
      change.addEventListener('click', () => {
        if (capture) capture.cancel();
        change.textContent = 'Press keys…';
        change.classList.add('is-busy');
        const onKey = (e) => {
          e.preventDefault(); e.stopPropagation();
          if (e.key === 'Escape') { capture.cancel(); return; }
          if (e.key === 'Backspace' || e.key === 'Delete') { capture.done(); api.setShortcut(r.action, ''); return; }
          const combo = eventCombo(e);
          if (!combo) return;
          capture.done();
          api.setShortcut(r.action, combo);
        };
        const stop = () => { document.removeEventListener('keydown', onKey, true); capture = null; };
        capture = { cancel: () => { stop(); renderPane(); }, done: stop };
        document.addEventListener('keydown', onKey, true);
      });
      const reset = r.isOverride ? el('button', { class: 'fx-iconbtn', type: 'button', title: 'Reset to default', aria: { label: `Reset shortcut for ${r.title}` } }, icon('undo', 14)) : null;
      reset?.addEventListener('click', () => api.setShortcut(r.action, null));
      table.append(el('div', { class: 'ab-keys__row', role: 'listitem', dataset: { action: r.action } }, el('span', { class: 'ab-keys__title', text: r.title }), keys, el('span', { class: 'fx-row fx-row--tight' }, reset, change)));
    }
    if (!shown.length) table.append(el('div', { class: 'fx-empty', text: query ? 'No commands match' : 'No commands yet' }));
    out.push(el('p', { class: 'fx-muted fx-small', text: 'Choose Change, then press the keys. Backspace removes a shortcut, Esc cancels.' }), table);
    return out;
  }

  function renderPlugins() {
    const plugins = (api.getPlugins?.() ?? []).filter((p) => matches(p.name, p.id, p.description));
    if (!plugins.length) return [el('div', { class: 'fx-empty', text: query ? 'No plugins match' : 'No plugins are installed yet. Everything a plugin adds (windows, menus, commands) appears here.' })];
    return [el('div', { class: 'fx-stack fx-stack--sm' }, plugins.map((p) => {
      let toggle = null;
      if (p.canToggle) {
        const input = el('input', { class: 'fx-switch__input', type: 'checkbox', role: 'switch', checked: p.enabled !== false, aria: { label: `${p.name} enabled` } });
        input.addEventListener('change', () => api.togglePlugin(p.id, input.checked));
        toggle = el('span', { class: 'fx-switch' }, input, el('span', { class: 'fx-switch__track' }, el('span', { class: 'fx-switch__thumb' })));
      }
      return el('div', { class: 'fx-card ab-settings__plugin', dataset: { plugin: p.id } }, icon('package', 18),
        el('div', { class: 'ab-settings__text' }, el('strong', { text: p.name }), el('span', { class: 'fx-muted fx-small', text: [p.version && `Version ${p.version}`, p.description].filter(Boolean).join(' · ') || p.id })),
        p.error ? el('span', { class: 'fx-chip fx-chip--danger', text: 'Failed to load', title: p.error }) : p.enabled === false ? el('span', { class: 'fx-chip', text: 'Off' }) : null, toggle);
    }))];
  }

  function renderAbout() {
    return [el('div', { class: 'ab-about' }, (api.getAbout?.() ?? []).filter((r) => matches(r.label, r.value)).map((r) => [el('span', { class: 'fx-muted', text: r.label }), el('span', { text: r.value })]))];
  }

  function renderPane() {
    const list = sections();
    const cur = list.find((s) => s.id === section) ?? list[0];
    section = cur.id;
    clear(nav).append(el('div', { class: 'fx-nav__section' }, list.map((s) => {
      const b = el('button', { class: ['fx-nav__item', s.id === section && 'is-active'], type: 'button', aria: { current: s.id === section ? 'page' : null }, dataset: { section: s.id } }, icon(s.icon, 16), el('span', { text: s.title }));
      b.addEventListener('click', () => { section = s.id; renderPane(); pane.focus(); });
      return b;
    })));
    clear(picker).append(...list.map((s) => el('option', { value: s.id, text: s.title, selected: s.id === section })));
    clear(pane);
    pane.append(el('div', { class: 'fx-pagehead' }, el('div', {}, el('h3', { text: cur.title }), cur.description ? el('p', { class: 'fx-muted', text: cur.description }) : null)));
    let body;
    if (cur.render) {
      const host = el('div', { class: 'ab-settings__plugin-section' });
      try { cur.render(host, api.host); } catch (err) { console.error(`[android-builder] settings section "${cur.id}" failed`, err); host.append(el('div', { class: 'fx-note is-danger', text: 'This section could not be shown.' })); }
      body = [host];
    } else if (cur.id === 'workspace') body = renderWorkspace();
    else if (cur.id === 'keyboard') body = renderKeyboard();
    else if (cur.id === 'plugins') body = renderPlugins();
    else if (cur.id === 'about') body = renderAbout();
    else body = renderFields(cur.id);
    if (!body.length) body = [el('div', { class: 'fx-empty', text: 'No settings match' })];
    pane.append(...body);
    const own = !cur.render && api.schema.some((f) => f.section === cur.id) || cur.id === 'keyboard';
    resetSection.disabled = !own;
  }

  function close() {
    if (!backdrop) return;
    capture?.done();
    backdrop.remove();
    backdrop = null;
    release?.();
    release = null;
    api.onClose?.();
  }

  closeBtn.addEventListener('click', close);
  picker.addEventListener('change', () => { section = picker.value; renderPane(); });
  searchInput.addEventListener('input', () => { query = searchInput.value.trim().toLowerCase(); renderPane(); });
  resetSection.addEventListener('click', () => {
    if (section === 'keyboard') api.resetShortcuts();
    else api.resetKeys(api.schema.filter((f) => f.section === section).map((f) => f.key));
  });
  resetAll.addEventListener('click', () => { api.resetKeys(api.schema.map((f) => f.key)); api.resetShortcuts(); });
  dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !capture) { e.preventDefault(); e.stopPropagation(); close(); } });

  return {
    open(sectionId) {
      if (sectionId && sections().some((s) => s.id === sectionId)) section = sectionId;
      if (!backdrop) {
        backdrop = el('div', { class: 'fx-backdrop ab-settings__backdrop' }, dialog);
        backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) close(); });
        document.body.append(backdrop);
        release = trapFocus(dialog);
        query = ''; searchInput.value = '';
      }
      renderPane();
      dialog.focus();
    },
    close,
    isOpen: () => !!backdrop,
    /** Re-draws the open dialog after a value changed (keeps the section and the search). */
    refresh() { if (backdrop && !capture) { const focusKey = document.activeElement?.closest?.('[data-key]')?.dataset.key; renderPane(); if (focusKey) pane.querySelector(`[data-key="${focusKey}"] :is(input, select, .is-on)`)?.focus(); } },
  };
}
