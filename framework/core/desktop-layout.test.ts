/**
 * desktop-layout@1: the one layout engine of the new desktop; a skin picks no layout.
 *
 *   npx -y tsx framework/core/desktop-layout.test.ts
 *
 * The toolbar in three places on the same app; switching skins moves nothing (the decisions and every layout size of
 * the look are the same under every skin that ships); his own edit wins; an app's keep with its reason holds, and one
 * with no reason does not; a rule that can be done, one that cannot (a kept piece) and two that go against each
 * other; the decisions change by the width of the window, not of the screen; the desktop is laid out the same as
 * before with the default setting; the setting's key, default and list of layouts match the layout assets there are.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_LAYOUT, emptyEdits } from './amberx-edit';
import { LOOK_ASSET_TYPES, STARTER_SKIN, lookCss, previewLook, shellLook, skinShips, type LookAsset, type LookAssets } from './amberx-look';
import {
  DESKTOP_LAYOUT_ASSETS, DESKTOP_LAYOUT_BASE, DESKTOP_LAYOUT_DEFAULT, DESKTOP_LAYOUT_DEFAULT_NAME, DESKTOP_LAYOUT_MODULE, DESKTOP_LAYOUT_SETTING, LAYOUT_ORDER, LAYOUT_PIECES, PIECE_FIELDS,
  decideLayout, desktopLayout, desktopLayoutId, layoutChoice, layoutKeeps, layoutOptions, type LayoutRule,
} from './desktop-layout';
import { layoutVars, normalizeLayout } from './engines/layout';

const here = path.dirname(fileURLToPath(import.meta.url));
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ the assets (read only) */

const byRef = new Map<string, LookAsset>();
for (const type of LOOK_ASSET_TYPES) {
  const dir = path.join(here, '../assets', type);
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.endsWith('.json')) continue;
    const a = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as LookAsset;
    byRef.set(`${type}/${a.id}`, a);
  }
}
const assets: LookAssets = (type, id) => byRef.get(`${type}/${id}`) ?? null;
const skins = [...byRef.values()].filter((a) => a.type === 'skin' && skinShips(assets, a.id)).map((a) => a.id);
const layouts = [...byRef.values()].filter((a) => a.type === 'layout').map((a) => a.id).sort();
/** only what the engine places, without who decided it */
const placed = (d: ReturnType<typeof decideLayout>) => ({ toolbar: d.toolbar, nav: d.nav, inspector: d.inspector, status: d.status, menubar: d.menubar, content: d.content });

/* ------------------------------------------------------------------ the setting: its key, default and list */

check('the engine names itself', decideLayout().$axf === DESKTOP_LAYOUT_MODULE && DESKTOP_LAYOUT_MODULE === 'desktop-layout@1');
check('the setting has a key and a default that ships', DESKTOP_LAYOUT_SETTING === 'desktop.layout' && layouts.includes(DESKTOP_LAYOUT_DEFAULT));
check('the list is every layout asset there is, no more and no fewer', same([...DESKTOP_LAYOUT_ASSETS], layouts), { listed: DESKTOP_LAYOUT_ASSETS, shipped: layouts });
check('the default layout\'s own values here are the asset\'s', same(DESKTOP_LAYOUT_BASE, assets('layout', DESKTOP_LAYOUT_DEFAULT)!.data) && DESKTOP_LAYOUT_DEFAULT_NAME === assets('layout', DESKTOP_LAYOUT_DEFAULT)!.name);
check('anything that is not a shipped layout counts as the default', [undefined, null, '', 'nope', 7, {}].every((v) => desktopLayoutId(v) === DESKTOP_LAYOUT_DEFAULT) && desktopLayoutId('kiosk') === 'kiosk');
const options = layoutOptions(assets);
check('Settings gets every layout by name, the default marked', options.length === layouts.length && options.every((o) => o.label && o.hint) && same(options.filter((o) => o.isDefault).map((o) => o.id), [DESKTOP_LAYOUT_DEFAULT]));
check('a host that ships no layout still has the default to offer and to draw with', same(layoutOptions(null).map((o) => o.id), [DESKTOP_LAYOUT_DEFAULT]) && same(desktopLayout(null, 'kiosk'), { id: DESKTOP_LAYOUT_DEFAULT, data: { ...DESKTOP_LAYOUT_BASE } }) && same(placed(decideLayout({ setting: 'kiosk' })), placed(decideLayout({ assets }))));
check('the order of who wins: his edit, an app\'s keep, the rules, the setting', same([...LAYOUT_ORDER], ['edit', 'keep', 'rule', 'setting']));
check('every piece has its fields and every field one piece', LAYOUT_PIECES.every((p) => PIECE_FIELDS[p].length > 0) && new Set(LAYOUT_PIECES.flatMap((p) => PIECE_FIELDS[p])).size === LAYOUT_PIECES.flatMap((p) => PIECE_FIELDS[p]).length);
check('a choice keeps only what says something valid', same(layoutChoice({ nav: 'up', toolbarPosition: 'left', showToolbar: 'yes', contentMaxWidth: -4, inspector: 'right', navWidth: 300 }), { toolbarPosition: 'left', inspector: 'right' }) && same(layoutChoice(null), {}));

/* ------------------------------------------------------------------ the same as before, with the default setting */

// before this engine an app's window was laid out by APP_LAYOUT (amberx-edit@1) and the edits of edit mode: the nav
// on the left (on top on a narrow screen), the menu bar showing, no inspector, no status bar, content 920 wide; an
// app that has a toolbar drew it at the top of its screen
const d0 = decideLayout({ assets, width: 1280 });
check('default setting: the nav on the left, the menu bar showing', d0.layout === DESKTOP_LAYOUT_DEFAULT && d0.nav.side === APP_LAYOUT.nav && d0.menubar.shown === APP_LAYOUT.showMenubar);
check('default setting: no inspector, no status bar, content as wide as before', d0.inspector.side === APP_LAYOUT.inspector && d0.status.shown === APP_LAYOUT.showStatusbar && d0.content.maxWidth === APP_LAYOUT.contentMaxWidth);
check('default setting: a toolbar is at the top', d0.toolbar.shown && d0.toolbar.place === APP_LAYOUT.toolbarPosition);
check('default setting: everything is the setting\'s, nothing was passed over', Object.values(d0.why).every((w) => w.from === 'setting' && !w.fitted) && !d0.passed.length && !d0.errors.length);
check('no setting stored, a stored default and no width known are the same layout', same(placed(decideLayout({ assets })), placed(d0)) && same(placed(decideLayout({ assets, setting: DESKTOP_LAYOUT_DEFAULT, width: 1280 })), placed(d0)));
check('a narrow window has its nav as a strip on top, as a narrow screen had before', decideLayout({ assets, width: 390 }).nav.side === 'top' && decideLayout({ assets, width: 390 }).why.nav.fitted === true);
const starterBefore = layoutVars(assets('layout', String(assets('skin', STARTER_SKIN)!.data.layoutTheme))!.data as never, ['app-menu', 'nav-menu', 'toolbar']);
const starterNow = shellLook(assets, null);
check('the starter skin\'s layout before is the default now: every layout size of the look is the same', assets('skin', STARTER_SKIN)!.data.layoutTheme === DESKTOP_LAYOUT_DEFAULT && Object.entries(starterBefore).every(([k, v]) => starterNow.vars.base[k] === v) && starterNow.layout === DESKTOP_LAYOUT_DEFAULT);
const cutoffs = normalizeLayout(assets('layout', DESKTOP_LAYOUT_DEFAULT)!.data as never) as unknown as Record<string, number>;
check('the viewport cut-offs are the default layout\'s', starterNow.viewports.find((v) => v.attr === 'data-fx-narrow')!.maxWidth === cutoffs.phoneMaxWidth);

/* ------------------------------------------------------------------ the toolbar in three places on the same app */

const app = { id: 'notes' };
const top = decideLayout({ assets, app, width: 1280 });
const bottom = decideLayout({ assets, app, width: 1280, setting: 'signature-dock' });
const sideRule: LayoutRule = { id: 'r-side', text: 'Put the toolbar down the left side', set: { toolbarPosition: 'left' } };
const left = decideLayout({ assets, app, width: 1280, rules: [sideRule] });
check('the toolbar at the top (the default layout)', top.toolbar.shown && top.toolbar.place === 'top' && top.why.toolbarPosition.from === 'setting');
check('the same app, the toolbar at the bottom (another layout picked in Settings)', bottom.toolbar.shown && bottom.toolbar.place === 'bottom' && bottom.layout === 'signature-dock' && bottom.why.toolbarPosition.from === 'setting');
check('the same app, the toolbar down the side (a rule)', left.toolbar.shown && left.toolbar.place === 'left' && left.why.toolbarPosition.from === 'rule' && left.why.toolbarPosition.rule === 'r-side');
check('three places, one app', new Set([top, bottom, left].map((d) => d.toolbar.place)).size === 3);
check('a layout that shows no toolbar hides it', decideLayout({ assets, app, setting: 'kiosk' }).toolbar.shown === Boolean((assets('layout', 'kiosk')!.data as { showToolbar: boolean }).showToolbar));
check('the layout picked says where the rest goes too', same(placed(bottom), { toolbar: { shown: true, place: 'bottom' }, nav: { side: 'left' }, inspector: { side: 'right' }, status: { shown: true }, menubar: { shown: true }, content: { maxWidth: 0 } }));
check('every layout there is can be decided, at every width', layouts.every((id) => [320, 800, 1100, 2400].every((w) => { const d = decideLayout({ assets, setting: id, width: w }); return d.layout === id && ['top', 'bottom', 'left', 'right'].includes(d.toolbar.place) && ['left', 'right', 'top'].includes(d.nav.side); })));

/* ------------------------------------------------------------------ switching skins moves nothing */

check('there are skins to switch between', skins.length > 5 && new Set(skins.map((id) => assets('skin', id)!.data.layoutTheme)).size > 5);
const LAYOUT_VAR = /^--fx-(layout-|grid-(areas|cols|rows)|content-max)/;
const layoutOf = (vars: Record<string, string>) => Object.fromEntries(Object.entries(vars).filter(([k]) => LAYOUT_VAR.test(k)));
const firstVars = layoutOf(shellLook(assets, null, skins[0]!).vars.base);
check('the look carries the layout\'s sizes', Object.keys(firstVars).length > 10 && '--fx-layout-nav-width' in firstVars);
for (const pick of [undefined, 'signature-dock', 'right-handed']) {
  const looks = skins.map((id) => shellLook(assets, null, id, { layout: pick }));
  const want = layoutOf(looks[0]!.vars.base);
  check(`every skin has the same layout sizes and cut-offs (${pick ?? 'default'})`, looks.every((l) => same(layoutOf(l.vars.base), want) && same(l.viewports, looks[0]!.viewports) && l.layout === desktopLayoutId(pick)), looks.filter((l) => !same(layoutOf(l.vars.base), want)).map((l) => l.skin.id));
}
check('a skin named by axHub, an app\'s own and one tried on are laid out the same', same(layoutOf(shellLook(assets, { $axf: 'appearance@1', skin: { id: 'terminal' } }).vars.base), firstVars) && same(layoutOf(previewLook(assets, 'windows', 'dark')!.vars.base), firstVars));
check('a skin\'s own layoutTheme is not read: a skin naming another layout changes nothing', (() => {
  const over: LookAssets = (type, id) => (type === 'skin' && id === 'sage' ? { ...assets('skin', 'sage')!, data: { ...assets('skin', 'sage')!.data, layoutTheme: 'right-handed' } } : assets(type, id));
  return same(layoutOf(shellLook(over, null, 'sage').vars.base), layoutOf(shellLook(assets, null, 'sage').vars.base)) && lookCss(shellLook(over, null, 'sage')) === lookCss(shellLook(assets, null, 'sage'));
})());
check('the layout setting does move things: another layout, other sizes', !same(layoutOf(shellLook(assets, null, null, { layout: 'right-handed' }).vars.base), layoutOf(shellLook(assets, null).vars.base)));
check('the engine takes no skin in: its decision has nothing of one', !('skin' in decideLayout({ assets, ...({ skin: 'terminal' } as object) })) && same(decideLayout({ assets, width: 1280, ...({ skin: 'terminal' } as object) }), d0));
check('the look files no longer read the skin\'s layoutTheme', !/data\.layoutTheme/.test(fs.readFileSync(path.join(here, 'amberx-look.ts'), 'utf8')) && !/layoutTheme|skin/i.test(fs.readFileSync(path.join(here, 'desktop-layout.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));

/* ------------------------------------------------------------------ his own edit wins */

const edits = emptyEdits();
edits.layout.nav = 'right';
edits.layout.showMenubar = false;
const rules: LayoutRule[] = [{ id: 'r-nav-top', set: { nav: 'top', showStatusbar: true } }, sideRule];
const keepNav = [{ piece: 'nav', reason: 'The map needs the whole width under the list.' }];
const edited = decideLayout({ assets, app, width: 1280, edit: edits.layout });
check('edit mode\'s own edits are taken as they are stored', edited.nav.side === 'right' && edited.menubar.shown === false && edited.why.nav.from === 'edit' && edited.why.showMenubar.from === 'edit');
check('what he did not edit is still the setting\'s', edited.toolbar.place === 'top' && edited.why.toolbarPosition.from === 'setting');
const overAll = decideLayout({ assets, app: { ...app, keep: keepNav }, width: 1280, setting: 'right-handed', rules, edit: { nav: 'left', toolbarPosition: 'bottom' } });
check('his edit wins over an app\'s keep, the rules and the setting', overAll.nav.side === 'left' && overAll.why.nav.from === 'edit' && overAll.toolbar.place === 'bottom' && overAll.why.toolbarPosition.from === 'edit');
check('and it says what it took the place of', overAll.passed.some((p) => p.from === 'rule' && p.rule === 'r-side' && p.lostTo === 'edit' && p.asked === 'left'));
check('the rules still decide what he left alone', overAll.status.shown === true && overAll.why.showStatusbar.rule === 'r-nav-top');
check('an edit that is the same as what was there passes nothing over', !decideLayout({ assets, app, edit: { nav: 'left' } }).passed.length);

/* ------------------------------------------------------------------ an app's keep with its reason holds */

const kept = decideLayout({ assets, app: { ...app, keep: keepNav }, width: 1280, setting: 'right-handed', rules });
check('a kept piece stays where it is under another layout and against a rule', kept.nav.side === 'left' && kept.why.nav.from === 'keep' && kept.why.nav.reason === keepNav[0]!.reason);
check('the rule that wanted it moved is told why it was not', kept.passed.some((p) => p.rule === 'r-nav-top' && p.piece === 'nav' && p.lostTo === 'keep' && p.reason === keepNav[0]!.reason));
check('the pieces the app does not keep follow the rules and the setting', kept.toolbar.place === 'left' && kept.status.shown === true && kept.menubar.shown === false && kept.why.showMenubar.from === 'setting');
const shippedBottom = decideLayout({ assets, app: { ...app, keep: [{ piece: 'toolbar', reason: 'The send box sits right above it.' }], shipped: { toolbarPosition: 'bottom', showToolbar: true } }, setting: 'kiosk', rules: [sideRule] });
check('a kept piece the app ships somewhere stays there', shippedBottom.toolbar.place === 'bottom' && shippedBottom.toolbar.shown && shippedBottom.why.toolbarPosition.from === 'keep' && shippedBottom.why.showToolbar.from === 'keep');
check('the manifest\'s layout field is read as written', same(layoutKeeps({ id: 'notes', layout: { keep: keepNav } }).keeps, keepNav) && same(layoutKeeps({ keep: keepNav }).keeps, keepNav) && same(layoutKeeps(keepNav).keeps, keepNav) && same(layoutKeeps({ id: 'notes' }), { keeps: [], errors: [] }));
const noReason = decideLayout({ assets, app: { ...app, keep: [{ piece: 'nav', reason: '  ' }, { piece: 'sidebar', reason: 'x' }, { piece: 'status', reason: 'Shows the sync state.' }, { piece: 'status', reason: 'again' }] }, setting: 'right-handed' });
check('a keep with no reason does not hold, and says so', noReason.nav.side === 'right' && noReason.errors.length === 3 && /needs a reason/.test(noReason.errors[0]!) && /not a piece/.test(noReason.errors[1]!) && /twice/.test(noReason.errors[2]!));
check('the keep beside it with a reason holds', noReason.status.shown === false && noReason.why.showStatusbar.from === 'keep');
check('a keep list that is not a list is refused', layoutKeeps({ layout: { keep: 'nav' } }).errors.length === 1 && !layoutKeeps({ layout: { keep: 'nav' } }).keeps.length);

/* ------------------------------------------------------------------ rules: done, cannot be done, against each other */

const done = decideLayout({ assets, app, width: 1280, rules: [{ id: 'r-status', text: 'Always show the status bar', set: { showStatusbar: true } }] });
check('a rule that can be done is done', done.status.shown === true && done.why.showStatusbar.from === 'rule' && !done.passed.length);
check('a rule that cannot be done (the app keeps the piece) is not, with the reason', kept.passed.filter((p) => p.lostTo === 'keep').length === 1);
const against = decideLayout({ assets, app, width: 1280, rules: [{ id: 'r-a', set: { nav: 'right' } }, { id: 'r-b', set: { nav: 'top' } }] });
check('two rules against each other: the later one wins and the earlier is named', against.nav.side === 'top' && against.why.nav.rule === 'r-b' && same(against.passed, [{ from: 'rule', rule: 'r-a', piece: 'nav', field: 'nav', asked: 'right', lostTo: 'rule', by: 'r-b' }]));
check('two rules that ask for the same thing do not go against each other', !decideLayout({ assets, rules: [{ id: 'r-a', set: { nav: 'right' } }, { id: 'r-b', set: { nav: 'right' } }] }).passed.length);
const forApp: LayoutRule = { id: 'r-mail', when: { apps: ['mail'] }, set: { inspector: 'right' } };
check('a rule for one app leaves the others alone', decideLayout({ assets, app: { id: 'mail' }, rules: [forApp] }).inspector.side === 'right' && decideLayout({ assets, app, rules: [forApp] }).inspector.side === 'none' && decideLayout({ assets, rules: [forApp] }).inspector.side === 'none');
check('a rule that says nothing valid changes nothing', same(placed(decideLayout({ assets, width: 1280, rules: [{ id: 'r-x', set: { nav: 'middle' } as never }, null as never] })), placed(d0)));

/* ------------------------------------------------------------------ by the width of the window, not of the screen */

const withInspector = { assets, app, setting: 'signature-dock', rules: [{ id: 'r-side', set: { toolbarPosition: 'right' } }] as LayoutRule[] };
const wide = decideLayout({ ...withInspector, width: 1400 });
const small = decideLayout({ ...withInspector, width: 420 });
check('a wide window: nav on its side, inspector showing, toolbar down the side', wide.size === 'wide' && wide.nav.side === 'left' && wide.inspector.side === 'right' && wide.toolbar.place === 'right');
check('a small window of the same app: nav and toolbar as strips on top, no inspector', small.size === 'narrow' && small.nav.side === 'top' && small.inspector.side === 'none' && small.toolbar.place === 'top' && small.why.nav.fitted && small.why.inspector.fitted && small.why.toolbarPosition.fitted);
check('a toolbar at the bottom stays at the bottom in a small window', decideLayout({ assets, setting: 'signature-dock', width: 420 }).toolbar.place === 'bottom');
check('the engine is asked about a window: it has no screen to go by', !/screen(Width)?\b|viewport|innerWidth|matchMedia/.test(decideLayout.toString()));
check('two windows on one screen are each laid out by their own width', decideLayout({ ...withInspector, width: 1400 }).nav.side !== decideLayout({ ...withInspector, width: 420 }).nav.side);
check('the cut-off is the layout\'s own phone width, on the window', decideLayout({ assets, width: cutoffs.phoneMaxWidth }).size === 'narrow' && decideLayout({ assets, width: cutoffs.phoneMaxWidth! + 1 }).size === 'medium' && decideLayout({ assets, width: cutoffs.mediumMaxWidth! + 1 }).size === 'wide');
check('his edit holds in a wide window and is fitted in a small one, still his', decideLayout({ assets, edit: { nav: 'right' }, width: 1400 }).nav.side === 'right' && decideLayout({ assets, edit: { nav: 'right' }, width: 420 }).nav.side === 'top' && decideLayout({ assets, edit: { nav: 'right' }, width: 420 }).why.nav.from === 'edit');
check('the content is held to its width only in a window wider than that', decideLayout({ assets, width: 1400 }).content.maxWidth === 920 && decideLayout({ assets, width: 800 }).content.maxWidth === 0 && decideLayout({ assets, width: 800 }).why.contentMaxWidth.fitted === true);
const byWidth: LayoutRule = { id: 'r-wide', text: 'In a wide window put the navigation on the right', when: { minWidth: 1200 }, set: { nav: 'right' } };
check('a rule about a width goes by the window', decideLayout({ assets, width: 1400, rules: [byWidth] }).nav.side === 'right' && decideLayout({ assets, width: 1000, rules: [byWidth] }).nav.side === 'left' && decideLayout({ assets, rules: [byWidth] }).nav.side === 'left');
check('a width that is no width counts as wide', [0, -5, NaN, null, undefined].every((w) => decideLayout({ assets, width: w as never }).size === 'wide'));

console.log(`desktop-layout: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
