/* axf-check@1 {"id":"hub-look","command":"npx -y tsx framework/spec/check-hub-look.mts","applies":["framework/core/engines/appearance*","framework/core/engines/designpackage*","framework/core/runtime.ts","framework/core/types.ts","framework/spec/check-hub-look.mts"],"rules":[{"text":"Apps take their look from axHub only: a design package, slot, spacing, hidden chrome, plugin look setting or design override changed in one app is exact in every other app on the same hub document.","pattern":"framework/core/runtime.ts"},{"text":"The retired app-wide tweaks (Sliders, per-asset tokens, rolls) never travel through the hub.","pattern":"framework/core/engines/appearance*"}],"generates":[]} */
/**
 * One look, from axHub, for every app (Nov 1 2026, Brett: "The apps should only get appearance from axhub period" and
 * "if you select design package in one app it changes it for all! Any theme change applies to all").
 *
 * Two runtimes stand in for two apps on one hub document: whatever one changes (a design package, a slot, spacing,
 * hidden chrome, plugin look settings, the design overrides) the other ends up with, exactly, and nothing is skipped
 * when both ship the same shared assets. The retired app-wide tweaks (Sliders, per-asset tokens, rolls) never travel.
 * Run: npx -y tsx framework/spec/check-hub-look.mts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { mergeAppearance, normalizeAppearance, type AppearanceChange, type AppearanceDocument, type AppearanceSourceState } from '../core/engines/appearance';
import { isAppearanceSetting } from '../core/engines/designpackage';
import { AxfRuntime, type AppearanceSource } from '../core/runtime';
import type { AxfManifest } from '../core/types';

const root = new URL('../', import.meta.url).pathname;
{ const m = new Map<string, string>(); (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }; }
let checks = 0;
const ok = (c: unknown, msg: string) => { assert.ok(c, msg); checks++; };
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); checks++; };

// every framework asset, so both apps ship the same shared set
const assets: unknown[] = [];
for (const t of readdirSync(join(root, 'assets'))) {
  const dir = join(root, 'assets', t);
  if (!statSync(dir).isDirectory()) continue;
  for (const n of readdirSync(dir)) if (n.endsWith('.json')) assets.push(JSON.parse(readFileSync(join(dir, n), 'utf8')));
}
const defaults = JSON.parse(readFileSync(join(root, 'defaults.json'), 'utf8'));
const manifest = (id: string): AxfManifest => ({ $axf: 'manifest@1', app: { id, name: id, version: '0' }, framework: { version: '0.2.0', template: 'react-ts' }, targets: ['web'], defaults });

/** The hub's data server in memory: one document, every save merged into it and pushed to every app. */
class MemoryHub {
  doc: AppearanceDocument | null = null;
  readonly sources = new Set<HubLink>();
  save(change: AppearanceChange, by: string) {
    this.doc = mergeAppearance(this.doc, change, by, new Date().toISOString());
    const sent = normalizeAppearance(JSON.parse(JSON.stringify(this.doc)));
    for (const s of this.sources) s.receive(sent);
  }
}
class HubLink implements AppearanceSource {
  st: AppearanceSourceState = { status: 'ready', version: 'v' };
  listeners = new Set<Parameters<AppearanceSource['subscribe']>[0]>();
  constructor(readonly hub: MemoryHub, readonly appId: string) {}
  state() { return this.st; }
  subscribe(l: Parameters<AppearanceSource['subscribe']>[0]) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  start() { this.hub.sources.add(this); this.receive(this.hub.doc); }
  stop() { this.hub.sources.delete(this); }
  refresh() { this.receive(this.hub.doc); }
  save(c: AppearanceChange) { queueMicrotask(() => this.hub.save(c, this.appId)); }
  receive(doc: AppearanceDocument | null) { for (const l of this.listeners) { l({ state: this.st }); l({ doc, version: 'v' }); } }
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const lookOf = (rt: AxfRuntime) => {
  const saved = rt.settings.savedValues();
  return {
    active: Object.fromEntries(Object.entries(rt.getState().active).filter(([t]) => t !== 'uac-policy')),
    spacing: rt.spacing(),
    hidden: rt.hiddenSlots(),
    settings: Object.fromEntries(Object.entries(saved).filter(([k]) => isAppearanceSetting(k)).sort(([a], [b]) => a.localeCompare(b))),
  };
};

const hub = new MemoryHub();
const a = new AxfRuntime({ manifest: manifest('app-a'), assets, storageKey: 'hub-look-a' });
const b = new AxfRuntime({ manifest: manifest('app-b'), assets, storageKey: 'hub-look-b' });
a.setRole('admin'); b.setRole('admin');
a.attachAppearanceSource(new HubLink(hub, 'app-a'));
b.attachAppearanceSource(new HubLink(hub, 'app-b'));
await settle();

/* ---- a design package picked in one app is the look in every app ---- */
{
  const packages = a.registry.list('design-package');
  ok(packages.length >= 2, 'the framework ships design packages');
  for (const p of packages.slice(0, 4)) {
    ok(a.applyDesignPackage(p.id), `app A applies ${p.id}`);
    await settle(); await settle();
    eq(lookOf(b), lookOf(a), `app B has exactly app A's look after ${p.id} (slots, spacing, hidden chrome, package settings)`);
    eq(b.appearanceSkipped(), [], `nothing skipped in app B for ${p.id}: both ship the same shared assets`);
  }
}

/* ---- a single swap, spacing, hidden chrome ---- */
{
  const themes = b.registry.list('color-theme').map((t) => t.id);
  const next = themes.find((id) => id !== b.getState().active['color-theme'])!;
  b.swap('color-theme', next);
  b.setSpacing('regular');
  b.setSlotHidden('toolbar', true);
  await settle(); await settle();
  ok(a.getState().active['color-theme'] === next, 'a colour theme picked in app B shows in app A');
  ok(a.spacing() === 'regular', 'spacing follows');
  ok(a.slotHidden('toolbar'), 'hidden chrome follows');
}

/* ---- plugin look settings are shared; the retired app-wide tweaks are not (Nov 1 2026) ---- */
{
  a.settings.set('axf.banners.prefs', { activity: { launch: 'expanded' } } as never);
  await settle(); await settle();
  eq(b.settings.get('axf.banners.prefs'), { activity: { launch: 'expanded' } }, 'a banner setting made in app A applies in app B');
  ok(hub.doc?.settings && 'axf.banners.prefs' in hub.doc.settings, 'the hub document carries it');
  b.settings.clear('axf.banners.prefs');
  await settle(); await settle();
  ok(a.settings.savedValues()['axf.banners.prefs'] === undefined, 'clearing a look setting in one app clears it in every app');
  ok(!('axf.banners.prefs' in (hub.doc?.settings ?? {})), 'and on the hub');
  a.settings.set('axf.look', { lineHeight: 130 } as never);
  a.settings.set('axf.custom.button', { all: true, shared: { fontSize: 110 }, byId: {} } as never);
  await settle(); await settle();
  ok(!('axf.look' in (hub.doc?.settings ?? {})) && !('axf.custom.button' in (hub.doc?.settings ?? {})), 'the retired Sliders and per-asset tokens never reach the hub');
  ok(b.settings.get('axf.look') === null && b.settings.get('axf.custom.button') === null, 'and never reach another app');
  // a document that still carries them (saved by an older build) is cleaned once, in every app
  hub.save({ settings: { 'axf.look': { lineHeight: 140 }, 'axf.roll.slot.toolbar': true } }, 'old-build');
  await settle(); await settle();
  ok(b.settings.get('axf.look') === null && b.settings.get('axf.roll.slot.toolbar') === null, 'retired settings in an older document are not applied');
  ok(!('axf.look' in (hub.doc?.settings ?? {})) && !('axf.roll.slot.toolbar' in (hub.doc?.settings ?? {})), 'and are removed from the hub document');
  a.settings.clear('axf.look'); a.settings.clear('axf.custom.button');
}

/* ---- precedence: a loaded design package wins; a later pick overrides only its part (Nov 1 2026) ---- */
{
  ok(a.applyDesignPackage('hub-default'), 'app A loads Hub Default');
  await settle(); await settle();
  const st = (rt: AxfRuntime, t: string) => rt.getState().active[t as never];
  eq([st(b, 'design-package'), st(b, 'style-theme'), st(b, 'color-theme')], ['hub-default', 'hub', 'hub-night'], 'app B shows the package\'s style and colour');
  // a stale style / colour slot in the document is ignored while the package is loaded
  hub.save({ slots: { 'style-theme': 'glass-orbit', 'color-theme': 'arctic-daylight' } }, 'old-build');
  await settle(); await settle();
  eq([st(a, 'style-theme'), st(a, 'color-theme')], ['hub', 'hub-night'], 'individual picks without an override are not applied (app A)');
  eq([st(b, 'style-theme'), st(b, 'color-theme')], ['hub', 'hub-night'], 'individual picks without an override are not applied (app B)');
  // picking a style in app B overrides only the style, in every app
  ok(b.swap('style-theme', 'fresh'), 'app B picks the Fresh style');
  await settle(); await settle();
  eq([st(a, 'style-theme'), st(a, 'color-theme')], ['fresh', 'hub-night'], 'app A: style overridden, colour still the package\'s');
  eq(a.designOverrides(), { 'style-theme': 'fresh' }, 'app A sees the override');
  // picking the package's own style again drops the override
  ok(a.swap('style-theme', 'hub'), 'app A picks the package\'s style again');
  await settle(); await settle();
  eq(b.designOverrides(), {}, 'override dropped everywhere');
  // colour override, then reloading the package clears it
  ok(a.swap('color-theme', 'fresh-light'), 'app A picks a colour');
  await settle(); await settle();
  eq([st(b, 'style-theme'), st(b, 'color-theme')], ['hub', 'fresh-light'], 'app B: colour overridden, style the package\'s');
  ok(b.applyDesignPackage('hub-default'), 'app B loads the package again');
  await settle(); await settle();
  eq([st(a, 'style-theme'), st(a, 'color-theme'), a.designOverrides()], ['hub', 'hub-night', {}], 'reloading the package clears the overrides in every app');
}

/* ---- Restore default appearance in one app restores every app ---- */
{
  b.restoreDefaultAppearance();
  await settle(); await settle();
  eq(lookOf(a), lookOf(b), 'Restore default appearance reaches every app');
}

/* ---- an older document without look settings: this app's become the shared ones ---- */
{
  const hub2 = new MemoryHub();
  hub2.doc = normalizeAppearance({ $axf: 'appearance@1', slots: {} });
  const c = new AxfRuntime({ manifest: manifest('app-c'), assets, storageKey: 'hub-look-c' });
  c.setRole('admin');
  c.settings.set('axf.toolbar.collapsed', true as never);
  c.attachAppearanceSource(new HubLink(hub2, 'app-c'));
  await settle(); await settle();
  eq(hub2.doc?.settings, { 'axf.toolbar.collapsed': true }, 'local look settings are sent up once when the hub has none');
  ok(c.settings.get('axf.toolbar.collapsed') !== null, 'and kept here');
}

/* ---- non-look settings never ride the look ---- */
{
  a.settings.set('axf.lock.appearance', true as never);
  await settle(); await settle();
  ok(!('axf.lock.appearance' in (hub.doc?.settings ?? {})), 'the lock stays on its device');
  a.settings.clear('axf.lock.appearance');
}

ok(!existsSync(join(root, '..', 'apps', 'console-web', 'src', 'interfaceTabs.tsx')), 'the console has no interface look tabs');

/* ---- a design package is never just a slot: moving it loads the package, so every app agrees (Nov 3 2026) ---- */
{
  ok(a.applyDesignPackage('hub-default'), 'app A on Hub Default');
  await settle(); await settle();
  ok(a.swap('style-theme', 'fresh'), 'app A overrides the style');
  await settle(); await settle();
  ok(b.swap('design-package', 'fresh-night'), 'app B moves the design-package slot through swap');
  await settle(); await settle();
  const st = (rt: AxfRuntime, t: string) => rt.getState().active[t as never];
  const fresh = b.registry.get('design-package', 'fresh-night')!.data as { 'style-theme': string; 'color-theme': string };
  eq([st(b, 'design-package'), st(b, 'style-theme'), st(b, 'color-theme'), b.designOverrides()], ['fresh-night', fresh['style-theme'], fresh['color-theme'], {}], 'swap loaded the package in app B: its themes, no override left');
  eq([st(a, 'design-package'), st(a, 'style-theme'), st(a, 'color-theme'), a.designOverrides()], ['fresh-night', fresh['style-theme'], fresh['color-theme'], {}], 'and app A shows exactly the same');
  ok(b.swap('design-package', 'fresh-night'), 'swapping to the package already loaded');
  await settle(); await settle();
  eq(a.designOverrides(), {}, 'is a reload: overrides stay cleared');
}

/* ---- Restore default = the app's default design theme loaded in full, overrides cleared (Nov 3 2026) ---- */
{
  const def = defaults['design-package'] as string;
  ok(a.registry.has('design-package', def), `the default look is a design package (${def})`);
  const pkg = a.registry.get('design-package', def)!.data as { 'style-theme': string; 'color-theme': string; extras?: { spacing?: string; hidden?: Record<string, boolean> } };
  ok(pkg.extras?.spacing && pkg.extras.hidden && Object.keys(pkg.extras.hidden).length, 'the default package carries spacing and chrome');
  ok(a.swap('color-theme', 'fresh-light'), 'app A overrides the colour');
  b.setSpacing('regular');
  await settle(); await settle();
  b.restoreDefaultAppearance();
  await settle(); await settle();
  for (const [name, rt] of [['A', a], ['B', b]] as const) {
    const st = (t: string) => rt.getState().active[t as never];
    eq([st('design-package'), st('style-theme'), st('color-theme'), rt.designOverrides()], [def, pkg['style-theme'], pkg['color-theme'], {}], `app ${name}: back on ${def}, its themes, no override`);
    eq(rt.spacing(), pkg.extras!.spacing, `app ${name}: the package's spacing`);
    for (const [t, hidden] of Object.entries(pkg.extras!.hidden!)) eq(rt.slotHidden(t as never), hidden, `app ${name}: the package's chrome (${t})`);
    eq(rt.appliedDesignPackage(), def, `app ${name}: the default package counts as applied`);
  }
  eq(lookOf(a), lookOf(b), 'both apps have the same look after Restore');
}

/* ---- the retired appearance-package slot an older build wrote: dropped on read, gone after the next write ---- */
{
  // the hub stores raw JSON: a document an older build PUT still carries the slot
  hub.doc = { ...hub.doc!, slots: { ...(hub.doc?.slots ?? {}), 'appearance-package': 'fresh' } };
  for (const s of hub.sources) s.receive(normalizeAppearance(JSON.parse(JSON.stringify(hub.doc)))); // a source parses the text it reads
  await settle(); await settle();
  ok(hub.doc?.slots?.['appearance-package'] === 'fresh', 'the stored document carries the retired slot');
  ok(!a.appearanceSkipped().some((s) => s.startsWith('appearance-package')), 'no app sees it (dropped on read, not even "skipped")');
  a.setSpacing('compact');
  await settle(); await settle();
  ok(hub.doc?.slots && !('appearance-package' in hub.doc.slots), 'the next write by any app drops it from the hub');
}

/* ---- the real apps (GizmoX AI Studio, axHub web) on one hub: one default look, every change reaches all ---- */
{
  const APPS = ['console-web', 'axhub-web'];
  const appsRoot = join(root, '..', 'apps');
  const loadDir = (dir: string): unknown[] => {
    if (!existsSync(dir)) return [];
    return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? loadDir(p) : n.endsWith('.json') ? [JSON.parse(readFileSync(p, 'utf8'))] : []; });
  };
  const hub3 = new MemoryHub();
  const apps = APPS.map((app) => {
    const base = join(appsRoot, app);
    // the order main.tsx registers them: every shared asset, then the app's own, then the shared ids it tunes (overrides)
    const assets = [...loadDir(join(base, 'src', 'axf', 'assets')), ...loadDir(join(base, 'src', 'assets')), ...loadDir(join(base, 'src', 'assets-overrides'))];
    const m = JSON.parse(readFileSync(join(base, 'axf.manifest.json'), 'utf8')) as AxfManifest;
    const rt = new AxfRuntime({ manifest: m, assets, storageKey: `hub-look-${app}` });
    rt.setRole('admin');
    return { app, rt, m };
  });
  const st = (rt: AxfRuntime, t: string) => rt.getState().active[t as never] as string;
  const sharedLook = (rt: AxfRuntime) => ({
    design: st(rt, 'design-package'), style: st(rt, 'style-theme'), colour: st(rt, 'color-theme'),
    spacing: rt.spacing(), overrides: rt.designOverrides(),
    // what the hub carries: hidden-chrome overrides (an app's own default chrome stays its own) and the look settings
    hidden: Object.fromEntries(Object.entries(rt.settings.savedValues()).filter(([k]) => k.startsWith('axf.hide.')).sort(([x], [y]) => x.localeCompare(y))),
    settings: Object.fromEntries(Object.entries(rt.settings.savedValues()).filter(([k]) => isAppearanceSetting(k)).sort(([x], [y]) => x.localeCompare(y))),
  });
  const frameworkThin = JSON.parse(readFileSync(join(root, 'assets', 'banner', 'amberx-thin.json'), 'utf8'));
  for (const { app, rt, m } of apps) {
    eq([m.defaults['design-package' as never], m.defaults['style-theme'], m.defaults['color-theme']], ['hub-default', 'hub', 'hub-night'], `${app}: the manifest's default look is Hub Default (hub + hub-night)`);
    eq([st(rt, 'design-package'), st(rt, 'style-theme'), st(rt, 'color-theme')], ['hub-default', 'hub', 'hub-night'], `${app}: starts on Hub Default`);
    eq(rt.registry.get('banner', 'amberx-thin')!.data, frameworkThin.data, `${app}: the thin banner is the framework's (no per-app copy)`);
    ok((rt.registry.get('banner', 'amberx-thin')!.data as { attach: { type: string }[] }).attach.some((x) => x.type === 'theme-switch'), `${app}: the thin banner carries the day/night switch`);
    ok(!existsSync(join(appsRoot, app, 'src', 'assets-overrides', 'banner')), `${app}: no banner override folder`);
    rt.attachAppearanceSource(new HubLink(hub3, app));
  }
  await settle(); await settle();
  const [console_, axhub] = apps.map((x) => x.rt);
  // the console loads a package: axHub web shows exactly that look
  ok(console_.applyDesignPackage('fresh-night'), 'the console loads Fresh Night');
  await settle(); await settle();
  for (const { app, rt } of apps.slice(1)) { eq(sharedLook(rt), sharedLook(console_), `${app} has the console's look`); eq(rt.appearanceSkipped(), [], `${app} skipped nothing (ships every shared asset)`); }
  // axHub web picks a colour: only the colour changes, in both
  ok(axhub.swap('color-theme', 'hub-night'), 'axHub web picks Hub Night');
  await settle(); await settle();
  for (const { app, rt } of apps) eq([st(rt, 'design-package'), st(rt, 'style-theme'), st(rt, 'color-theme'), rt.designOverrides()], ['fresh-night', 'fresh', 'hub-night', { 'color-theme': 'hub-night' }], `${app}: colour overridden, style still the package's`);
  // axHub web picks a style: both overrides, everywhere
  ok(axhub.swap('style-theme', 'hub'), 'axHub web picks the Hub style');
  await settle(); await settle();
  for (const { app, rt } of apps) eq(rt.designOverrides(), { 'style-theme': 'hub', 'color-theme': 'hub-night' }, `${app}: both parts overridden`);
  // the banner's day / night switch is a colour pick too
  ok(console_.swap('color-theme', 'fresh-light'), 'the console flips to a day colour (the banner switch does this)');
  await settle(); await settle();
  for (const { app, rt } of apps) eq(st(rt, 'color-theme'), 'fresh-light', `${app}: day colour`);
  // axHub web loads Hub Default again: every override gone, every app on the default look
  ok(axhub.applyDesignPackage('hub-default'), 'axHub web loads Hub Default');
  await settle(); await settle();
  for (const { app, rt } of apps) eq([st(rt, 'design-package'), st(rt, 'style-theme'), st(rt, 'color-theme'), rt.designOverrides(), rt.spacing(), rt.slotHidden('toolbar')], ['hub-default', 'hub', 'hub-night', {}, 'tight', true], `${app}: Hub Default in full, no override`);
  for (const { app, rt } of apps) eq(st(rt, 'banner'), 'amberx-thin', `${app}: Hub Default's banner (the compact thin bar) in every app`);
  for (const { app, rt } of apps.slice(1)) eq(sharedLook(rt), sharedLook(console_), `${app}: the same look as the console`);
  // Restore in axHub web = Hub Default again, everywhere
  ok(console_.swap('style-theme', 'glass-orbit'), 'the console overrides the style');
  await settle(); await settle();
  axhub.restoreDefaultAppearance();
  await settle(); await settle();
  for (const { app, rt } of apps) eq([st(rt, 'design-package'), st(rt, 'style-theme'), st(rt, 'color-theme'), rt.designOverrides()], ['hub-default', 'hub', 'hub-night', {}], `${app}: Restore from axHub web puts every app back on Hub Default`);
  ok(!(hub3.doc?.settings && 'axf.appearance.overrides' in hub3.doc.settings), 'no override left on the hub');
}

console.log(`check-hub-look: ${checks} checks passed`);
