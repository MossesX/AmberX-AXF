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
 * So far one thing: the page toolbar's buttons in the voice inventory (one phrase per button, checked in CI against
 * what the toolbar assets ship). A later part that must be known outside (the axHub service file, for one) adds its
 * entry here and nowhere else.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
