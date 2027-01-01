/* ------------------------------------------------------------------ the one toolbar (desktop-toolbar@1) */

/**
 * The desktop's one toolbar. An app lists its tools in groups; the shell answers what the bar is now
 * (framework/core/desktop-toolbar.ts, `toolbarView`: the groups in order, what each tool says, where the layout
 * engine put the bar, the order tools go into More) and this part draws exactly that. No app places buttons of its
 * own above its list: it hands its screen to `withDeskToolbar` and the bar is put at the top, the bottom, the left or
 * the right of it, or left out, as the layout engine says (desktop-layout@1: the window's own layout decides it, by the
 * window's width; desk/windows.mjs hands the place in). How it looks (icons, names or both, the spacing) is the skin's: the look stamps the
 * skin's toolbar on the page and `toolbar.css` reads it; nothing here sets a colour or a size.
 *
 * Every draw makes the page again, and a bar would lose what is being typed into its search box and close its open
 * menu. So a bar is made once and kept (`deskBars`, by its address and window): the next draw gets the same bar,
 * changed only where the view changed (a value, a badge, a tool that shows now), and puts it into the new page. The
 * search box is the same box with the same words and the caret where it was; an open menu stays open with its rows
 * as they are now.
 *
 * What does not fit goes into More, by the width the bar has in its window (it is measured again whenever that
 * changes): tools leave in the order the view says until the rest fit, and come back when there is room. More and
 * every menu are the framework's drop-down (dropdown@1), so they are drawn in the page, placed where they can be seen
 * and worked by keyboard and by voice like every other one. Every tool carries its address and the command it runs.
 */
const deskBars = new Map();
let deskBarTidy = false;

/** The bar of a view (null when it is not shown). `o.window`: the key of the window it is in, when an app has several. */
function deskToolbar(view, commands, o = {}) {
  // a bar no draw asked for any more is let go once the draw is over
  if (!deskBarTidy) {
    deskBarTidy = true;
    queueMicrotask(() => { deskBarTidy = false; for (const [k, b] of deskBars) if (!b.el.isConnected) { b.destroy(); deskBars.delete(k); } });
  }
  if (!view || view.shown === false || view.place === 'none' || !Array.isArray(view.groups)) return null;
  const key = `${o.window ?? ''}|${view.address}`;
  let bar = deskBars.get(key);
  if (!bar) { bar = makeDeskBar(); deskBars.set(key, bar); }
  bar.update(view, commands);
  return bar.el;
}

/** Where a bar may sit: on top, under, or down a side of its screen (a side bar is a column). */
const DESK_BAR_PLACES = ['top', 'bottom', 'left', 'right'];
const deskBarSide = (place) => place === 'left' || place === 'right';

/**
 * A screen with its bar: at the top or on the left the bar comes first, at the bottom or on the right last (the order
 * the keyboard walks them too), and a bar that is not shown leaves the screen as it is. The same bar, with the same
 * words in its search box, wherever the layout engine put it.
 */
function withDeskToolbar(view, commands, body, o = {}) {
  const bar = deskToolbar(view, commands, o);
  const place = bar && DESK_BAR_PLACES.includes(view.place) ? view.place : bar ? 'top' : 'none';
  return el('div', 'amberx-toolframe', { 'data-place': place }, ...(place === 'bottom' || place === 'right' ? parts(body, bar) : parts(bar, body)));
}

/** What a tool is drawn as: its kind, and whether it opens a list (a value with options does). A tool that changes shape is made again. */
const deskToolShape = (t) => `${t.kind}${t.rows ? ':list' : ''}`;

function makeDeskBar() {
  let view = null;
  let commands = new Map();
  /** every tool's own piece, by its id: `{ kind, node, sync(tool), destroy() }` */
  const pieces = new Map();
  const groups = new Map();
  const folded = new Set();
  /** the control that had the keyboard when a draw began, with its caret, until the draw is over and it has it again */
  let holding = null;
  const byId = () => new Map(view.groups.flatMap((g) => g.tools).map((t) => [t.id, t]));
  const can = (command) => Boolean(command) && commands.has(command);
  const press = (node, command, args) => {
    if (!can(command)) return;
    if (!busy || busyQuiet) node.setAttribute('data-axf-waiting', '');
    void run(command, args ?? {});
  };

  const more = createDropdown({ options: [], value: '', bare: true, className: 'fx-toolbtn amberx-toolbar__pick', onChange: (v) => pickRow(more, moreNow, v) });
  let moreNow = [];
  const moreBadge = el('span', 'fx-toolbtn__badge', { hidden: '' });
  const moreBox = el('div', 'fx-toolbar__more amberx-toolbar__more', { hidden: '' }, more.el, moreBadge);
  const bar = el('div', 'fx-toolbar amberx-toolbar', { role: 'toolbar' }, moreBox);

  /** A row of a list was picked: its command runs, and the field says its own name again (a menu shows no value). */
  function pickRow(d, rows, value, keep = false) {
    const row = rows.find((r) => r.value === value);
    if (!keep) d.setValue('');
    if (row && !row.disabled) press(d.el, row.command, row.args);
  }
  /** A list is wide enough to read its rows, however small the button it hangs from: so many letters of the bar's own type. */
  const listWidth = () => { try { return bar.isConnected ? Math.round((parseFloat(getComputedStyle(bar).fontSize) || 0) * 16) : 0; } catch { return 0; } };
  const rowsFor = (rows) => rows.map((r) => ({ value: r.value, label: r.label, hint: r.hint, group: r.group, disabled: Boolean(r.disabled) || !can(r.command) }));
  const setBadge = (node, n, label) => { node.hidden = !n; node.textContent = n ? label || String(n) : ''; };
  const swapIcon = (node, name, was) => {
    if (name === was.name && icons === was.pack) return;
    was.node?.remove();
    was.node = name ? icon(name) : null;
    was.name = name; was.pack = icons;
    if (was.node) node.prepend(was.node);
    node.toggleAttribute('data-noicon', !was.node);
  };

  function makePiece(t) {
    if (t.kind === 'button' || t.kind === 'toggle' || (t.kind === 'value' && !t.rows)) {
      const label = el('span', 'fx-toolbtn__label', {});
      const value = el('span', 'amberx-toolbar__value', { hidden: '' });
      const badge = el('span', 'fx-toolbtn__badge', { hidden: '' });
      const node = el('button', 'fx-toolbtn', { type: 'button' }, label, value, badge);
      const was = {};
      let now = t;
      node.addEventListener('click', (e) => { e.stopPropagation(); press(node, now.command, now.args); });
      return {
        kind: t.kind, node, destroy() {},
        sync(tool) {
          now = tool;
          node.removeAttribute('data-axf-waiting');
          node.className = `fx-toolbtn${tool.danger ? ' fx-toolbtn--danger' : ''}${tool.on ? ' is-on' : ''}`;
          node.disabled = !tool.enabled || !can(tool.command);
          const says = tool.kind === 'value' ? `${tool.label}: ${tool.valueLabel ?? ''}` : tool.kind === 'toggle' ? `${tool.label}: ${tool.on ? 'on' : 'off'}` : tool.label;
          for (const [k, v] of [['data-axf-target', tool.address], ['data-axf-command', tool.command], ['title', tool.title], ['aria-label', `${says}${tool.badge ? `, ${tool.badgeLabel}` : ''}`], ['aria-pressed', tool.kind === 'toggle' ? String(Boolean(tool.on)) : null]]) {
            if (v === null) node.removeAttribute(k); else if (node.getAttribute(k) !== v) node.setAttribute(k, v);
          }
          swapIcon(node, tool.icon, was);
          if (label.textContent !== tool.label) label.textContent = tool.label;
          value.hidden = tool.kind !== 'value';
          if (tool.kind === 'value' && value.textContent !== tool.valueLabel) value.textContent = tool.valueLabel ?? '';
          setBadge(badge, tool.badge, tool.badgeLabel);
        },
      };
    }
    if (t.kind === 'choice') {
      const node = el('div', 'fx-seg amberx-toolbar__choice', { role: 'group' });
      const opts = new Map();
      let now = t;
      return {
        kind: t.kind, node, destroy() {},
        sync(tool) {
          now = tool;
          node.setAttribute('aria-label', tool.label);
          node.setAttribute('title', tool.title);
          node.setAttribute('data-axf-target', tool.address);
          const ids = tool.options.map((x) => x.id);
          if (ids.join() !== [...opts.keys()].join()) {
            opts.clear();
            for (const x of tool.options) {
              const b = el('button', 'fx-seg__opt', { type: 'button' }, el('span', 'amberx-toolbar__optname', {}));
              b.addEventListener('click', (e) => { e.stopPropagation(); const mine = now.options.find((y) => y.id === x.id); if (mine && !mine.on) press(b, mine.command, mine.args); });
              opts.set(x.id, { b, was: {} });
            }
            node.replaceChildren(...[...opts.values()].map((x) => x.b));
          }
          for (const x of tool.options) {
            const { b, was } = opts.get(x.id);
            b.removeAttribute('data-axf-waiting');
            b.className = `fx-seg__opt${x.on ? ' is-on' : ''}`;
            b.disabled = !x.enabled || !can(x.command);
            for (const [k, v] of [['data-axf-target', x.address], ['data-axf-command', x.command], ['aria-pressed', String(x.on)], ['aria-label', `${tool.label}: ${x.label}`], ['title', x.label]]) if (b.getAttribute(k) !== v) b.setAttribute(k, v);
            const name = b.querySelector('.amberx-toolbar__optname');
            if (name.textContent !== x.label) name.textContent = x.label;
            swapIcon(b, x.icon, was);
          }
        },
      };
    }
    if (t.kind === 'search') {
      const input = el('input', '', { type: 'text', role: 'searchbox', autocomplete: 'off', enterkeyhint: 'search', spellcheck: 'false' });
      const clear = el('button', 'fx-search__clear', { type: 'button', 'aria-label': 'Clear the search', title: 'Clear the search', hidden: '' }, ...parts(icon('x')), el('span', 'fx-sr', {}, 'Clear'));
      const node = el('div', 'fx-search amberx-toolbar__search', { role: 'search' }, input, clear);
      const was = {};
      let now = t;
      /** what was typed and the shell has not answered for yet: the view's own words never replace it */
      let typed = null;
      let timer = 0;
      const send = () => {
        clearTimeout(timer);
        const text = input.value;
        if (!can(now.command)) return;
        whenFree(() => { void run(now.command, { ...(now.args ?? {}), [now.arg]: text }, true).finally(() => { if (typed === text) typed = null; }); });
      };
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('input', (e) => { e.stopPropagation(); typed = input.value; clear.hidden = !input.value; clearTimeout(timer); timer = setTimeout(send, 220); });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); typed = input.value; send(); }
        else if (e.key === 'Escape' && input.value) { e.preventDefault(); e.stopPropagation(); input.value = ''; typed = ''; clear.hidden = true; send(); }
      });
      clear.addEventListener('click', (e) => { e.stopPropagation(); input.value = ''; typed = ''; clear.hidden = true; send(); placeFocus(input); });
      return {
        kind: t.kind, node, input, destroy() { clearTimeout(timer); },
        sync(tool) {
          now = tool;
          for (const [k, v] of [['data-axf-target', tool.address], ['data-axf-command', tool.command], ['aria-label', tool.label], ['placeholder', tool.placeholder ?? tool.label], ['title', tool.title]]) if (input.getAttribute(k) !== v) input.setAttribute(k, v);
          input.disabled = !tool.enabled || !can(tool.command);
          swapIcon(node, tool.icon || 'search', was);
          // the words in the box are the person's while they type: the view's only come in when the box is left alone
          if (typed === null && document.activeElement !== input && holding?.field !== input && input.value !== (tool.value ?? '')) input.value = tool.value ?? '';
          clear.hidden = !input.value;
        },
      };
    }
    // a menu, and a value that opens its options: the framework's drop-down
    const isMenu = t.kind === 'menu';
    let rows = [];
    const d = createDropdown({ options: [], value: '', bare: true, className: 'fx-toolbtn amberx-toolbar__pick', onChange: (v) => pickRow(d, rows, v, !isMenu) });
    const name = el('span', 'fx-toolbtn__label amberx-toolbar__pickname', { 'aria-hidden': 'true' });
    const badge = el('span', 'fx-toolbtn__badge', { hidden: '' });
    const node = el('span', 'amberx-toolbar__menu', {}, d.el, badge);
    const was = {};
    return {
      kind: t.kind, node, d, destroy() { d.destroy(); },
      sync(tool) {
        rows = tool.rows ?? [];
        d.el.removeAttribute('data-axf-waiting');
        d.update({
          options: rowsFor(rows), value: isMenu ? '' : rows.find((r) => r.value === `${tool.id}:${tool.value}`)?.value ?? '',
          placeholder: isMenu ? tool.label : tool.valueLabel || tool.label, label: `${tool.label}${tool.badge ? `, ${tool.badgeLabel}` : ''}`, title: tool.title,
          address: tool.address, disabled: !tool.enabled || !rows.length, minWidth: listWidth(),
          className: `fx-toolbtn amberx-toolbar__pick${tool.danger ? ' fx-toolbtn--danger' : ''}`,
        });
        // a value says what it is of before what it is ("Sort" then "Name"); a menu's own name is on its field already
        if (!isMenu) { if (name.textContent !== tool.label) name.textContent = tool.label; if (name.parentNode !== d.el) d.el.prepend(name); }
        swapIcon(d.el, tool.icon, was);
        setBadge(badge, tool.badge, tool.badgeLabel);
      },
    };
  }

  /** Put the groups and their tools where the view has them, moving only what is not there already. */
  function arrange() {
    const want = [];
    for (const g of view.groups) {
      let node = groups.get(g.id);
      if (!node) { node = el('div', 'fx-toolbar__group', { role: 'group', 'data-axf-group': g.id }); groups.set(g.id, node); watch?.observe(node); }
      if (node.getAttribute('aria-label') !== g.label) node.setAttribute('aria-label', g.label);
      const kids = g.tools.filter((t) => !folded.has(t.id)).map((t) => pieces.get(t.id).node);
      if (kids.length !== node.children.length || kids.some((k, i) => node.children[i] !== k)) {
        for (const k of [...node.children]) if (!kids.includes(k)) k.remove();
        kids.forEach((k, i) => { if (node.children[i] !== k) node.insertBefore(k, node.children[i] ?? null); });
      }
      node.hidden = kids.length === 0;
      want.push(node);
    }
    for (const [id, node] of groups) if (!want.includes(node)) { watch?.unobserve(node); node.remove(); groups.delete(id); }
    want.push(moreBox);
    if (want.length !== bar.children.length || want.some((k, i) => bar.children[i] !== k)) want.forEach((k, i) => { if (bar.children[i] !== k) bar.insertBefore(k, bar.children[i] ?? null); });
  }

  /** What does not fit goes into More, in the view's order, by the room the bar has now; with room it comes back. */
  function fit() {
    if (!view) return;
    // a bar down a side runs out of room downwards, one on top or under sideways
    const fits = () => (deskBarSide(bar.getAttribute('data-place')) ? bar.scrollHeight <= bar.clientHeight : bar.scrollWidth <= bar.clientWidth);
    const tools = byId();
    const before = [...folded].join();
    folded.clear();
    for (const t of tools.values()) if (t.overflow === 'always') folded.add(t.id);
    moreBox.hidden = folded.size === 0;
    arrange();
    if (bar.isConnected) {
      for (const id of view.fold) {
        if (fits()) break;
        if (folded.has(id) || !tools.has(id)) continue;
        folded.add(id);
        moreBox.hidden = false;
        arrange();
      }
    } else if (before) {
      // not on the page yet (a draw is putting it there): what was in More stays there until it can be measured
      for (const id of before.split(',')) if (tools.has(id)) folded.add(id);
      moreBox.hidden = folded.size === 0;
      arrange();
    }
    moreNow = view.groups.flatMap((g) => g.tools).filter((t) => folded.has(t.id)).flatMap((t) => t.more);
    const count = [...folded].reduce((n, id) => n + (tools.get(id)?.badge ?? 0), 0);
    more.update({ options: rowsFor(moreNow), value: '', placeholder: view.more.label, label: `${view.more.label}${count ? `, ${count}` : ''}`, title: view.more.title, address: view.more.address, disabled: !moreNow.length, minWidth: listWidth() });
    more.el.removeAttribute('data-axf-waiting');
    setBadge(moreBadge, count, String(count));
    bar.toggleAttribute('data-more', folded.size > 0);
  }
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (bar.isConnected) fit(); }) : null;
  watch?.observe(bar);

  // Left and Right walk the tools (Up and Down on a bar down a side; Tab does too); inside the search box and an open
  // list they are the box's own
  bar.addEventListener('keydown', (e) => {
    const side = deskBarSide(bar.getAttribute('data-place'));
    const back = side ? 'ArrowUp' : 'ArrowLeft';
    const ahead = side ? 'ArrowDown' : 'ArrowRight';
    if ((e.key !== ahead && e.key !== back) || e.altKey || e.ctrlKey || e.metaKey) return;
    const at = e.target;
    if (!at || at.tagName === 'INPUT' || at.classList?.contains('is-open')) return;
    const stops = [...bar.querySelectorAll('button, input')].filter((n) => !n.disabled && !n.closest('[hidden]'));
    const i = stops.indexOf(at);
    const next = i < 0 ? null : stops[i + (e.key === ahead ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    placeFocus(next);
  });

  return {
    el: bar,
    fit,
    isFolded: (id) => folded.has(id),
    update(next, cmds) {
      view = next;
      commands = cmds ?? commands;
      // the search box keeps the keyboard and its caret through the draw that moves the bar into the new page (a draw
      // may ask for the bar twice before it is over: the box is still the person's the second time)
      const field = document.activeElement && bar.contains(document.activeElement) ? document.activeElement : null;
      if (field) {
        const first = !holding;
        holding = { field, caret: typeof field.selectionStart === 'number' ? [field.selectionStart, field.selectionEnd] : null };
        if (first) queueMicrotask(() => {
          const { field: had, caret } = holding;
          holding = null;
          if (!had.isConnected || document.activeElement === had || (document.activeElement && document.activeElement !== document.body)) return;
          placeFocus(had);
          if (caret && typeof had.setSelectionRange === 'function') had.setSelectionRange(Math.min(caret[0], had.value.length), Math.min(caret[1], had.value.length));
        });
      }
      for (const [k, v] of [['aria-label', view.label], ['data-axf-toolbar', view.id], ['data-axf-target', view.address], ['data-place', view.place], ['aria-orientation', deskBarSide(view.place) ? 'vertical' : 'horizontal']]) if (bar.getAttribute(k) !== v) bar.setAttribute(k, v);
      const tools = byId();
      for (const [id, p] of pieces) if (!tools.has(id) || deskToolShape(tools.get(id)) !== p.shape) { p.destroy(); p.node.remove(); pieces.delete(id); folded.delete(id); }
      for (const t of tools.values()) {
        if (!pieces.has(t.id)) pieces.set(t.id, { ...makePiece(t), shape: deskToolShape(t) });
        pieces.get(t.id).sync(t);
      }
      fit();
    },
    destroy() { watch?.disconnect(); more.destroy(); for (const p of pieces.values()) p.destroy(); pieces.clear(); },
  };
}
