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
 * The skeleton needs nothing outside its folder, so the list is empty. A later part that must be known outside
 * (the axHub service file, for one) adds its entry here and nowhere else.
 */
export const OUTSIDE = [];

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
