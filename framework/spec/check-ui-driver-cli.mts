/* axf-check@1 {"id":"ui-driver-cli","command":"npx -y tsx framework/spec/check-ui-driver-cli.mts","applies":["framework/cli/console-control.mjs","framework/spec/check-ui-driver-cli.mts"],"rules":[{"text":"axf console find / click / type / toggle / pick / menu / elements / scroll map to the REST /driver/{verb} bodies (the names MCP and voice use); --confirm on a destructive press resends the token the first answer asks for.","pattern":"framework/cli/console-control.mjs"}],"generates":[]} */
/**
 * ui-driver@1 from the command line (framework/cli/console-control.mjs): `axf console find|click|type|toggle|pick|menu|
 * elements` and `scroll <dir> "<name>"` map to the REST /driver/{verb} bodies (the names MCP and voice use too), and
 * `--confirm` on a destructive press sends the token the first answer asks for.
 *   npx -y tsx framework/spec/check-ui-driver-cli.mts
 */
import { main, toRequest } from '../cli/console-control.mjs';

let ok = 0, fail = 0;
const check = (cond: unknown, msg: string) => { if (cond) ok++; else { fail++; console.log(`✗ ${msg}`); } };
const req = (a: string[]) => toRequest(a) as { method: string; path: string; body?: Record<string, unknown> };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

let r = req(['find', 'save', '--in', 'dialog']);
check(r.path === '/driver/find' && same(r.body?.query, { name: 'save', in: 'dialog' }), 'find with in');
r = req(['click', 'Save', '--nth', '2']);
check(r.path === '/driver/click' && same(r.body?.query, { name: 'Save', nth: 2 }), 'click with nth');
r = req(['type', 'Build name', 'nightly']);
check(r.path === '/driver/type' && r.body?.value === 'nightly' && same(r.body?.query, { name: 'Build name' }), 'type <field> <text>');
r = req(['type', 'hello', 'into', 'Search builds', '--submit', '--append']);
check(r.body?.value === 'hello' && same(r.body?.query, { name: 'Search builds' }) && same(r.body?.options, { clear: false, submit: true }), 'type <text> into <field>');
r = req(['toggle', 'Dark mode', 'off']);
check(r.path === '/driver/toggle' && r.body?.value === 'off', 'toggle on/off');
r = req(['pick', 'Model', 'Opus']);
check(r.path === '/driver/pick' && r.body?.value === 'Opus', 'pick');
r = req(['menu', 'Builds', '--context']);
check(r.path === '/driver/menu' && r.body?.menu === 'context', 'menu --context');
r = req(['elements', '--in', 'toolbar']);
check(r.method === 'GET' && r.path === '/driver/elements?in=toolbar', 'elements');
r = req(['scroll', 'down', 'Build list']);
check(r.path === '/driver/scroll' && same(r.body?.scroll, { dir: 'down' }), 'scroll a named pane');
r = req(['scroll', 'to', 'view:settings']);
check(r.path === '/scroll', 'scroll to an address stays console-control');
let threw = false;
try { toRequest(['click']); } catch { threw = true; }
check(threw, 'click needs a name');

const bodies: Record<string, unknown>[] = [];
const fetch = async (_url: string, init: { body?: string }) => {
  const b = init.body ? JSON.parse(init.body) : {};
  bodies.push(b);
  const answer = b.confirm ? { $axf: 'ui-driver@1', ok: true, verb: 'click', element: { name: 'Delete build' } } : { $axf: 'ui-driver@1', ok: false, code: 'confirmation_required', message: 'x', confirm: 'ui-driver:button:delete-build' };
  return { status: 200, text: async () => JSON.stringify(answer) };
};
const quiet = { log: () => undefined, error: () => undefined };
const code = await main(['click', 'Delete build', '--confirm'], quiet, { fetch });
check(code === 0 && bodies.length === 2 && bodies[1]!.confirm === 'ui-driver:button:delete-build', '--confirm sends the asked-for token');
bodies.length = 0;
const code2 = await main(['click', 'Delete build'], quiet, { fetch });
check(code2 === 3 && bodies.length === 1, 'without --confirm: exit 3, one call');

console.log(`${fail ? '✗' : '✓'} ui-driver CLI: ${ok} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
