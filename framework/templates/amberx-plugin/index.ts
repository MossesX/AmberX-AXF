/**
 * {{PLUGIN_ID}}: an AmberX plugin (amberx-plugin@1), made by `axf create-plugin`.
 *
 * Everything it adds is in plugin.json: its commands, its settings, its tables, its events, what goes in its title
 * bar, the smallest its window may be and the settings style it starts with. This file only supplies what each
 * command runs.
 *
 * It draws no frame: the window, its title bar and every dialog come from the framework's window and dialog library,
 * from what plugin.json says. It draws no settings screen: the framework makes the page from the settings list.
 * Its page is data (page@1), answered by its `screen` command; every press on it is one of its commands.
 *
 * It imports nothing from outside its folder and stores nothing by itself: what it needs comes from `ctx`.
 * The rules: framework/core/AMBERX-PLUGIN-CONTRACT.md
 */

const PLUGIN = '{{PLUGIN_ID}}';

type Ctx = {
  id: string;
  engines: { get(name: string): any };
  settings: { get(key: string): Promise<unknown> };
};
type Args = Record<string, unknown>;

/** What the page says: the greeting from its settings. */
async function greetingOf(ctx: Ctx): Promise<string> {
  return String((await ctx.settings.get('greeting')) ?? '').trim();
}

export const commands = {
  /** Its page, as data. The shell runs this with the size of the window and draws the answer. */
  screen: async (args: Args, ctx: Ctx) => {
    const page = ctx.engines.get('page');
    const greeting = await greetingOf(ctx);
    return {
      $axf: page.PAGE_CONTRACT, kind: page.PAGE_KIND, screen: PLUGIN, title: greeting || PLUGIN, address: `view:${PLUGIN}`,
      narrow: page.pageNarrow(Number(args.width)),
      blocks: [
        greeting
          ? { kind: 'head', id: 'head', title: greeting, actions: [{ id: 'greet', label: 'Say the greeting', command: `${PLUGIN}.greet`, tone: 'primary', say: true }] }
          : { kind: 'state', id: 'empty', state: 'empty', title: 'No greeting yet', text: 'Type one in its settings: the gear in its title bar opens them.' },
      ],
      said: greeting || 'No greeting yet.',
    };
  },
  open: async (_args: Args, ctx: Ctx) => ({ screen: ctx.id, greeting: await greetingOf(ctx) }),
  greet: async (_args: Args, ctx: Ctx) => {
    const greeting = await greetingOf(ctx);
    return { greeting, said: greeting || 'No greeting yet.' };
  },
};
