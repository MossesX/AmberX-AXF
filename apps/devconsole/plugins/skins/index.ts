/**
 * The Skin Manager (amberx-plugin@1): a desktop plugin of its own, with its own icon and window, for everybody.
 *
 * It keeps nothing of its own. The skins, a person's pick, favorites, hidden skins and copies, a skin tried on, and
 * what its window shows (the search, the side, the card opened, the copy being changed) are the framework's
 * (amberx-skin-library@1, the shell's `amberx.skins.*` commands), held for each person in their own shell and saved
 * on axHub under their own id. This plugin draws them as a page and says them back, through `ctx.run` only.
 *
 * Removed, nothing of the look goes with it: the skin in use stays, and the Skin list in Appearance still offers
 * every skin, copies included. Put back, it shows the same list again.
 */
import type { PluginContext, PluginModule, PluginRun } from '../../../../framework/core/amberx-plugin-contract';
import { HELP, PLUGIN, screenOf, type Rec } from './screen';

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

/** The person's skins as the framework holds them. */
async function library(ctx: PluginContext): Promise<Rec> {
  const r = await ctx.run('amberx.skins.library') as Rec;
  if (!r || r.ok === false || !r.library) throw fail(String(r?.code ?? 'not_available'), String(r?.message ?? 'The skins are not here on this desktop.'));
  return r.library as Rec;
}
const settingsOf = async (ctx: PluginContext): Promise<Rec> => { try { return await ctx.settings.all(); } catch { return {}; } };

const screen: PluginRun = async (args, ctx) => {
  let lib: Rec | null = null;
  let error = '';
  try { lib = await library(ctx); } catch (e) { error = (e as Error).message || 'The skins could not be read.'; }
  return screenOf(args, ctx, { lib, error, settings: await settingsOf(ctx) });
};

function summary(l: Rec): string {
  const shown = (l.cards as Rec[]).filter((c) => !c.hidden);
  const mine = shown.filter((c) => c.kind === 'copy').length;
  const fav = shown.filter((c) => c.favorite).map((c) => c.name);
  return `${shown.length} skins${mine ? `, ${mine} of them your own copies` : ''}. In use: ${l.inForce.name}.${fav.length ? ` Favorites: ${fav.join(', ')}.` : ''}${l.trying ? ` Trying on ${l.trying.name}: say "keep it" or "put it back".` : ''}`;
}

const open: PluginRun = async (_a, ctx) => {
  const l = await library(ctx);
  const r = await ctx.run('amberx.open', { app: PLUGIN }) as Rec;
  if (r && r.ok === false) throw fail(String(r.code ?? 'failed'), String(r.message ?? 'The Skin Manager could not be opened.'));
  return { screen: PLUGIN, said: summary(l) };
};
const list: PluginRun = async (_a, ctx) => {
  const l = await library(ctx);
  return { skins: (l.cards as Rec[]).filter((c) => !c.hidden).map((c) => ({ id: c.id, name: c.name, group: c.group, inUse: c.inUse, favorite: c.favorite })), inUse: l.inForce, said: summary(l) };
};
const help: PluginRun = async () => ({ help: HELP, said: HELP.join(' ') });

export const commands: PluginModule['commands'] = { screen, open, list, help };
