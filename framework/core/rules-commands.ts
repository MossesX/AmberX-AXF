/**
 * rules-commands@1: the rules store and its book as commands of the shell (`amberx.rules.*`).
 *
 * A plugin reaches nothing but registered commands (amberx-plugin@1). These are the ones that open the framework's
 * rules store (rules-store@1) and what is kept about the rules (rules-book@1) to every plugin, and through the shell
 * to a tap, voice, REST and MCP. The Rules screen is a plugin on top of them; an owner's own screen (the splitter's,
 * say) reads and changes the same rows through the same commands, so a change made in one shows in the other.
 *
 * The host makes the store and the book around its database and adds these with `shell.extend(rulesCommands(...))`.
 * A host that does not has no `amberx.rules.*`: a plugin asking gets `not_available` and breaks nothing.
 *
 * Who asks is the host's to say (`by`): `{ name, person: true }` only for Brett's own signed-in session. The store
 * refuses every change that is not his (or an owner's, where he allowed it), so no command here can be used to change
 * a rule for him. `RULES_PERSON_ONLY` lists the commands that change or decide something: whatever runs commands on
 * a session's or an agent's behalf never runs these. A build has two commands of its own, and neither changes a rule:
 * `rules.propose` (waits for his yes) and `rules.report` (how it did against a rule).
 *
 * Pure: no DOM, no React, no Node.
 */
import { ShellError, type ShellCommandSpec } from './amberx-shell';
import { RulesError, type RuleField, type RuleRow, type RulesBy } from './rules-store';
import { STATE_WORDS, countRules, findRules, ruleProtects, summarize, type RulesBook, type RulesFilter } from './rules-book';

export const RULES_COMMANDS_FRAME = 'rules-commands@1';
/** The shell's command ids are `amberx.<id>`. */
export const RULES_COMMAND_PREFIX = 'amberx.rules';
/** Commands that change a rule or decide something: Brett's own session only, never run for him. */
export const RULES_PERSON_ONLY = Object.freeze(['add', 'change', 'copy', 'move', 'remove', 'reset', 'undo', 'revert', 'accept', 'decline', 'import'].map((c) => `${RULES_COMMAND_PREFIX}.${c}`));

type Args = Record<string, unknown>;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const pick = (a: Args, keys: readonly string[]): Args => Object.fromEntries(keys.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
const FILTER_KEYS = Object.freeze(['search', 'state', 'appliesTo', 'owner', 'kind', 'checked', 'result', 'by'] as const);
const RULE_KEYS = Object.freeze(['id', 'owner', 'kind', 'title', 'text', 'why', 'appliesTo', 'state', 'checks', 'value', 'good', 'bad', 'fix', 'order'] as const);
const PATCH_KEYS: readonly RuleField[] = Object.freeze(['kind', 'title', 'text', 'why', 'appliesTo', 'state', 'checks', 'value', 'good', 'bad', 'fix']);

export function rulesCommands(o: { book: RulesBook; by: () => RulesBy }): ShellCommandSpec[] {
  const { book } = o;
  /** the store's own codes as the shell's: what is not there or cannot be reached is `not_available`, the rest `invalid` */
  const guard = (fn: (a: Args) => unknown | Promise<unknown>) => async (a: Args) => {
    try { return await fn(a ?? {}); } catch (e) {
      if (e instanceof RulesError) throw new ShellError(e.code === 'not_found' || e.code === 'not_available' ? 'not_available' : 'invalid', e.message);
      throw e;
    }
  };
  const cmd = (id: string, label: string, fn: (a: Args) => unknown | Promise<unknown>): ShellCommandSpec => ({ id: `rules.${id}`, label: `Rules store: ${label}`, group: 'Rules store', run: guard(fn) });
  const idOf = (a: Args): string => str(a.id) || (() => { throw new RulesError('invalid', 'name the rule: { "id": "…" }'); })();
  const withWords = (r: RuleRow) => ({ ...r, stateLabel: STATE_WORDS[r.state].label, checked: r.checks.length > 0, protects: ruleProtects(r) });

  return [
    cmd('list', 'list the rules', async (a) => {
      const all = await book.all();
      const filter = pick(a, FILTER_KEYS) as RulesFilter;
      const rules = findRules(all.rules, filter, all.tallies);
      const counts = countRules(all.rules, all.tallies);
      // what a press on each value of each filter would leave: counted with the search and every other filter in use
      // still on, and that filter itself off (so the count beside a value is the list the press gives)
      const leaves = Object.fromEntries(Object.keys(counts).map((k) => {
        const rest = Object.fromEntries(Object.entries(filter).filter(([key]) => key !== k)) as RulesFilter;
        return [k, (countRules(findRules(all.rules, rest, all.tallies), all.tallies) as Record<string, Record<string, number>>)[k]!];
      }));
      // `also`: other filters (saved views) whose count is wanted with the same read
      const also = (Array.isArray(a.also) ? a.also : []).slice(0, 100).map((f) => (f && typeof f === 'object' ? findRules(all.rules, pick(f as Args, FILTER_KEYS) as RulesFilter, all.tallies).length : 0));
      return {
        source: all.source, version: all.version, ...(all.reason ? { reason: all.reason } : {}), total: all.rules.length,
        rules: rules.map((r) => ({ ...withWords(r), tally: all.tallies.get(r.id) ?? null })),
        // how many rules have each value, counted over every rule, and how things stand over every rule
        counts, leaves, also, summary: summarize(all.rules, all.tallies, all.results),
        states: STATE_WORDS,
      };
    }),
    cmd('get', 'one rule', async (a) => {
      const id = idOf(a);
      const all = await book.all();
      const rule = all.rules.find((r) => r.id === id);
      if (!rule) throw new RulesError('not_found', `there is no rule "${id}"`);
      const list = all.rules.filter((r) => r.owner === rule.owner);
      const at = list.findIndex((r) => r.id === id);
      let versions: unknown[] = []; let results: unknown[] = []; let warnings: unknown[] = [];
      // what is kept about a rule is extra: the rule still shows when it cannot be read
      try { [versions, results, warnings] = [await book.versions(id), await book.results(id, 50), await book.warnings({ id })]; } catch { /* the store answered its defaults */ }
      return { source: all.source, rule: { ...withWords(rule), tally: all.tallies.get(id) ?? null }, versions, results, warnings, previous: list[at - 1]?.id ?? null, next: list[at + 1]?.id ?? null };
    }),
    cmd('add', 'add a rule', async (a) => ({ rule: withWords(await book.add(o.by(), pick(isObj(a.rule) ? a.rule : a, RULE_KEYS) as never)) })),
    cmd('change', 'change a rule', async (a) => ({ rule: withWords(await book.change(o.by(), idOf(a), pick(isObj(a.patch) ? a.patch : a, PATCH_KEYS))) })),
    cmd('copy', 'copy a rule', async (a) => ({ rule: withWords(await book.copy(o.by(), idOf(a))) })),
    cmd('move', 'move a rule', async (a) => ({ rule: withWords(await book.move(o.by(), idOf(a), Number(a.to))) })),
    cmd('remove', 'remove a rule', async (a) => ({ removed: await book.remove(o.by(), idOf(a)) })),
    cmd('reset', 'put a rule back on its default', async (a) => ({ rule: withWords(await book.reset(o.by(), idOf(a), Array.isArray(a.fields) ? (a.fields as string[]) : undefined)) })),
    cmd('undo', 'take the last change back', async () => { const u = await book.undo(o.by()); return u ? { undone: u.entry, rule: u.rule } : { undone: null }; }),
    cmd('undoable', 'what undo would take back', async () => ({ entry: await book.undoable() })),
    cmd('history', 'who changed what and when', async (a) => ({ history: await book.history(str(a.id) || undefined, Number(a.limit) || undefined) })),
    cmd('versions', 'the versions of a rule', async (a) => ({ versions: await book.versions(idOf(a)) })),
    cmd('compare', 'two versions side by side', async (a) => book.compare(idOf(a), Number(a.a), Number(a.b))),
    cmd('revert', 'go back to an older version', async (a) => ({ rule: withWords(await book.revert(o.by(), idOf(a), Number(a.v ?? a.version))) })),
    cmd('report', 'how a build did against a rule', async (a) => ({ results: await book.report(str(a.from), (Array.isArray(a.results) ? a.results : [pick(a, ['rule', 'result', 'build', 'check', 'note', 'url', 'sha', 'at'])]) as never) })),
    cmd('results', 'which builds passed or broke a rule', async (a) => ({ results: await book.results(str(a.id) || undefined, Number(a.limit) || undefined) })),
    cmd('propose', 'propose a rule or a change', async (a) => ({ proposal: await book.propose(str(a.from), a as never) })),
    cmd('proposals', 'what was proposed', async (a) => ({ proposals: await book.proposals(str(a.state) || undefined) })),
    cmd('accept', 'say yes to a proposal', async (a) => book.accept(o.by(), idOf(a))),
    cmd('decline', 'say no to a proposal', async (a) => ({ proposal: await book.decline(o.by(), idOf(a), str(a.note)) })),
    cmd('plans', 'the parked plans as last told', async () => ({ plans: await book.plans() })),
    cmd('plans.tell', 'tell the parked plans', async (a) => ({ plans: await book.tellPlans(str(a.from), (Array.isArray(a.plans) ? a.plans : []) as never) })),
    cmd('warnings', 'rules that disagree, and plans that go against one', async (a) => ({ warnings: await book.warnings({ ...(str(a.id) ? { id: str(a.id) } : {}), ...(isObj(a.draft) ? { draft: { title: str(a.draft.title), text: str(a.draft.text) } } : {}) }) })),
    cmd('export', 'the rules as a file', async () => ({ file: await book.export() })),
    cmd('import', 'bring rules in from a file', async (a) => book.import(o.by(), a.file, a.apply === true)),
  ];
}
