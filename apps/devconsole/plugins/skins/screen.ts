/**
 * The Skins page (the Skin Manager), as a page@1 document drawn by the port with the framework's controls.
 *
 * Top to bottom:
 *
 *   head      the skin in use (and its side), Back to the default, the gear and Help
 *   note      while a skin is tried on: what is on screen, with Keep and Put it back
 *   toolbar   search; the side the pictures are shown in (Light, Dark, Follow the device); Show hidden skins
 *   skins     every skin as a card with a live picture of a desktop drawn from its own tokens, in groups
 *             (Professional, Fun, Shared with everybody, Your copies), the one in use marked, favorites first. Each
 *             card: Use, Try on, Favorite; its menu holds the rest (look closer, copy, hide, change, delete, and for
 *             the owner offer to everybody and start new accounts on it)
 *   section   (the owner only) For everybody: the skin a new account starts with, and the copies offered
 *
 * and one dialog at a time: the bigger look of a card (windows, a table with its rows, a menu, a dialog, fields and
 * icons, light and dark), the editor of a copy (name, main color, corners, spacing, table rows, icon style,
 * wallpaper, with its live picture and a reset per part), or the question before a copy is deleted.
 *
 * Every press runs one of the shell's registered commands (`amberx.skins.*`, amberx-skin-library@1): the skins, the
 * pick and the copies are the framework's, this page only shows them. A narrow window (a phone) gets the same page;
 * the port lays the cards out in one column there.
 *
 * The shared pieces it wears (the polish library through the desktop's page drawing, framework/libs/polish), and no
 * bare part of its own: the page head as its header, also when the skins cannot be read; the skin cards (the skins
 * block, drawn by the desktop) with an empty state of their own; the owner's For everybody as a section card, and in
 * the bigger look both what a skin is made of and what it sets as section cards; the error state with Try again.
 */
import type { PluginContext } from '../../../../framework/core/amberx-plugin-contract';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rec = Record<string, any>;
export const PLUGIN = 'skins';
export const PAGE_ADDRESS = `view:amberx-desktop/panel:${PLUGIN}`;
export const PAGE_ASSET = 'page:skins.screen';
const S = 'amberx.skins';

export const HELP = Object.freeze([
  'Every skin is a card with a small picture of a desktop drawn from the skin itself. The one in use is marked.',
  'Try on puts the whole desktop and every open window in that skin at once. Nothing is saved until you press Keep; Put it back, or closing this window, goes back to the skin in use.',
  'Use picks a skin for good. Light, Dark or Follow the device says which side the pictures, and a skin you use, are shown in.',
  'Make a copy of any skin to change its main color, corners, spacing, table rows, icon style and wallpaper. The skins that ship are never changed.',
  'Hide a skin you do not want in the list; it leaves the Skin list in Appearance too. Favorites are listed first.',
  'Everything here can be said: "try on the coral skin", "keep it", "put it back", "use the harbor skin", "copy the sage skin", "show the skins in dark".',
]);

const cut = (v: unknown, n: number) => { const t = String(v ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const SIDE_WORD: Rec = { light: 'light', dark: 'dark', system: 'following the device' };

export function screenOf(args: Rec, ctx: PluginContext, o: { lib: Rec | null; error: string; settings: Rec }): Rec {
  const engine = ctx.engines.get('page');
  const narrow = engine.pageNarrow(Number(args.width));
  const addr = (kind: 'button' | 'grid' | 'toolbar' | 'setting', id: string) => engine.pageAddress(PAGE_ADDRESS, kind, id);
  const act = (id: string, label: string, command: string, a: Rec = {}, more: Rec = {}) => ({ id, label, command, args: a, address: addr('button', id), ...more });
  const base = { $axf: engine.PAGE_CONTRACT, kind: engine.PAGE_KIND, screen: PLUGIN, title: 'Skins', address: PAGE_ADDRESS, asset: PAGE_ASSET, narrow };
  const gear = act('settings', 'Settings', `${PLUGIN}.settings`, {}, { icon: 'settings', tone: 'quiet', hint: 'What the list shows and how it is ordered' });
  const help = act('help', 'Help', `${PLUGIN}.help`, {}, { say: true, tone: 'quiet', hint: 'What the Skin Manager does' });
  const L = o.lib;
  if (!L) {
    return { ...base, blocks: [
      { kind: 'head', id: 'head', title: 'Skins', text: 'Every skin, to try on and use.', actions: [gear, help] },
      { kind: 'state', id: 'error', state: 'error', title: 'The skins could not be read', text: 'Nothing was changed and the desktop keeps the skin it wears. This is usually the database being away for a moment: try again.', detail: cut(o.error, 400), actions: [act('again', 'Try again', `${PLUGIN}.open`, {}, { tone: 'primary' })] },
    ], dialog: null, said: 'The skins could not be read.' };
  }
  const st = o.settings;
  const showLines = st.showLines !== false;
  const favFirst = st.favoritesFirst !== false;
  const grouped = st.groups !== false;
  const side: string = L.side;

  /* ---------------- one card ---------------- */
  const menuOf = (c: Rec): Rec[] => {
    const look = [
      ...(c.inUse ? [] : [act(`m-use-${c.id}`, 'Use it', `${S}.use`, { skin: c.id, scheme: side })]),
      c.trying ? act(`m-back-${c.id}`, 'Put it back', `${S}.putback`) : act(`m-try-${c.id}`, 'Try it on', `${S}.try`, { skin: c.id, side }),
      act(`m-look-${c.id}`, 'Look closer', `${S}.card`, { skin: c.id }),
    ];
    const mine = [
      act(`m-fav-${c.id}`, c.favorite ? 'Not a favorite' : 'Make it a favorite', `${S}.favorite`, { skin: c.id, on: !c.favorite }),
      act(`m-copy-${c.id}`, 'Make a copy', `${S}.copy`, { skin: c.id }, { hint: 'A copy you can change; this skin stays as it is' }),
      ...(c.inUse ? [] : [act(`m-hide-${c.id}`, 'Hide it', `${S}.hide`, { skin: c.id, on: true }, { hint: 'Leave it out of the list and of Appearance' })]),
    ];
    const copy = c.kind === 'copy' ? [
      act(`m-edit-${c.id}`, 'Change it', `${S}.edit`, { copy: c.id }),
      act(`m-del-${c.id}`, 'Delete…', `${S}.ask`, { copy: c.id }, { tone: 'danger' }),
    ] : [];
    const owner = L.owner ? [
      ...(c.kind === 'copy' ? [act(`m-offer-${c.id}`, c.offered ? 'Stop offering it' : 'Offer it to everybody', `${S}.offer`, { copy: c.id, on: !c.offered })] : []),
      ...(c.kind !== 'copy' || c.offered ? [act(`m-start-${c.id}`, c.starter ? 'New accounts start with the default' : 'New accounts start with it', `${S}.starter`, { skin: c.starter ? '' : c.id })] : []),
    ] : [];
    return [
      ...look, { separator: true }, ...mine,
      ...(copy.length ? [{ separator: true }, ...copy] : []),
      ...(owner.length ? [{ separator: true }, { id: `m-all-${c.id}`, label: 'For everybody', items: owner }] : []),
    ];
  };
  const card = (c: Rec): Rec => ({
    id: c.id, name: cut(c.name, 60), ...(showLines && c.caption ? { line: cut(c.caption, 140) } : {}), side, on: c.inUse,
    chips: [
      ...(c.inUse ? [{ label: 'In use', tone: 'success' }] : []),
      ...(c.trying ? [{ label: 'Trying on', tone: 'accent', anim: 'running' }] : []),
      ...(c.favorite ? [{ label: 'Favorite', tone: 'accent' }] : []),
      ...(c.kind === 'copy' ? [{ label: `Copy of ${cut(c.from?.name ?? '', 30)}` }] : []),
      ...(c.kind === 'shared' ? [{ label: c.by ? `Shared by ${cut(c.by, 30)}` : 'Shared' }] : []),
      ...(c.offered ? [{ label: 'Offered to everybody' }] : []),
      ...(c.starter ? [{ label: 'New accounts start here', tone: 'muted' }] : []),
    ],
    action: act(`look-${c.id}`, `Look closer at ${cut(c.name, 60)}`, `${S}.card`, { skin: c.id }, { hint: 'Windows, a table, a menu, a dialog, fields and icons, light and dark' }),
    actions: [
      ...(c.inUse ? [] : [act(`use-${c.id}`, 'Use', `${S}.use`, { skin: c.id, scheme: side }, { tone: 'primary', hint: `Use ${c.name}${side === 'system' ? '' : `, ${side}`}: saved on axHub` })]),
      c.trying ? act(`back-${c.id}`, 'Put it back', `${S}.putback`, {}, { hint: 'Go back to the skin in use' }) : act(`try-${c.id}`, 'Try on', `${S}.try`, { skin: c.id, side }, { hint: 'The whole desktop wears it until you keep it or put it back' }),
      act(`fav-${c.id}`, 'Favorite', `${S}.favorite`, { skin: c.id, on: !c.favorite }, { on: Boolean(c.favorite), icon: 'star', tone: 'quiet', hint: c.favorite ? 'A favorite: press to take it off' : 'Make it a favorite: listed first' }),
    ],
    menu: menuOf(c),
  });

  /* ---------------- the list ---------------- */
  const shown = (L.cards as Rec[]).filter((c) => !c.hidden);
  const hiddenN = (L.cards as Rec[]).filter((c) => c.hidden).length;
  const sorted = favFirst ? shown : [...shown].sort((a, b) => (L.groups as Rec[]).findIndex((g) => g.id === a.group) - (L.groups as Rec[]).findIndex((g) => g.id === b.group) || a.order - b.order);
  const groups = grouped
    ? (L.groups as Rec[]).map((g) => ({ id: g.id, label: g.label, hint: g.hint, cards: sorted.filter((c) => c.group === g.id).map(card) })).filter((g) => g.cards.length)
    : sorted.length ? [{ id: 'all', label: 'Every skin', cards: (favFirst ? [...sorted].sort((a, b) => Number(b.favorite) - Number(a.favorite)) : sorted).map(card) }] : [];
  const listBlock: Rec = {
    kind: 'skins', id: 'list', label: 'Every skin', sheet: L.sheet, groups,
    ...(groups.length ? {} : { empty: L.search
      ? { kind: 'state', id: 'none', state: 'empty', title: 'No skin matches', text: `Nothing is called "${cut(L.search, 40)}". Clear the search to see every skin.`, actions: [act('clear', 'Clear the search', `${S}.find`, { text: '' }, { tone: 'primary' })] }
      : { kind: 'state', id: 'none', state: 'empty', title: 'Every skin is hidden', text: 'Show the hidden skins to pick from them again.', actions: [act('unhide-all', 'Show hidden skins', `${S}.unhide`, {}, { tone: 'primary' })] } }),
  };

  const force = L.inForce;
  const head = {
    kind: 'head', id: 'head', title: 'Skins',
    text: `In use: ${force.name}, ${SIDE_WORD[force.mode] ?? 'following the device'}.${force.source === 'starter-pick' ? ' New accounts start with it.' : ''}`,
    actions: [...(force.picked ? [act('default', 'Back to the default', `${S}.reset`, {}, { hint: 'The desktop wears the default skin again' })] : []), gear, help],
  };
  const notes: Rec[] = L.trying ? [{
    kind: 'note', id: 'trying', tone: 'accent', title: `Trying on ${L.trying.name}`,
    text: 'The desktop and every open window wear it now. Nothing is saved until you press Keep; Put it back, or closing this window, goes back to the skin in use.',
    actions: [act('keep', 'Keep', `${S}.keep`, {}, { tone: 'primary', hint: `Use ${L.trying.name}: saved on axHub` }), act('putback', 'Put it back', `${S}.putback`, {}, { hint: `Back to ${force.name}` })],
  }] : [];
  const toolbar = {
    kind: 'toolbar', id: 'tools', label: 'Find and show skins', groups: [
      { label: 'Find', items: [{ kind: 'search', id: 'search', label: 'Search the skins', placeholder: 'Search by name or feel…', value: L.search, arg: 'text', action: act('search', 'Search', `${S}.find`) }] },
      { label: 'Side', caption: 'Show', items: (L.sides as Rec[]).map((m) => act(`side-${m.id}`, m.label, `${S}.look`, { side: m.id }, { on: m.on, hint: m.hint })) },
      ...(hiddenN ? [{ label: 'Hidden', items: [act('unhide', `Show hidden (${hiddenN})`, `${S}.unhide`, {}, { hint: 'Put every hidden skin back in the list' })] }] : []),
    ],
  };
  const everybody: Rec[] = L.owner ? [{
    kind: 'section', id: 'everybody', title: 'For everybody',
    text: 'What a new account starts with until it picks a skin of its own. Offer a copy of yours to everybody from its menu (For everybody): it shows in every account\'s list.',
    blocks: [{
      kind: 'form', id: 'starter', label: 'New accounts start with', inline: true,
      fields: [{
        id: 'starter', kind: 'select', label: 'New accounts start with', arg: 'skin', value: L.starter ?? '',
        options: [{ id: '', label: 'The default skin' }, ...(L.cards as Rec[]).filter((c) => c.kind !== 'copy' || c.offered).map((c) => ({ id: c.id, label: c.name }))],
        save: act('starter-save', 'New accounts start with', `${S}.starter`, {}, { hint: 'Saved at once' }),
      }],
    }],
  }] : [];

  /* ---------------- the one dialog ---------------- */
  const big = (c: Rec) => ({ kind: 'skins', id: `look-${c.id}`, label: `${c.name}, light and dark`, sheet: L.sheet, size: 'large', groups: [{ id: 'one', label: c.name, cards: [{ id: c.id, name: c.name, side: 'system', ...(c.caption ? { line: cut(c.caption, 140) } : {}), on: c.inUse }] }] });
  let dialog: Rec | null = null;
  if (L.ask) {
    const a = L.ask;
    dialog = {
      id: 'ask', title: `Delete ${cut(a.name, 60)}?`, size: 'small',
      blocks: [{ kind: 'text', text: `The copy and its changes go for good.${a.inUse ? ` It is in use: the desktop goes back to ${a.from}, the skin it was copied from.` : ` ${a.from} itself stays as it is.`}` }],
      actions: [act('delete', 'Delete', `${S}.delete`, { copy: a.copy, confirm: true }, { tone: 'danger' })],
      close: act('ask-close', 'Keep it', `${S}.ask.close`),
    };
  } else if (L.edit) {
    const e = L.edit;
    const c = (L.cards as Rec[]).find((x) => x.id === e.copy.id) ?? { id: e.copy.id, name: e.copy.name, inUse: e.inUse };
    const part = (id: string) => (e.parts as Rec[]).find((p) => p.id === id)!;
    const select = (id: string): Rec => {
      const p = part(id);
      const options = (p.options as Rec[]).some((x) => x.id === p.value) ? p.options : [{ id: p.value, label: p.value || 'As its skin has it' }, ...p.options];
      return { id: `part-${id}`, kind: 'select', label: p.label, hint: `${p.hint}${p.changed ? ' Changed.' : ''}`, arg: 'value', value: p.value, options, save: act(`set-${id}`, p.label, `${S}.change`, { copy: e.copy.id, part: id }) };
    };
    const accent = part('accent');
    const changed = (e.parts as Rec[]).filter((p) => p.changed);
    dialog = {
      id: 'edit', title: `Change ${cut(e.copy.name, 50)}`, size: 'wide',
      text: `A copy of ${c.from?.name ?? 'a skin'}. Every change is saved at once and shows in the picture${e.inUse ? ' and on the desktop, where it is in use' : ''}.`,
      blocks: [
        big(c),
        { kind: 'form', id: 'parts', label: 'What the copy changes', fields: [
          { id: 'name', kind: 'text', label: 'Name', value: e.copy.name, max: 40, required: true, arg: 'name', save: act('rename', 'Rename', `${S}.rename`, { copy: e.copy.id }) },
          select('accent'),
          { id: 'accent-hex', kind: 'text', label: 'Or type a main color', placeholder: 'A colour code', value: accent.value, max: 7, arg: 'value', hint: 'A # and six letters or digits', save: act('set-accent-hex', 'Main color', `${S}.change`, { copy: e.copy.id, part: 'accent' }) },
          select('corners'), select('spacing'), select('rows'), select('icons'), select('wallpaper'),
        ] },
        ...(changed.length ? [{ kind: 'actions', id: 'resets', items: [
          ...changed.map((p) => act(`reset-${p.id}`, `Reset ${String(p.label).toLowerCase()}`, `${S}.change.reset`, { copy: e.copy.id, part: p.id }, { tone: 'quiet', hint: `${p.label} as ${c.from?.name ?? 'its skin'} has it` })),
          act('reset-all', 'Reset every part', `${S}.change.reset`, { copy: e.copy.id }, { tone: 'quiet' }),
        ] }] : [{ kind: 'text', id: 'same', text: `Nothing is changed yet: it looks like ${c.from?.name ?? 'its skin'}.`, tone: 'muted' }]),
      ],
      actions: [
        ...(e.inUse ? [] : [act('edit-use', 'Use it', `${S}.use`, { skin: e.copy.id, scheme: side }, { tone: 'primary' })]),
        act('edit-try', 'Try it on', `${S}.try`, { skin: e.copy.id, side }),
        act('edit-delete', 'Delete…', `${S}.ask`, { copy: e.copy.id }, { tone: 'danger' }),
      ],
      close: act('edit-close', 'Done', `${S}.edit.close`),
    };
  } else if (L.open) {
    const c = L.open;
    dialog = {
      id: 'look', title: c.name, size: 'wide', text: cut(c.description, 400),
      blocks: [
        big(c),
        // what it is made of sits in a card like what it sets, never bare under the picture
        { kind: 'section', id: 'made-of', title: 'What it is made of', blocks: [
          { kind: 'facts', id: 'made', items: [
            { label: 'Light', value: c.themes.light }, { label: 'Dark', value: c.themes.dark }, { label: 'Style', value: c.styleTheme },
            ...(c.inUse ? [{ label: 'Status', value: 'In use', chip: { label: 'In use', tone: 'success' } }] : []),
          ] },
        ] },
        { kind: 'section', id: 'desk', title: 'What it sets on the desktop', blocks: [
          { kind: 'facts', id: 'parts', items: (c.desk as Rec[]).map((d) => ({ label: d.label, value: cut(d.says, 200) })) },
        ] },
      ],
      actions: [
        ...(c.inUse ? [] : [act('look-use', 'Use', `${S}.use`, { skin: c.id, scheme: side }, { tone: 'primary' })]),
        c.trying ? act('look-back', 'Put it back', `${S}.putback`) : act('look-try', 'Try on', `${S}.try`, { skin: c.id, side }),
        act('look-copy', 'Make a copy', `${S}.copy`, { skin: c.id }),
        ...(c.kind === 'copy' ? [act('look-edit', 'Change it', `${S}.edit`, { copy: c.id })] : []),
      ],
      close: act('look-close', 'Close', `${S}.card.close`),
    };
  }

  const said = L.trying ? `Trying on ${L.trying.name}.` : `${shown.length} skins. In use: ${force.name}.`;
  return { ...base, blocks: [head, ...notes, toolbar, listBlock, ...everybody], dialog, said };
}
