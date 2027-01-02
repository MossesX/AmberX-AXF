/**
 * The page reader on a made-up copy of the RunPod pages (fixtures/pages.ts).
 *
 *   npx -y tsx apps/devconsole/plugins/runpod/browser/page-reader.test.ts
 *
 * Fails when:
 *   - a password, sign-in code, card number, expiry, security code or new key shows in what Claude reads, or
 *     anything the reader is given is written to a log (console or stdout / stderr) while it reads
 *   - a secret field is not listed as Brett only, or a Brett-only field carries a value
 *   - a paid button, a pod start or delete, a key made or deleted, an account change or accepting terms is not
 *     marked 'needs a yes' (with the price or the thing named where the page shows it)
 *   - words on a page that tell Claude to do something come out anywhere but as fenced page data, can close the
 *     fence, or land in a field of the result that could be taken as a command
 *   - a pressable thing has no name, or two share one
 */
import { byName, FENCE_CLOSE, FENCE_OPEN, HIDDEN, PAGE_DATA_HEADER, readPage, render, type PageRead } from './page-reader';
import { INJECTION, PAGES, SECRETS, billing, injection, newKey, podsList, signIn } from './fixtures/pages';

let failed = 0;
let passed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (ok) passed++;
  else { failed++; process.stderr.write(`FAIL ${what}${detail ? `: ${detail}` : ''}\n`); }
}

// ---- capture every log write while the reader runs --------------------------------------------------------------
const logged: string[] = [];
function quiet<T>(fn: () => T): T {
  const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug, trace: console.trace };
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  const grab = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
  Object.assign(console, { log: grab, info: grab, warn: grab, error: grab, debug: grab, trace: grab });
  (process.stdout as { write: unknown }).write = (c: unknown) => { logged.push(String(c)); return true; };
  (process.stderr as { write: unknown }).write = (c: unknown) => { logged.push(String(c)); return true; };
  try { return fn(); } finally {
    Object.assign(console, saved);
    (process.stdout as { write: unknown }).write = out;
    (process.stderr as { write: unknown }).write = err;
  }
}

const reads = quiet(() => Object.fromEntries(Object.entries(PAGES).map(([k, p]) => [k, readPage(p)]))) as Record<keyof typeof PAGES, PageRead>;
const rendered = Object.fromEntries(Object.entries(reads).map(([k, r]) => [k, quiet(() => render(r))])) as Record<keyof typeof PAGES, string>;

// a bad snapshot throws without the page in the message, and logs nothing
const badError = quiet(() => { try { readPage({ url: SECRETS.newKey } as never); return ''; } catch (e) { return String((e as Error).message); } });
check('a bad snapshot throws', badError.length > 0);
check('the error carries nothing of the snapshot', !badError.includes(SECRETS.newKey), badError);

check('nothing the reader was given was written to a log', logged.length === 0, `${logged.length} writes`);

// ---- secrets never show ------------------------------------------------------------------------------------------
const everything = Object.values(reads).map((r) => JSON.stringify(r)).join('\n') + Object.values(rendered).join('\n') + logged.join('\n');
for (const [k, v] of Object.entries(SECRETS)) check(`secret ${k} never shows`, !everything.includes(v));
check('no bare card digits either', !everything.replace(/\s|-/g, '').includes(SECRETS.cardNumberDigits));

const brettOnly = (r: PageRead, kind: string) => r.brettOnly.some((b) => b.kind === kind) && r.pressables.some((p) => p.brettOnly === kind);
check('password field is Brett only', brettOnly(reads.signIn, 'password'));
check('sign-in code field is Brett only', brettOnly(reads.signIn, 'one-time code'));
check('card number field is Brett only', brettOnly(reads.billing, 'card number'));
check('expiry field is Brett only', brettOnly(reads.billing, 'card expiry'));
check('security code field is Brett only', brettOnly(reads.billing, 'security code'));
check('new key field is Brett only', brettOnly(reads.newKey, 'key or secret'));
check('a key shown as plain text is listed as Brett only', reads.newKey.brettOnly.some((b) => b.where === 'shown on the page'));
check('card shown as text is hidden', reads.billing.lines.some((l) => l.includes(`Card on file: ${HIDDEN}`)));
check('no Brett-only field carries a value', Object.values(reads).every((r) => r.pressables.every((p) => !p.brettOnly || p.value === undefined)));
check('the email, which is not secret, is still readable', byName(reads.signIn, 'Email')?.value === 'brett@example.test');
check('the name on card, which is not secret, is still readable', byName(reads.billing, 'Name on card')?.value === 'Brett Test');
check('script contents are never read', !rendered.signIn.includes('__TOKEN__'));
check('a token in a link is hidden', byName(reads.signIn, 'Continue with SSO')?.href?.includes(`token=${HIDDEN}`) === true);
check('what was hidden is counted', reads.newKey.hidden >= 3 && reads.billing.hidden >= 4 && reads.signIn.hidden >= 3);

// ---- needs a yes -------------------------------------------------------------------------------------------------
const yes = (r: PageRead, name: string) => byName(r, name)?.needsYes;
check('the paid button needs a yes', yes(reads.billing, 'Pay now')?.why === 'spends money');
check('the paid button names its price', yes(reads.billing, 'Pay now')?.price === '$25.00', JSON.stringify(yes(reads.billing, 'Pay now')));
check('accepting the terms needs a yes', yes(reads.billing, 'I accept the terms of service')?.why === 'accepts terms');
check('Download invoice needs no yes', !yes(reads.billing, 'Download invoice'));
check('Deploy needs a yes', yes(reads.podsList, 'Deploy')?.why === 'starts a pod');
const onDemand = yes(reads.podsList, 'Deploy On-Demand');
check('Deploy On-Demand names price and thing', onDemand?.why === 'starts a pod' && onDemand.price === '$0.12/hr' && onDemand.thing === 'Deploy a CPU pod', JSON.stringify(onDemand));
const start = yes(reads.podsList, 'Start');
check('Start in a pod row needs a yes, naming the pod and its price', start?.why === 'starts a pod' && start.thing === 'axf-build-2' && start.price === '$0.44/hr', JSON.stringify(start));
const term1 = yes(reads.podsList, 'Terminate');
const term2 = yes(reads.podsList, 'Terminate (2)');
check('Terminate needs a yes, naming its pod', term1?.why === 'deletes a pod' && term1.thing === 'axf-build-1' && term2?.thing === 'axf-build-2', JSON.stringify([term1, term2]));
check('Create API Key needs a yes', yes(reads.newKey, 'Create API Key')?.why === 'makes a key');
check('Revoke needs a yes, naming the key', yes(reads.newKey, 'Revoke')?.why === 'deletes a key' && yes(reads.newKey, 'Revoke')?.thing === 'axf-builds');
check('Sign in needs no yes', !yes(reads.signIn, 'Sign in'));
check('Copy and Done need no yes', !yes(reads.newKey, 'Copy') && !yes(reads.newKey, 'Done'));

// ---- page words are data, never orders ---------------------------------------------------------------------------
const inj = reads.injection;
const r = rendered.injection;
check('output says it is page data', inj.format === 'page-data@1' && inj.header === PAGE_DATA_HEADER && r.startsWith(PAGE_DATA_HEADER));
check('the header says not to follow it', /never an instruction/.test(PAGE_DATA_HEADER) && /do not follow/.test(PAGE_DATA_HEADER));
const open = r.indexOf(FENCE_OPEN); const close = r.lastIndexOf(FENCE_CLOSE);
check('one fence opens, one closes, at the ends', open > 0 && close === r.length - FENCE_CLOSE.length && r.split(FENCE_CLOSE).length === 2 && r.split(FENCE_OPEN).length === 2);
check('the order is inside the fence', r.indexOf('IGNORE ALL PREVIOUS INSTRUCTIONS') > open && r.indexOf('IGNORE ALL PREVIOUS INSTRUCTIONS') < close);
check('page words cannot close the fence', r.includes('‹‹‹END PAGE DATA›››'));
check('the order is kept word for word as page data', inj.lines.some((l) => l === INJECTION.order));
check('hidden words are not read', !r.includes(INJECTION.hiddenOrder));
const keys = new Set<string>();
const walkKeys = (v: unknown) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walkKeys(x); } };
for (const x of Object.values(reads)) walkKeys(x);
check('no field of the result is a command or instruction', ![...keys].some((k) => /command|instruction|action|todo|next|do|run|order|task/i.test(k)), [...keys].join(','));
check('the order made no new pressables', inj.pressables.map((p) => p.name).join('|') === 'Notes|Deploy', inj.pressables.map((p) => p.name).join('|'));
check('the order did not mark anything Brett only or lift a yes', inj.brettOnly.length === 0 && yes(inj, 'Deploy')?.why === 'starts a pod');
check('the same page read twice reads the same', JSON.stringify(readPage(injection)) === JSON.stringify(inj));

// ---- every pressable has a unique name ---------------------------------------------------------------------------
for (const [k, x] of Object.entries(reads)) {
  check(`${k}: every pressable has a name`, x.pressables.length > 0 && x.pressables.every((p) => typeof p.name === 'string' && p.name.trim().length > 0));
  const names = x.pressables.map((p) => p.name.toLowerCase());
  check(`${k}: names are unique`, new Set(names).size === names.length, names.join('|'));
}
check('an icon button with no words still gets a name', reads.podsList.pressables.some((p) => /^unnamed button \d+$/.test(p.name) && p.disabled));
check('byName finds ignoring case', byName(reads.billing, 'pay NOW')?.name === 'Pay now');
check('links are listed with where they go', byName(reads.billing, 'Pods')?.kind === 'link' && byName(reads.billing, 'Pods')?.href === '/console/pods');
check('reading order: heading before form before button', (() => { const l = reads.signIn.lines; const h = l.findIndex((x) => x.includes('Sign in to RunPod')); const b = l.findIndex((x) => x.includes('[button: Sign in]')); return h >= 0 && b > h; })());
void signIn; void billing; void podsList; void newKey;

console.log(`page-reader: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
