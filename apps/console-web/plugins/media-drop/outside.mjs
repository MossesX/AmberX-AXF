/**
 * Everything Media Drop puts outside its own folder, in one list. install.mjs adds each entry in order and
 * uninstall.mjs removes each one in reverse, so the two are exact opposites by construction: there is no other
 * place where this plugin writes outside its folder, and nothing outside it is edited by hand.
 *
 * An entry is { id, what, add(ctx), remove(ctx), present(ctx) }:
 *   add      puts it there; running it twice changes nothing more
 *   remove   takes away exactly what add put there; running it when nothing is there changes nothing
 *   present  true while it is there (the lifecycle checks and the test read it)
 * ctx is the lifecycle context: { root, folder, dir, dataDir, manifest, log }.
 *
 * Two things: the page toolbar's buttons in the voice inventory (one phrase per button, checked in CI against what the
 * toolbar assets ship), and the axHub service file, which is how axHub is told about the media-drop service (the tools
 * any Claude session calls to list, read and fetch the files and run Voice Cut; server/hub.py answers them). A later
 * part that must be known outside adds its entry here and nowhere else.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const TOOLBAR = 'media-drop';
const VOICE = 'framework/spec/fixtures/page-toolbar-voice.json';

/** The phrases of this plugin's page toolbar, built from its asset the way the inventory's generator builds them. */
function toolbarPhrases(ctx) {
  const asset = JSON.parse(readFileSync(join(ctx.dir, 'assets', 'toolbar', `${TOOLBAR}.json`), 'utf8'));
  return asset.data.groups.flatMap((g) => g.items).map((i) => ({
    phrase: `press ${i.label.toLowerCase()} on the ${asset.name.toLowerCase()} toolbar`,
    toolbar: TOOLBAR, button: i.id, address: `toolbar:${TOOLBAR}/button:${i.id}`, asset: asset.id,
  }));
}

/** Toolbar asset ids of the plugins beside this one, split into those the inventory lists before and after it (by folder). */
function neighbours(ctx) {
  const before = new Set();
  const after = new Set();
  const base = dirname(ctx.dir);
  for (const name of readdirSync(base).sort()) {
    const d = join(base, name, 'assets', 'toolbar');
    if (name === basename(ctx.dir) || !existsSync(d)) continue;
    for (const f of readdirSync(d).filter((x) => x.endsWith('.json'))) {
      try { (name < basename(ctx.dir) ? before : after).add(JSON.parse(readFileSync(join(d, f), 'utf8')).id); } catch { /* not an asset */ }
    }
  }
  return { before, after };
}

/**
 * The inventory with this toolbar's phrases taken out, then `phrases` put in where its generator puts them: plugins in
 * folder order, so after the last phrase of a plugin before this one (else before the first of one after it).
 */
function withPhrases(ctx, doc, phrases) {
  const rest = doc.phrases.filter((p) => p.toolbar !== TOOLBAR);
  const { before, after } = neighbours(ctx);
  let at = rest.findLastIndex((p) => before.has(p.asset)) + 1;
  if (!at) { at = rest.findIndex((p) => after.has(p.asset)); if (at < 0) at = rest.length; }
  const list = [...rest.slice(0, at), ...phrases, ...rest.slice(at)];
  return { ...doc, count: list.length, phrases: list };
}

function voiceInventory(ctx, phrases) {
  const file = join(ctx.root, VOICE);
  if (!existsSync(file)) return; // a console without the framework's fixtures has no inventory to keep
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, `${JSON.stringify(withPhrases(ctx, doc, phrases), null, 2)}\n`); // axf-data: not data (a generated spec fixture, not run-time state)
}

/** The service as this folder describes it (hub-service.json); registeredAt is where its registration goes. */
export function hubService(ctx) {
  return JSON.parse(readFileSync(join(ctx.dir, 'hub-service.json'), 'utf8'));
}

/**
 * The registration file's text: the service without registeredAt. The one line that names this plugin's address (the
 * url) also carries the plugin's marker, so the lifecycle check knows whose line it is (lifecycle.mentions lists the file).
 */
export function hubServiceText(ctx) {
  const { registeredAt, ...doc } = hubService(ctx);
  const lines = JSON.stringify(doc, null, 2).split('\n');
  const at = lines.findIndex((l) => l.startsWith('  "url": '));
  lines[at] = `${lines[at]} "plugin": ${JSON.stringify(`axf-plugin:${basename(ctx.dir)}`)},`;
  return `${lines.join('\n')}\n`;
}

export const OUTSIDE = [
  {
    id: 'toolbar-voice',
    what: `the page toolbar's buttons in the voice inventory (${VOICE})`,
    add: (ctx) => voiceInventory(ctx, toolbarPhrases(ctx)),
    remove: (ctx) => voiceInventory(ctx, []),
    present: (ctx) => {
      const file = join(ctx.root, VOICE);
      return existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).phrases.some((p) => p.toolbar === TOOLBAR);
    },
  },
  {
    id: 'hub-service',
    what: 'the media-drop service for axHub (its registration file among the axHub downstream services)',
    file: (ctx) => hubService(ctx).registeredAt,
    add: (ctx) => {
      const file = join(ctx.root, hubService(ctx).registeredAt);
      const text = hubServiceText(ctx);
      if (existsSync(file) && readFileSync(file, 'utf8') === text) return;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text); // axf-data: not data (a service description generated from hub-service.json, not run-time state)
    },
    remove: (ctx) => rmSync(join(ctx.root, hubService(ctx).registeredAt), { force: true }),
    present: (ctx) => existsSync(join(ctx.root, hubService(ctx).registeredAt)),
  },
];

/** Add every entry, first to last. */
export async function addAll(ctx, entries = OUTSIDE) {
  for (const e of entries) { await e.add(ctx); ctx.log(`added: ${e.what}`); }
}

/** Remove every entry, last to first. */
export async function removeAll(ctx, entries = OUTSIDE) {
  for (const e of [...entries].reverse()) { await e.remove(ctx); ctx.log(`removed: ${e.what}`); }
}

/** One row per entry: is it there now. */
export async function report(ctx, entries = OUTSIDE) {
  const rows = [];
  for (const e of entries) rows.push({ id: e.id, what: e.what, present: !!(await e.present(ctx)) });
  return rows;
}
