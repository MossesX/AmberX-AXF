/**
 * The sandbox gate drill: approve and deny for real, with one build that changes a screen and one the gate cannot
 * tell about (so it waits for him too), then one that changes only text. Nothing here is played by a flag: the commits, branches and merges are real git (a bare
 * repository stands where GitHub's is, with a live checkout and the sandbox's test copy cloned from it), the answers
 * are given through the real Sandbox plugin on the Dev Console's own host parts (by voice and by tap), the tick is the
 * real `gateTick`, the answers are signed with a real key and recorded by the same code merge-gate.yml runs, and a
 * merge is let through only by main's real ruleset (`deploy/branch-protection.mjs`). It all happens in a temporary
 * folder: nothing on this machine or on GitHub changes.
 *
 *   npx -y tsx deploy/sandbox-gate.drill.test.mts
 *
 * It also fails when a build that changes only text is put in the sandbox or waits for him, merges before CI is
 * green, or is missing from the approval history; or when a build of text and a screen gets through without him.
 *
 * For each of the two builds it fails when:
 *   - a merge without Brett's approval gets through (before it is asked, while it waits, after a denial, with an
 *     answer signed by another key, with an approval given outside the sandbox, or for a commit he did not look at)
 *   - a denial does not reach the pull request with his note, or the different version that comes back is not put in
 *     the sandbox and asked again as a new round that says what he said
 *   - an approval carries over to another commit (the code had to change to merge)
 *   - what merged is not the exact commit he approved (the merge's second parent and its whole tree), or the live
 *     checkout does not run that commit's code afterwards
 *   - anything he did not approve is ever merged
 *   - CI is started on a build before he sends it live, is not started once when he does, or the build merges before
 *     CI is green on the commit he sent
 */
import { GATE_CONTEXT, REVIEW_FRAME, gateTick, newGateKey, recordAnswer, signAnswer } from './sandbox-gate.mjs';
import { REQUIRED_CHECKS, ruleset } from './branch-protection.mjs';
import { createAmberxShell } from '../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../framework/core/amberx-plugin-loader';
import { createAppRegistry } from '../framework/core/amberx-apps';
import { readPluginFolders } from '../apps/devconsole/server/files';
import { hostCommands } from '../apps/devconsole/server/host';
import { pluginSource } from '../apps/devconsole/server/plugins';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

async function main() {
  const fs: any = await import('node:fs');
  const os: any = await import('node:os');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const cp: any = await import('node:child_process');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../framework/core/data-store.${'mjs'}`);

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
  };

  const REPO = 'drill/repo';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-gate-drill-'));
  const dir = (name: string) => path.join(tmp, name);
  const gitEnv = {
    PATH: proc.env.PATH, HOME: tmp, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'drill', GIT_AUTHOR_EMAIL: 'drill@example.invalid', GIT_COMMITTER_NAME: 'drill', GIT_COMMITTER_EMAIL: 'drill@example.invalid',
  };
  const git = (where: string, ...args: string[]): string => cp.execFileSync('git', ['-C', where, '-c', 'advice.detachedHead=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv }).trim();
  const gitOk = (where: string, ...args: string[]): boolean => { try { git(where, ...args); return true; } catch { return false; } };
  const write = (where: string, file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(where, file)), { recursive: true }); fs.writeFileSync(path.join(where, file), text); };

  try {
    /* ============================================================== the repository, the live checkout, the sandbox */
    const ORIGIN = dir('origin.git'); // where GitHub's repository is
    const WORK = dir('work'); // where the builds write their code
    const LIVE = dir('live'); // the live checkout: it follows main, as the live installers do
    const SANDBOX = dir('sandbox'); // the sandbox's test copy
    const MERGER = dir('merger'); // GitHub's own merge
    cp.execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', ORIGIN], { env: gitEnv });
    cp.execFileSync('git', ['clone', '--quiet', ORIGIN, WORK], { env: gitEnv, stdio: 'ignore' });
    const SCREEN_FILE = 'apps/thing/src/History.tsx';
    const TOOL_FILE = 'apps/thing/tool.mjs'; // not a file the gate knows: it cannot tell, so this build waits for him too
    const NOTES_FILE = 'docs/how-it-works.md'; // text: the gate knows it changes no screen
    const screen = (words: string) => `export const History = () => <p>${words}</p>;\n`;
    const tool = (words: string) => `console.log(${JSON.stringify(words)});\n`;
    write(WORK, SCREEN_FILE, screen('history, as it is live'));
    write(WORK, TOOL_FILE, tool('tool, as it is live'));
    git(WORK, 'checkout', '--quiet', '-B', 'main');
    git(WORK, 'add', '-A'); git(WORK, 'commit', '--quiet', '-m', 'main as it is live'); git(WORK, 'push', '--quiet', 'origin', 'main');
    for (const d of [LIVE, SANDBOX, MERGER]) cp.execFileSync('git', ['clone', '--quiet', ORIGIN, d], { env: gitEnv, stdio: 'ignore' });
    const headOf = (branch: string) => git(ORIGIN, 'rev-parse', `refs/heads/${branch}`);
    const treeOf = (rev: string) => git(ORIGIN, 'rev-parse', `${rev}^{tree}`);
    /** A build writes a version of its file on its branch and pushes it. Answers the new commit. */
    const push = (branch: string, file: string, text: string, message: string): string => {
      if (gitOk(WORK, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)) git(WORK, 'checkout', '--quiet', branch); else git(WORK, 'checkout', '--quiet', '-b', branch, 'origin/main');
      write(WORK, file, text);
      git(WORK, 'add', '-A'); git(WORK, 'commit', '--quiet', '-m', message); git(WORK, 'push', '--quiet', 'origin', branch);
      return headOf(branch);
    };
    /** The live checkout takes main, as the live installers do. Answers the commit it runs. */
    const goLive = (): string => { git(LIVE, 'fetch', '--quiet', 'origin'); git(LIVE, 'checkout', '--quiet', 'main'); git(LIVE, 'reset', '--quiet', '--hard', 'origin/main'); return git(LIVE, 'rev-parse', 'HEAD'); };
    const runTool = (where: string): string => cp.execFileSync(proc.execPath, [path.join(where, TOOL_FILE)], { encoding: 'utf8' }).trim();

    /* ============================================================== GitHub: pull requests, statuses, the ruleset */
    const key = newGateKey(); // the gate's key: the private half on the VPS, the public half on GitHub
    const stranger = newGateKey();
    const required: string[] = (ruleset().rules.find((r: any) => r.type === 'required_status_checks') as any).parameters.required_status_checks.map((c: any) => c.context);
    check('main\'s ruleset requires the sandbox approval next to the CI jobs', required.includes(GATE_CONTEXT) && REQUIRED_CHECKS.every((c: string) => required.includes(c)), required.join(', '));
    const gh = {
      prs: new Map<number, any>(), statuses: new Map<string, Map<string, string>>(), merged: [] as Array<{ n: number; sha: string; merge: string }>,
      comments: [] as Array<{ n: number; body: string }>, redRuns: [] as string[],
      updated: [] as Array<{ n: number; from: string; to: string }>, ciStarted: [] as string[],
      open(number: number, branch: string, title: string, body: string) { gh.prs.set(number, { number, branch, title, body, state: 'open', merged: false, mergeSha: '' }); },
      statusOf(sha: string, context: string) { return gh.statuses.get(sha)?.get(context) ?? 'missing'; },
      /** CI ran green on that commit (the build's own proof). */
      ci(sha: string) { const m = gh.statuses.get(sha) ?? new Map(); for (const c of REQUIRED_CHECKS) m.set(c, 'success'); gh.statuses.set(sha, m); },
      api: {
        async pulls() { return [...gh.prs.values()].filter((p) => p.state === 'open').map((p) => ({ number: p.number, title: p.title, body: p.body, branch: p.branch, sha: headOf(p.branch), draft: false, sameRepo: true })); },
        async pull(n: number) { const p = gh.prs.get(n); return p ? { state: p.state, merged: p.merged, mergeSha: p.mergeSha, sha: headOf(p.branch), base: 'main' } : { state: 'closed', merged: false }; },
        async files(n: number) { return git(ORIGIN, 'diff', '--name-only', `main...${gh.prs.get(n).branch}`).split('\n').filter(Boolean); },
        // the files the pull request really changes, read off git itself, with the commit the list is of
        async changes(n: number) { const files = (await gh.api.files(n)).map((path: string) => ({ path })); return { sha: headOf(gh.prs.get(n).branch), total: files.length, files }; },
        async checks(sha: string) { return REQUIRED_CHECKS.filter((c: string) => gh.statusOf(sha, c) === 'success').map((name: string) => ({ name, conclusion: 'success' })); },
        // merge-gate.yml, run from main: the same code, the public key only. A refused answer is a red run and no status
        async dispatch(payload: any) {
          try {
            await recordAnswer(JSON.parse(JSON.stringify(payload)), {
              publicLine: key.publicLine, repo: REPO, now: Date.now(),
              github: { pull: (n: number) => gh.api.pull(n), changes: (n: number) => gh.api.changes(n), async status(sha: string, body: any) { const m = gh.statuses.get(sha) ?? new Map(); m.set(body.context, body.state); gh.statuses.set(sha, m); } },
            });
          } catch (e: any) { gh.redRuns.push(String(e?.message ?? e)); }
        },
        // the merge button, for anyone: GitHub lets it through only when the ruleset is met, then merges for real
        async merge(n: number, sha: string) {
          const p = gh.prs.get(n);
          if (!p || p.state !== 'open') return { merged: false, why: 'Pull request is not open.' };
          if (headOf(p.branch) !== sha) return { merged: false, why: 'Head branch was modified. Review and try the merge again.' };
          for (const c of required) if (gh.statusOf(sha, c) !== 'success') return { merged: false, why: `Required status check "${c}" is ${gh.statusOf(sha, c) === 'missing' ? 'expected' : gh.statusOf(sha, c)}.` };
          if (!gitOk(ORIGIN, 'merge-base', '--is-ancestor', 'main', sha)) return { merged: false, why: 'The head branch is out of date with main.' };
          git(MERGER, 'fetch', '--quiet', 'origin'); git(MERGER, 'checkout', '--quiet', 'main'); git(MERGER, 'reset', '--quiet', '--hard', 'origin/main');
          git(MERGER, 'merge', '--quiet', '--no-ff', '-m', `Merge pull request #${n}`, sha); git(MERGER, 'push', '--quiet', 'origin', 'main');
          const merge = headOf('main');
          Object.assign(p, { state: 'closed', merged: true, mergeSha: merge });
          gh.merged.push({ n, sha, merge });
          return { merged: true, sha: merge };
        },
        async comment(n: number, body: string) { gh.comments.push({ n, body }); },
        // has main moved on past the branch
        async behind(n: number) { return !gitOk(ORIGIN, 'merge-base', '--is-ancestor', 'main', headOf(gh.prs.get(n).branch)); },
        // "Update branch": GitHub merges main into the branch, only if the branch is still at that commit
        async update(n: number, sha: string) {
          const branch = gh.prs.get(n).branch;
          if (headOf(branch) !== sha) return { ok: false, why: 'expected head sha did not match' };
          git(WORK, 'fetch', '--quiet', 'origin'); git(WORK, 'checkout', '--quiet', '-B', branch, `origin/${branch}`);
          if (!gitOk(WORK, 'merge', '--quiet', '--no-ff', '-m', 'Merge main', 'origin/main')) { gitOk(WORK, 'merge', '--abort'); return { ok: false, why: 'merge conflict between base and head' }; }
          git(WORK, 'push', '--quiet', 'origin', branch);
          gh.updated.push({ n, from: sha, to: headOf(branch) });
          return { ok: true };
        },
        // CI is started on the branch and runs green on its head commit
        async startCi(branch: string) { gh.ciStarted.push(branch); gh.ci(headOf(branch)); },
      },
    };

    /* ============================================================== the sandbox: the real plugin on the real host parts */
    const data = createDataStore({ backend: memoryBackend(), by: 'svc:drill' });
    const store = (owner: string): PluginStore => ownerStore(data, owner);
    const sbx = ownerStore(data, 'plugins/sandbox');
    const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../apps/devconsole/app.manifest.json'), 'utf8'));
    const folders = readPluginFolders(path.resolve(here, '../apps/devconsole/plugins'));
    /** A Dev Console over the same rows: the sandbox says the commit its test copy really is at, the live one main's. */
    const consoleAt = async (sandbox: boolean) => {
      const env = (n: string) => ({ AMBERX_SANDBOX: sandbox ? '1' : '', AMBERX_DOMAIN: sandbox ? 'sandbox.amberxai.com' : 'devconsole.amberxai.com', AMBERX_SHA: git(sandbox ? SANDBOX : LIVE, 'rev-parse', 'HEAD') } as Record<string, string>)[n];
      const shell = createAmberxShell({ store });
      shell.extend(hostCommands(env));
      const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
      const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
      const r = await apps.restore();
      check(`the ${sandbox ? 'sandbox' : 'live'} Dev Console loads the Sandbox plugin`, r.ok && shell.commands('sandbox').some((c: any) => c.id === 'sandbox.approve'), JSON.stringify(r));
      return shell;
    };
    const inSandbox = await consoleAt(true);
    const inLive = await consoleAt(false);
    const say = (words: string) => inSandbox.voice(words) as Promise<any>;
    const tap = (command: string, args: Record<string, unknown> = {}) => inSandbox.run(command, args) as Promise<any>;

    /* ============================================================== the VPS: the gate's tick over those */
    const rowPath = (id: string) => `tables/reviews/${id}.json`;
    const logs: string[] = [];
    const io = {
      slug: REPO, db: 'amberx_sandbox', merge: true, now: () => Date.now(), log: (l: string) => logs.push(l), required: REQUIRED_CHECKS,
      // the Pipeline's settings: this drill runs the gate switched on (sandboxGate), the way it behaves when Brett turns it on
      async settings() { return { sandboxGate: true }; },
      sign: (answer: any) => signAnswer(key.privatePem, answer),
      async rows() {
        const out: any[] = [];
        for (const i of (await sbx.list()).items) {
          const m = /^tables\/reviews\/(.+)\.json$/.exec(i.path);
          if (m) out.push({ db: 'amberx_sandbox', id: m[1], data: await sbx.value(i.path, null) });
        }
        return out;
      },
      async put(_db: string, id: string, row: any) { if (!(await sbx.value(rowPath(id), null))) await sbx.set(rowPath(id), row); },
      async mark(_db: string, id: string, patch: any, from: string) { const r = await sbx.value(rowPath(id), null); if (r && r.state === from) await sbx.set(rowPath(id), { ...r, ...patch }); },
      async drop(_db: string, id: string) { await sbx.delete(rowPath(id)); },
      // the test copy is made again from the build's own branch, at that commit
      async sandbox(branch: string, sha: string) {
        git(SANDBOX, 'fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
        if (git(SANDBOX, 'rev-parse', `refs/remotes/origin/${branch}`) !== sha) return { ok: false, moved: true };
        git(SANDBOX, 'checkout', '--quiet', '--detach', sha);
        return git(SANDBOX, 'rev-parse', 'HEAD') === sha ? { ok: true, sha } : { ok: false, why: 'the sandbox is not running that commit' };
      },
      github: gh.api,
    };
    const tick = () => gateTick(io);
    const rowOf = async (pr: number, sha: string) => (await io.rows()).find((r) => r.data.pr === pr && r.data.sha === sha)?.data ?? null;
    const sandboxSha = () => git(SANDBOX, 'rev-parse', 'HEAD');
    const mainBefore = headOf('main');
    const blocked = async (name: string, pr: number, sha: string, why: RegExp) => {
      const r = await gh.api.merge(pr, sha);
      check(`blocked: ${name}`, r.merged === false && why.test(r.why ?? '') && headOf('main') === mainOf.now, JSON.stringify(r));
    };
    const mainOf = { now: mainBefore };

    /* ============================================================== two builds open their pull requests */
    const A = 101; const B = 102; // A changes a screen, B changes nothing on screen
    const a1 = push('claude/screen-build', SCREEN_FILE, screen('history, newest last'), 'History screen, first version');
    const b1 = push('claude/quiet-build', TOOL_FILE, tool('tool, first version'), 'Tool, first version');
    gh.open(A, 'claude/screen-build', 'History screen', 'Adds the history screen.');
    gh.open(B, 'claude/quiet-build', 'Quieter tool', 'Makes the tool say less. Nothing on screen changes.');
    gh.ci(a1); gh.ci(b1);

    await blocked('the screen build, CI green, before anyone asked Brett', A, a1, /Sandbox approval \(Brett\)" is expected/);
    await blocked('the build with nothing on screen, CI green, before anyone asked Brett', B, b1, /Sandbox approval \(Brett\)" is expected/);

    await tick();
    const a1row = await rowOf(A, a1);
    check('the screen build is put in the sandbox at its own commit and says to look at it', a1row?.$axf === REVIEW_FRAME && a1row.state === 'showing' && a1row.screens === true && /look at it here/.test(a1row.look) && sandboxSha() === a1 && a1row.files.names.includes(SCREEN_FILE), JSON.stringify(a1row));
    check('the other build waits its turn', (await rowOf(B, b1))?.state === 'asked');
    check('GitHub shows it waiting, not approved', gh.statusOf(a1, GATE_CONTEXT) === 'pending');
    await blocked('the screen build while it waits on Brett', A, a1, /Sandbox approval \(Brett\)" is pending/);
    for (let i = 0; i < 5; i++) await tick();
    check('the tick never answers for him, however often it runs', (await rowOf(A, a1)).state === 'showing' && gh.merged.length === 0);

    // ways round him
    const forged = { repo: REPO, pr: A, sha: a1, state: 'approved', at: new Date().toISOString(), note: '' };
    await gh.api.dispatch({ ...forged, proof: signAnswer(stranger.privatePem, forged) });
    check('an approval signed by another key is a red run and no status', gh.redRuns.length === 1 && /signature is not the gate's/.test(gh.redRuns[0]) && gh.statusOf(a1, GATE_CONTEXT) === 'pending', gh.redRuns.join('; '));
    await blocked('the screen build after a forged approval', A, a1, /Sandbox approval/);
    const fromLive = await inLive.run('sandbox.approve') as any;
    check('an approval given in the live Dev Console is refused', !fromLive.ok && fromLive.code === 'not_available' && (await rowOf(A, a1)).state === 'showing', JSON.stringify(fromLive));
    const early = await sbx.value(rowPath((await io.rows()).find((r) => r.data.sha === b1).id), null);
    check('the queued build cannot be answered: the answer goes to what is in the sandbox', early.state === 'asked');

    /* ============================================================== deny both; a different version comes back */
    const waitA = await say('what needs my approval');
    check('by voice: "what needs my approval" names the screen build', waitA.ok && waitA.review?.pr === A && waitA.review.sha === a1.slice(0, 12) && waitA.queued === 1, JSON.stringify(waitA));
    const noA = await say('deny it because the list is upside down');
    check('by voice: Brett denies the screen build with a note', noA.ok && noA.command === 'sandbox.deny' && (await rowOf(A, a1)).state === 'denied', JSON.stringify(noA));
    await tick();
    check('the denial is on the commit and on the pull request with his note', gh.statusOf(a1, GATE_CONTEXT) === 'failure' && gh.comments.some((c) => c.n === A && /the list is upside down/.test(c.body)), JSON.stringify(gh.comments));
    await blocked('the screen build after he denied it', A, a1, /Sandbox approval \(Brett\)" is failure/);
    const b1row = await rowOf(B, b1);
    check('the build with nothing on screen goes in next: what changed in words and the proof it works', b1row.state === 'showing' && b1row.judged === 'unknown' && /cannot tell whether it changes a screen/.test(b1row.look) && /Makes the tool say less/.test(b1row.changed) && b1row.proof === `${REQUIRED_CHECKS.length} of ${REQUIRED_CHECKS.length} checks passed.` && sandboxSha() === b1, JSON.stringify(b1row));
    await blocked('the build with nothing on screen while it waits on Brett', B, b1, /Sandbox approval \(Brett\)" is pending/);
    const noB = await tap('sandbox.deny', { note: 'it still says too much' });
    check('by tap: Brett denies the build with nothing on screen', noB.ok && (await rowOf(B, b1)).state === 'denied', JSON.stringify(noB));

    const a2 = push('claude/screen-build', SCREEN_FILE, screen('history, newest first'), 'History screen, newest first');
    gh.ci(a2);
    check('the different version is a different commit', a2 !== a1);
    await blocked('the new version of the screen build before he saw it', A, a2, /Sandbox approval \(Brett\)" is expected/);
    await tick();
    const a2row = await rowOf(A, a2);
    check('the different version of the screen build comes back and asks again: round 2, in the sandbox, with what he said', a2row?.state === 'showing' && a2row.round === 2 && a2row.after === 'the list is upside down' && sandboxSha() === a2, JSON.stringify(a2row));
    check('the denied commit stays denied', (await rowOf(A, a1)).state === 'denied' && gh.statusOf(a1, GATE_CONTEXT) === 'failure');
    check('the denial of the other build reached its pull request too', gh.statusOf(b1, GATE_CONTEXT) === 'failure' && gh.comments.some((c) => c.n === B && /it still says too much/.test(c.body)));
    await blocked('the denied commit of the screen build, tried again', A, a1, /Head branch was modified/);
    const b2 = push('claude/quiet-build', TOOL_FILE, tool('tool, second version'), 'Tool, second version');
    gh.ci(b2);
    await tick();
    check('the different version of the other build is asked again too and waits its turn', (await rowOf(B, b2))?.state === 'asked' && (await rowOf(B, b2)).round === 2 && (await rowOf(B, b2)).after === 'it still says too much');
    const backA = await say('what is waiting');
    check('by voice: it says this is version 2 and what he said', backA.ok && backA.review?.round === 2 && /version 2, after you said: the list is upside down/.test(backA.said), JSON.stringify(backA));

    /* ============================================================== approve the screen build: that exact commit merges and runs live */
    const lookedAtScreen = fs.readFileSync(path.join(SANDBOX, SCREEN_FILE), 'utf8');
    const yesA = await say('approve it');
    check('by voice: Brett approves the screen build', yesA.ok && yesA.command === 'sandbox.approve' && (await rowOf(A, a2)).state === 'approved', JSON.stringify(yesA));
    check('nothing merges on his word alone: GitHub has not heard yet', gh.merged.length === 0 && headOf('main') === mainBefore);
    await tick();
    check('the signed approval is on that commit and no other', gh.statusOf(a2, GATE_CONTEXT) === 'success' && gh.statusOf(a1, GATE_CONTEXT) === 'failure' && gh.statusOf(b2, GATE_CONTEXT) !== 'success');
    await tick();
    const mergedA = gh.merged.find((m) => m.n === A);
    mainOf.now = headOf('main');
    check('the screen build merged', !!mergedA && (await rowOf(A, a2)).state === 'merged' && (await rowOf(A, a2)).mergedSha === mainOf.now, JSON.stringify(gh.merged));
    check('what merged is the exact commit he approved', mergedA?.sha === a2 && git(ORIGIN, 'rev-parse', 'main^2') === a2 && git(ORIGIN, 'rev-parse', 'main^1') === mainBefore && treeOf('main') === treeOf(a2), `main^2 ${git(ORIGIN, 'rev-parse', 'main^2')}, approved ${a2}`);
    check('live runs that commit: the screen he looked at in the sandbox, byte for byte', goLive() === mainOf.now && gitOk(LIVE, 'merge-base', '--is-ancestor', a2, 'HEAD') && fs.readFileSync(path.join(LIVE, SCREEN_FILE), 'utf8') === lookedAtScreen && lookedAtScreen === screen('history, newest first'));
    check('live does not run the other build yet', runTool(LIVE) === 'tool, as it is live');

    /* ============================================================== the other build: main moved on, so main is pulled into it before he is asked */
    const b3 = headOf('claude/quiet-build');
    check('main moved on: the gate pulled main into the build\'s branch instead of asking him about code that cannot merge', gh.updated.length === 1 && gh.updated[0].n === B && gh.updated[0].from === b2 && b3 !== b2 && gitOk(ORIGIN, 'merge-base', '--is-ancestor', 'main', b3) && git(ORIGIN, 'rev-parse', `${b3}^1`) === b2, JSON.stringify(gh.updated));
    check('the commit he would have been asked about was never put in front of him', (await rowOf(B, b2)).state === 'asked' && sandboxSha() === a2 && gh.statusOf(b2, GATE_CONTEXT) === 'missing');
    await blocked('the updated commit before CI ran on it', B, b3, /is expected/);
    await tick();
    const b3row = await rowOf(B, b3);
    check('the updated commit is a new row that keeps its place in the line', (await rowOf(B, b2)).state === 'closed' && b3row?.round === 3 && b3row.since === (await rowOf(B, b1)).askedAt, JSON.stringify(b3row));
    check('no CI is started or waited for: up to date with main, it is in the sandbox and he is asked (round 3)', b3row?.state === 'showing' && sandboxSha() === b3 && gh.ciStarted.length === 0 && /CI has not run on this commit/.test(b3row.proof), JSON.stringify(b3row));
    await blocked('the build with nothing on screen while it waits on Brett again', B, b3, /is expected/);
    for (let i = 0; i < 3; i++) await tick();
    check('and is not merged until he approves it', !gh.merged.some((m) => m.n === B) && headOf('main') === mainOf.now);
    const lookedAtTool = runTool(SANDBOX);
    const yesB3 = await tap('sandbox.approve');
    check('by tap: Brett approves the updated commit', yesB3.ok && (await rowOf(B, b3)).state === 'approved', JSON.stringify(yesB3));
    check('work that stayed in the sandbox ran no CI', gh.ciStarted.length === 0);
    await tick();
    await blocked('the commit he sent live, before CI ran on it', B, b3, /is expected/);
    await tick();
    check('CI is started when he sends it live, once, on that branch', gh.ciStarted.join() === 'claude/quiet-build' && (await rowOf(B, b3)).state === 'merging' && (await rowOf(B, b3)).stage === 'sent', JSON.stringify(await rowOf(B, b3)));
    await tick(); await tick();
    check('CI is not started twice, and the row says it is live', gh.ciStarted.length === 1 && (await rowOf(B, b3)).stage === 'live');
    const mergedB = gh.merged.find((m) => m.n === B);
    const mainAfterA = mainOf.now;
    mainOf.now = headOf('main');
    check('the build with nothing on screen merged', !!mergedB && (await rowOf(B, b3)).state === 'merged', JSON.stringify(gh.merged));
    check('what merged is the exact commit he approved', mergedB?.sha === b3 && git(ORIGIN, 'rev-parse', 'main^2') === b3 && git(ORIGIN, 'rev-parse', 'main^1') === mainAfterA && treeOf('main') === treeOf(b3), `main^2 ${git(ORIGIN, 'rev-parse', 'main^2')}, approved ${b3}`);
    check('live runs that commit: the tool says what it said in the sandbox when he approved', goLive() === mainOf.now && gitOk(LIVE, 'merge-base', '--is-ancestor', b3, 'HEAD') && runTool(LIVE) === lookedAtTool && lookedAtTool === 'tool, second version', `live says "${runTool(LIVE)}", the sandbox said "${lookedAtTool}"`);
    check('and still the screen he approved', fs.readFileSync(path.join(LIVE, SCREEN_FILE), 'utf8') === lookedAtScreen);

    /* ============================================================== a build that changes no screen does not wait for him */
    const C = 103;
    git(WORK, 'fetch', '--quiet', 'origin');
    const c1 = push('claude/notes-build', NOTES_FILE, 'How it works, first version.\n', 'Notes, first version');
    gh.open(C, 'claude/notes-build', 'Notes', 'Writes down how it works. Text only.');
    const before = { sandbox: sandboxSha(), ci: gh.ciStarted.length, red: gh.redRuns.length };
    await blocked('the text-only build before the gate judged it', C, c1, /is expected/);
    await tick();
    const c1row = await rowOf(C, c1);
    check('the text-only build is judged from its files and passes without him: signed, recorded, said in plain words', c1row?.send === 'noscreen' && c1row.judged === 'none' && c1row.state === 'merging' && !c1row.answeredAt && /^No screen changed/.test(c1row.look) && gh.statusOf(c1, GATE_CONTEXT) === 'success' && gh.redRuns.length === before.red, JSON.stringify([c1row, gh.redRuns]));
    check('it is never put in the sandbox', sandboxSha() === before.sandbox);
    await blocked('the text-only build before CI ran on it', C, c1, /is expected/);
    await tick();
    check('CI is started on it, once', gh.ciStarted.length === before.ci + 1 && gh.ciStarted.at(-1) === 'claude/notes-build');
    await tick(); await tick();
    const mergedC = gh.merged.find((m) => m.n === C);
    const mainAfterB = mainOf.now;
    mainOf.now = headOf('main');
    check('it merges by itself once CI is green: that exact commit, and nobody was asked', mergedC?.sha === c1 && git(ORIGIN, 'rev-parse', 'main^2') === c1 && git(ORIGIN, 'rev-parse', 'main^1') === mainAfterB && (await rowOf(C, c1)).state === 'merged' && !(await rowOf(C, c1)).answeredAt && gh.ciStarted.length === before.ci + 1 && sandboxSha() === before.sandbox, JSON.stringify(gh.merged));
    const listed = await say('approval history');
    check('by voice: the pass is in the approval history, as a build that changed no screen', listed.ok && (listed.reviews ?? []).some((v: any) => v.pr === C && v.noScreen === true && v.state === 'merged'), JSON.stringify(listed).slice(0, 600));
    // a later build on the same file that also touches a screen is not let through on the strength of the first
    git(WORK, 'fetch', '--quiet', 'origin');
    const d1 = push('claude/notes-and-screen', NOTES_FILE, 'How it works, second version.\n', 'Notes, second version');
    const d2 = push('claude/notes-and-screen', SCREEN_FILE, screen('history, with notes'), 'And the history screen');
    gh.open(104, 'claude/notes-and-screen', 'Notes and a screen', 'Text only, nothing on screen.');
    gh.ci(d2);
    await tick(); await tick(); await tick();
    const d2row = await rowOf(104, d2);
    check('a mix of text and a screen waits for him in the sandbox, whatever it says about itself', d1 !== d2 && d2row?.state === 'showing' && d2row.judged === 'screen' && sandboxSha() === d2 && gh.statusOf(d2, GATE_CONTEXT) === 'pending' && !gh.merged.some((m) => m.n === 104), JSON.stringify(d2row));
    await blocked('the mixed build while it waits on Brett', 104, d2, /Sandbox approval \(Brett\)" is pending/);
    const noD = await tap('sandbox.deny', { note: 'not this one' });
    check('by tap: Brett denies it', noD.ok && (await rowOf(104, d2)).state === 'denied', JSON.stringify(noD));
    await tick();
    gh.prs.get(104).state = 'closed';
    await tick();

    /* ============================================================== nothing else ever merged */
    const rows = await io.rows();
    check('three merges: two are commits Brett approved in the sandbox, the third changed no screen and says so', gh.merged.length === 3 && gh.merged.every((m) => rows.some((r) => r.data.sha === m.sha && r.data.state === 'merged' && (m.n === C ? r.data.send === 'noscreen' && !r.data.answeredAt : r.data.answeredAt && !r.data.send))), JSON.stringify(gh.merged));
    check('no commit he denied or never saw carries the approval', [a1, b1, d2].every((s) => gh.statusOf(s, GATE_CONTEXT) === 'failure') && [...gh.statuses].filter(([, m]) => m.get(GATE_CONTEXT) === 'success').map(([s]) => s).sort().join() === [a2, b3, c1].sort().join());
    check('main holds the three merges and nothing more', git(ORIGIN, 'rev-list', '--first-parent', '--count', `${mainBefore}..main`) === '3');
    const after = await say('what needs my approval');
    check('by voice: nothing is left waiting', after.ok && after.review === null && after.queued === 0, JSON.stringify(after));
    check('the tick logged no trouble', logs.length === 0, logs.join('; '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`sandbox gate drill: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
