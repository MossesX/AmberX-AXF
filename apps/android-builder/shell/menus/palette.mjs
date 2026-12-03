/**
 * Command palette: a searchable list of every host action. Enter runs the highlighted action; an action that
 * declares params gets a short form first (text, number, switch or choice per param), so every action a plugin
 * registers is drivable from the keyboard with no extra code. Model: ./palette-model.mjs.
 */
import { el, icon, clear, trapFocus } from './dom.mjs';
import { coerceParams, rankPalette } from './palette-model.mjs';

export function createPalette({ getEntries, getRecent = () => [], onRun, label = 'Command palette' }) {
  let backdrop = null, release = null, active = 0, results = [], form = null;

  const input = el('input', { class: 'ab-palette__input', type: 'text', placeholder: 'Search commands', autocomplete: 'off', spellcheck: false, role: 'combobox', aria: { label, expanded: 'true', controls: 'ab-palette-list', autocomplete: 'list' } });
  const list = el('div', { class: 'fx-search__results ab-palette__list', id: 'ab-palette-list', role: 'listbox', aria: { label: 'Commands' } });
  const hint = el('div', { class: 'ab-palette__hint fx-muted fx-small' },
    el('span', {}, el('kbd', { class: 'fx-kbd', text: '↑↓' }), ' move'), el('span', {}, el('kbd', { class: 'fx-kbd', text: 'Enter' }), ' run'), el('span', {}, el('kbd', { class: 'fx-kbd', text: 'Esc' }), ' close'));
  const search = el('div', { class: 'fx-search ab-palette__search' }, icon('search', 16), input);
  const body = el('div', { class: 'ab-palette__body' }, search, list, hint);
  const dialog = el('div', { class: 'fx-dialog ab-palette', role: 'dialog', tabindex: '-1', aria: { modal: 'true', label } }, body);

  function close() {
    if (!backdrop) return;
    backdrop.remove();
    backdrop = null;
    form = null;
    release?.();
    release = null;
  }

  function setActive(i) {
    active = results.length ? (i + results.length) % results.length : 0;
    [...list.children].forEach((row, ri) => {
      row.classList.toggle('is-active', ri === active);
      row.setAttribute('aria-selected', String(ri === active));
      if (ri === active) { row.scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', row.id); }
    });
  }

  function renderList() {
    results = rankPalette(getEntries(), input.value, getRecent());
    clear(list);
    if (!results.length) { list.append(el('div', { class: 'fx-search__empty', text: 'No commands match' })); input.removeAttribute('aria-activedescendant'); return; }
    const recent = new Set(input.value.trim() ? [] : getRecent());
    results.forEach((e, i) => {
      const row = el('div', { class: 'fx-search__hit', role: 'option', id: `ab-palette-opt-${i}`, dataset: { id: e.id } },
        icon(e.icon || 'zap', 16),
        el('span', { class: 'fx-search__text' }, el('span', { class: 'fx-search__label', text: e.title }), e.description ? el('span', { class: 'fx-search__detail', text: e.description }) : null),
        recent.has(e.id) ? el('span', { class: 'fx-search__kind', text: 'Recent' }) : el('span', { class: 'fx-search__kind', text: e.category }),
        e.shortcutLabel ? el('kbd', { class: 'fx-kbd', text: e.shortcutLabel }) : null);
      row.addEventListener('click', () => choose(e));
      row.addEventListener('pointermove', () => { if (active !== i) setActive(i); });
      list.append(row);
    });
    setActive(0);
  }

  function choose(entry, preset) {
    // params are asked for unless the caller already supplied a complete set
    if (entry.params.length && (preset === undefined || !coerceParams(entry.params, preset).ok)) return showForm(entry, preset);
    close();
    onRun?.(entry.id, preset ?? {});
  }

  function fieldFor(p, value) {
    const id = `ab-palette-param-${p.name}`;
    let control;
    if (p.type === 'boolean') {
      control = el('label', { class: 'fx-switchrow' }, el('span', { text: p.label }),
        el('span', { class: 'fx-switch' }, el('input', { class: 'fx-switch__input', type: 'checkbox', role: 'switch', id, name: p.name, checked: value === true || p.default === true }), el('span', { class: 'fx-switch__track' }, el('span', { class: 'fx-switch__thumb' }))));
      return el('div', { class: 'fx-field', dataset: { param: p.name } }, control, p.description ? el('span', { class: 'fx-muted fx-small', text: p.description }) : null, el('span', { class: 'fx-field__error fx-small', role: 'alert' }));
    }
    if (p.options) {
      control = el('select', { class: 'fx-input fx-field__input', id, name: p.name },
        el('option', { value: '', text: p.required ? 'Choose…' : 'Default', disabled: p.required || undefined, selected: value === undefined && p.default === undefined }),
        p.options.map((o) => el('option', { value: String(o.value), text: o.label, selected: String(value ?? p.default ?? '') === String(o.value) })));
    } else if (p.type === 'object' || p.type === 'array' || p.type === 'json') {
      control = el('textarea', { class: 'fx-input fx-field__input', id, name: p.name, rows: '3', spellcheck: false, placeholder: p.type === 'array' ? '[ ]' : '{ }' });
      if (value !== undefined) control.value = typeof value === 'string' ? value : JSON.stringify(value);
    } else {
      control = el('input', { class: 'fx-input fx-field__input', id, name: p.name, type: p.type === 'number' || p.type === 'integer' ? 'number' : 'text', autocomplete: 'off', placeholder: p.default !== undefined ? String(p.default) : '' });
      if (value !== undefined) control.value = String(value);
    }
    return el('div', { class: 'fx-field', dataset: { param: p.name } },
      el('label', { class: 'fx-field__label', for: id }, p.label, p.required ? ' *' : ''), control,
      p.description ? el('span', { class: 'fx-muted fx-small', text: p.description }) : null,
      el('span', { class: 'fx-field__error fx-small', role: 'alert' }));
  }

  function showForm(entry, preset = {}) {
    form = entry;
    clear(body);
    const fields = entry.params.map((p) => fieldFor(p, preset?.[p.name]));
    const submit = el('button', { class: 'fx-btn', type: 'submit' }, icon('play', 14), 'Run');
    const back = el('button', { class: 'fx-btn fx-btn--ghost', type: 'button', onclick: () => { showSearch(); } }, 'Back');
    const formEl = el('form', { class: 'fx-stack ab-palette__form', novalidate: true },
      el('div', { class: 'fx-row' }, icon(entry.icon || 'zap', 16), el('h2', { class: 'ab-palette__title', text: entry.title })),
      entry.description ? el('p', { class: 'fx-muted fx-small ab-palette__desc', text: entry.description }) : null,
      fields, el('div', { class: 'fx-row fx-row--end' }, back, submit));
    formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const values = {};
      for (const p of entry.params) {
        const c = formEl.elements[p.name];
        values[p.name] = p.type === 'boolean' ? c.checked : c.value;
      }
      const { params, errors, ok } = coerceParams(entry.params, values);
      for (const f of fields) {
        const msg = errors[f.dataset.param] ?? '';
        f.classList.toggle('is-error', !!msg);
        f.querySelector('.fx-field__error').textContent = msg;
      }
      if (!ok) { formEl.querySelector('.is-error input, .is-error select, .is-error textarea')?.focus(); return; }
      close();
      onRun?.(entry.id, params);
    });
    body.append(formEl);
    (formEl.querySelector('input, select, textarea') ?? submit).focus();
  }

  function showSearch() {
    form = null;
    clear(body).append(search, list, hint);
    renderList();
    input.focus();
    input.select();
  }

  input.addEventListener('input', renderList);
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (form) showSearch(); else close(); return; }
    if (form) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'PageDown') { e.preventDefault(); setActive(Math.min(results.length - 1, active + 8)); }
    else if (e.key === 'PageUp') { e.preventDefault(); setActive(Math.max(0, active - 8)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (results[active]) choose(results[active]); }
  });

  /** open({ query, actionId, params }): actionId jumps straight to that action's form (or runs it). */
  function open({ query = '', actionId = '', params } = {}) {
    if (!backdrop) {
      backdrop = el('div', { class: 'fx-backdrop ab-palette__backdrop' }, dialog);
      backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) close(); });
      document.body.append(backdrop);
      release = trapFocus(dialog);
    }
    input.value = query;
    showSearch();
    if (actionId) {
      const entry = getEntries().find((e) => e.id === actionId);
      if (entry) choose(entry, params);
    }
  }

  return { open, close, toggle: () => (backdrop ? close() : open()), isOpen: () => !!backdrop };
}
