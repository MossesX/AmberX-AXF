/**
 * The shared toolbar and the status bar of the IDE shell (framework toolbar + status controls).
 * Toolbar groups come from ./model.mjs; the command search and Settings are always present.
 */
import { el, icon, clear } from '../menus/dom.mjs';

export function mountToolbar(root, { getGroups, getProject, onRun, onPalette, paletteShortcut = () => '', label = 'Android Builder toolbar' }) {
  const bar = el('div', { class: 'fx-toolbar ab-toolbar', role: 'toolbar', aria: { label }, 'data-axf-toolbar': 'android-builder.main', 'data-fx-ctx-target': 'toolbar' });
  root.append(bar);

  const button = (item) => {
    const tip = item.shortcutLabel ? `${item.title} (${item.shortcutLabel})` : item.title;
    const glyph = icon(item.icon, 16);
    const btn = el('button', {
      class: ['fx-toolbtn', item.checked && 'is-on', item.danger && 'fx-toolbtn--danger'], type: 'button', title: tip, disabled: item.disabled || undefined,
      aria: { label: item.title, pressed: item.checked === undefined ? null : String(!!item.checked) }, dataset: { action: item.action },
    }, glyph, item.showLabel || !glyph ? el('span', { class: 'fx-toolbtn__label', text: item.title }) : null);
    btn.addEventListener('click', () => onRun?.(item));
    return btn;
  };

  function render() {
    clear(bar);
    const project = getProject?.() ?? {};
    const name = typeof project.name === 'string' && project.name.trim() ? project.name.trim() : '';
    bar.append(el('div', { class: 'fx-toolbar__group ab-toolbar__project', title: name ? `Project: ${name}` : 'No project open' },
      icon('smartphone', 16), el('span', { class: 'ab-toolbar__name', text: name || 'No project open' })));
    const groups = getGroups();
    const shell = groups[groups.length - 1];
    for (const g of groups.slice(0, -1)) bar.append(el('div', { class: 'fx-toolbar__group', dataset: { group: g.id } }, g.items.map(button)));
    const hint = paletteShortcut();
    const search = el('button', { class: 'fx-toolbtn ab-toolbar__search', type: 'button', title: hint ? `Search commands (${hint})` : 'Search commands', aria: { label: 'Search commands', haspopup: 'dialog' } },
      icon('search', 16), el('span', { class: 'fx-toolbtn__label', text: 'Search commands' }), hint ? el('kbd', { class: 'fx-kbd', text: hint }) : null);
    search.addEventListener('click', () => onPalette?.());
    // search and Settings stay pinned at the end while the rest of the toolbar scrolls on a narrow screen
    bar.append(el('div', { class: 'ab-toolbar__grow' }), el('div', { class: 'ab-toolbar__end' }, search, el('div', { class: 'fx-toolbar__group', dataset: { group: shell.id } }, shell.items.map(button))));
  }
  render();
  return { render, el: bar };
}

/**
 * The status bar: a state dot + message on the left, then items plugins add, then the shell's own facts.
 * setMessage(text, { kind: 'info' | 'busy' | 'error' | 'success', timeout }) · setItem(id, { text, title, icon, onClick, order }) · removeItem(id)
 */
export function mountStatusBar(root, { label = 'Status' } = {}) {
  const dot = el('span', { class: 'fx-status__dot', 'aria-hidden': 'true' });
  const message = el('span', { class: 'ab-status__message', role: 'status', aria: { live: 'polite' }, text: 'Ready' });
  const itemsEl = el('span', { class: 'ab-status__items' });
  const bar = el('footer', { class: 'fx-status ab-status', aria: { label } }, dot, message, el('span', { class: 'fx-status__grow' }), itemsEl);
  root.append(bar);
  const items = new Map();
  let timer = null, idle = 'Ready';

  function renderItems() {
    clear(itemsEl);
    const sorted = [...items.values()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    sorted.forEach((it, i) => {
      if (i > 0) itemsEl.append(el('span', { class: 'fx-status__sep', 'aria-hidden': 'true' }));
      const content = [icon(it.icon, 12), el('span', { text: it.text })];
      const node = it.onClick
        ? el('button', { class: 'ab-status__item', type: 'button', title: it.title ?? it.text, 'data-fx-row': '', dataset: { id: it.id }, onclick: () => it.onClick() }, content)
        : el('span', { class: 'ab-status__item', title: it.title ?? null, dataset: { id: it.id } }, content);
      itemsEl.append(node);
    });
  }

  return {
    el: bar,
    setMessage(text, { kind = 'info', timeout = kind === 'busy' ? 0 : 4000 } = {}) {
      clearTimeout(timer);
      message.textContent = text || idle;
      bar.dataset.state = text ? kind : 'info';
      if (text && timeout > 0) timer = setTimeout(() => { message.textContent = idle; bar.dataset.state = 'info'; }, timeout);
    },
    setIdle(text) { idle = text || 'Ready'; if (!timer && (bar.dataset.state ?? 'info') === 'info') message.textContent = idle; },
    setItem(id, def) { items.set(id, { id, ...def }); renderItems(); },
    removeItem(id) { if (items.delete(id)) renderItems(); },
  };
}

/** Toasts for results the user must not miss (a failed action). Uses the framework's toast control. */
export function createToasts() {
  const wrap = el('div', { class: 'fx-toasts ab-toasts', role: 'region', aria: { label: 'Notifications', live: 'assertive' } });
  document.body.append(wrap);
  return function toast(text, { kind = 'info', timeout = 6000, title = '' } = {}) {
    const glyph = { danger: 'x-circle', warning: 'alert', success: 'check-circle' }[kind] ?? 'info';
    const close = el('button', { class: 'fx-iconbtn', type: 'button', title: 'Dismiss', aria: { label: 'Dismiss' } }, icon('x', 14));
    const node = el('div', { class: ['fx-toast', kind !== 'info' && `fx-toast--${kind}`, 'ab-toast'], role: kind === 'danger' ? 'alert' : 'status' },
      icon(glyph, 16), el('div', { class: 'ab-toast__text' }, title ? el('strong', { text: title }) : null, el('span', { text })), close);
    const drop = () => node.remove();
    close.addEventListener('click', drop);
    wrap.append(node);
    if (timeout > 0) setTimeout(drop, timeout);
    return drop;
  };
}
