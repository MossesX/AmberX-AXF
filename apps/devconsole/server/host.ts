/**
 * amberx-host@1: the AmberX shell behind HTTP, the way its own container at devconsole.amberxai.com serves it.
 *
 * The shell (`framework/core/amberx-shell.ts`) is pure. This file is the thin part between it and the web: it reads who
 * is calling from axHub's sign-in wall, then hands the request to the shell. The page it serves (`index.html` +
 * `main.mjs`) draws the desktop from the shell's data with the framework's stylesheet and the look in force
 * (amberx-look@1: the starter skin unless axHub names another); every `/api` answer is JSON.
 *
 *   GET  /api/health        open: is the host up, does it have its database, and (`sandbox: true`) is it the sandbox
 *   GET  /                  the page (a host given no page answers the shell as data here, as before)
 *   GET  /main.mjs · /axf.css · /look.css · /desktop.css   the page's script, the framework's base stylesheet, the look's
 *                                          variables, the desktop's own layout (tokens only)
 *   GET  /page-errors.mjs   what the script imports to log the page's own errors on axHub (amberx-page-errors@1)
 *   GET  /desktop-widget-rules.mjs   what the script imports to lay out the desktop's widgets (desktop-widget@1)
 *   GET  /dropdown.mjs      what the script imports to draw every drop-down: the framework's (dropdown@1)
 *   GET  /windows.mjs       what the script imports to draw every dialog: the framework's window and dialog library, bundled whole
 *   GET  /polish.mjs        what the script imports for the controls' motion, depth, glow, loading looks and sounds: the polish library, bundled whole
 *   GET  /api/shell         the shell as data: the desktop, its windows and dock, the installed apps, every command,
 *                           the engine ids, the look; with an app registry also the nav and app menu of every open
 *                           app (`appViews`) and the apps that can be installed (`available`); with app settings
 *                           also each open app's settings screen (`appSettings`) and the look an app wears by its
 *                           own pick (`appLooks`); with edit mode (amberx-edit@1) each open app's nav, app menu
 *                           and layout as edited, and, while it is on, what can be tapped and changed (`edit`);
 *                           with the selection matrix (amberx-edit-landing@1) each open app's Changes button and,
 *                           where it is showing, every logged tweak with its checkbox (`landing`); with the skin
 *                           preview (amberx-skin-preview@1) the dock's Skins button, the skin in force and, while
 *                           it is open, the skin tried on with every element on one screen (`skins`)
 *                           and each open window's own screen where its app answers `<app>.screen`, or the page of
 *                           the plugin showing in it where that plugin answers `<plugin>.screen` (`appScreens`;
 *                           `appViews.<app>.page` says which plugin's page shows)
 *   POST /api/shell/run     { command, args? }  run a registered command (console-control@1: the same one a tap runs);
 *                           takes a body of up to 1 MB (`MAX_RUN_BODY_BYTES`: the pipeline reports a split's whole
 *                           design here), every other address 64 KB (`MAX_BODY_BYTES`); over it the call is refused
 *                           with 413 and the limit named, and the server stops reading it (`readBody`)
 *   POST /api/shell/voice   { text }            run what was said
 *   POST /mcp               axHub's way in (amberx-mcp@1): the commands of the plugins that offer themselves, as MCP
 *                           tools. Not for a browser and not behind a session: it takes only axHub's own token
 *                           (`AMBERX_MCP_TOKEN`, a bearer), which the installer makes and axHub keeps. No token set
 *                           (the sandbox) = nothing is offered here.
 *   /api/runpod/browser/…   the RunPod app's browser service, the owner's only (runpod-browser-host@1, `createBrowserRelay`
 *                           at the end of this file; main.ts answers it before `handle`, like the file relay). Its
 *                           callbacks (the profile key, the vault of sealed sign-ins) are on a port of their own
 *                           (`createBrowserCallbacks`, 7312), never through Traefik.
 *
 * Who may call (amberx-accounts@1, `framework/core/amberx-accounts.ts`): somebody signed in on axHub. Traefik asks the
 * hub before every request and passes its answer on as X-Auth-* headers; they count only with the hub's signature
 * (the scheme of `framework/python/axf_server/wall.py`, pinned by `framework/spec/fixtures/wall-signature.json`).
 * Who it is, and whether it is the owner (a hub admin) or a user (every other hub account), is worked out from those
 * signed headers on every request and from nothing else: a name, a role or an id in a body, a query or any other
 * header is never read. No password, token or session is kept here: every sign-in is the hub's. Writes are taken
 * only from this site's own Origin.
 *
 *   the owner   everything below, on the console's own desktop.
 *   a user      while Brett has AmberX closed to users (the default): nothing but a plain page that says AmberX is
 *               not ready for their account (`notReadyPage`), with the framework's stylesheet and the starter look.
 *               Every other path, every command, spoken or sent, and every file answers 403 `not_ready`. Nothing of
 *               the owner's is read for that answer.
 *               While it is open (amberx-users@1, `users`): the same page and paths as the owner, drawn from a desktop
 *               of their own (their own shell, apps, dock, windows, look and settings, saved in their own rows), with
 *               none of Brett's tools in it. A command, a phrase, an app or an address of the owner's is answered
 *               403 `not_allowed`, never run.
 *
 * The MCP door is axHub's own (its token, never a session): what comes through it is the hub acting for the owner
 * under the hub's own approvals, and it names no user.
 *
 * Every path above says who may use it in one table (amberx-access@1, `framework/core/amberx-access.ts` `ROUTES`), and
 * `handle` looks a path up there before it answers: one that is not listed is "nothing here" for everybody, and one
 * that is the owner's is refused to a user before anything of it runs. A new route goes into the table first. A
 * command of the shell runs for a user only where its family says it is for everyone (`SHELL_COMMANDS`).
 *
 * Nothing here opens a file or keeps anything between requests: what the shell saves goes to Postgres through the
 * database the caller hands in. `handle` is a plain function, so the test runs it without a socket.
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { Agent as HttpAgent, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { routeOf, routeTakes } from '../../../framework/core/amberx-access';
import { installAddress, type AppRegistry } from '../../../framework/core/amberx-apps';
import { CONSOLE_PERSON, NOT_READY_CODE, HUB_UID_RE, notReadyPage, roleOf, userIdOf, type Accounts, type Person } from '../../../framework/core/amberx-accounts';
import { PAUSED_CODE, PEOPLE_COMMANDS, VIEW_ENDED_CODE, VIEW_ONLY_CODE, pausedPage, type People } from '../../../framework/core/amberx-people';
import { NOT_ALLOWED_CODE, ownerRefusal, ownerVoiceRefusal, userDeskEmpty, type RefusalSides } from '../../../framework/core/amberx-users';
import type { AppEdit } from '../../../framework/core/amberx-edit';
import type { EditLand } from '../../../framework/core/amberx-edit-land';
import { desktopLayoutId } from '../../../framework/core/desktop-layout';
import { LOOK_DOC, lookCss, lookSummary, previewLook, shellLook, windowScope, type LookAssets, type ShellLook } from '../../../framework/core/amberx-look';
import type { AppSettings } from '../../../framework/core/amberx-settings';
import type { SkinPreview } from '../../../framework/core/amberx-skins';
import type { SkinLibrary } from '../../../framework/core/amberx-skin-library';
import { APPEARANCE_FRAME, normalizeAppearance } from '../../../framework/core/engines/appearance';
import { PAGE_KIND, pageProblems } from '../../../framework/core/engines/page';
import type { ShellMcp } from '../../../framework/core/amberx-mcp';
import { SHELL_ID, SHELL_STORE_OWNER, type AmberxShell, type ShellCommandSpec, type ShellResult } from '../../../framework/core/amberx-shell';

export const HOST_FRAME = 'amberx-host@1';
export const HOST_DOMAIN = 'devconsole.amberxai.com';
export const HOST_PORT = 7310;
/** The env names this host reads (values come from the installer's root-only env file, never from the image). */
export const HOST_ENV = Object.freeze({ secret: 'AMBERX_WALL_SECRET', trust: 'AMBERX_TRUST_WALL', database: 'AMBERX_DATABASE_URL', sha: 'AMBERX_SHA', port: 'PORT', domain: 'AMBERX_DOMAIN', sandbox: 'AMBERX_SANDBOX', filesUrl: 'AMBERX_FILES_URL', filesSecret: 'AMBERX_FILES_SECRET', mcpToken: 'AMBERX_MCP_TOKEN', hub: 'AMBERX_HUB_URL' } as const);
/** The sandbox's host name: the same image, run off a test copy of the repo (`deploy/install-sandbox.sh`). */
export const SANDBOX_DOMAIN = 'sandbox.amberxai.com';
/** The shell command that says which Dev Console this is (registered as `amberx.host`). */
export const HOST_COMMAND = 'host';
export const WALL_SIG_VERSION = 'v1';
/** The form that also signs the hub's own user id (`X-Auth-Uid`); taken as soon as axHub sends it. */
export const WALL_SIG_VERSION_UID = 'v2';
export const WALL_MAX_AGE_S = 120;
export const WALL_MIN_SECRET = 32;
/** The most a request's body may be, in bytes, on every address but /api/shell/run. */
export const MAX_BODY_BYTES = 64 * 1024;
/**
 * The most a body may be on /api/shell/run, in bytes (1 MB): the road the pipeline uses, whose report of a split
 * carries the whole design (40 steps of 12,000 characters is about 500 KB). The pipeline's own door stops a little
 * under it, so its refusal is the one that names the call.
 */
export const MAX_RUN_BODY_BYTES = 1024 * 1024;
export const RUN_PATH = '/api/shell/run';
/** The path of a url, without its query or a trailing slash. */
const pathOfRequest = (url: string | undefined): string => String(url || '/').split('?')[0].replace(/\/+$/, '') || '/';
/** The most a body may be on this address, in bytes. */
export function bodyLimitOf(url: string | undefined): number {
  return pathOfRequest(url) === RUN_PATH ? MAX_RUN_BODY_BYTES : MAX_BODY_BYTES;
}
/** A limit in plain words: "1 MB", "64 KB". */
export function bytesInWords(n: number): string {
  return n >= 1024 * 1024 && n % (1024 * 1024) === 0 ? `${n / (1024 * 1024)} MB` : `${Math.round(n / 1024)} KB`;
}
/** What a body over its address's limit is answered: the limit named, and that nothing was done. */
export function bodyTooBigMessage(url: string | undefined): string {
  return `The body is over ${bytesInWords(bodyLimitOf(url))}, the most ${pathOfRequest(url)} takes. Nothing was read or run: send less.`;
}
/** A request's body as it came in (an IncomingMessage, or any stream of bytes). */
export interface BodySource {
  on(event: 'data', fn: (chunk: Buffer) => void): unknown;
  on(event: 'end', fn: () => void): unknown;
  on(event: 'error', fn: (e: unknown) => void): unknown;
  removeAllListeners(event: 'data' | 'end'): unknown;
  pause(): unknown;
}
export interface BodyRead { body: string; tooBig: boolean; /** bytes taken in before the read ended or stopped */ bytes: number }
/**
 * Reads a body up to `limit` bytes and no further. A Content-Length over the limit is refused before a byte is read;
 * without one (or with one that lies) the bytes are counted as they come, and the moment they go over the limit the
 * read stops: nothing more is taken in or kept, and the stream is paused (the caller closes the connection after
 * answering). Never more than the limit plus the one chunk that crossed it is in memory.
 */
export function readBody(src: BodySource, limit: number, contentLength?: string): Promise<BodyRead> {
  return new Promise((done, fail) => {
    const said = contentLength !== undefined && /^\d+$/.test(contentLength.trim()) ? Number(contentLength) : NaN;
    if (said > limit) { src.pause(); done({ body: '', tooBig: true, bytes: 0 }); return; }
    const chunks: Buffer[] = [];
    let bytes = 0;
    let over = false;
    src.on('error', (e) => { if (!over) fail(e); });
    src.on('data', (c: Buffer) => {
      if (over) return;
      bytes += c.length;
      if (bytes > limit) {
        over = true;
        chunks.length = 0;
        src.removeAllListeners('data');
        src.removeAllListeners('end');
        src.pause();
        done({ body: '', tooBig: true, bytes });
        return;
      }
      chunks.push(c);
    });
    src.on('end', () => { if (!over) done({ body: Buffer.concat(chunks).toString('utf8'), tooBig: false, bytes }); });
  });
}
/** axHub's token for the MCP door is at least this long; a shorter one opens nothing. */
export const MCP_MIN_TOKEN = 32;
export const MCP_PATH = '/mcp';

const NAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

/* ================================================================== the wall's signature */

export const wallMessage = (ts: number, user: string, role: string, perms: string, host: string): string =>
  `${WALL_SIG_VERSION}|${ts}|${user}|${role}|${perms}|${host.toLowerCase()}`;

/** What axHub sends (for the test and the installer's check). */
export function wallSign(secret: string, user: string, role: string, perms: string, host: string, ts: number): string {
  return `${WALL_SIG_VERSION}.${ts}.${createHmac('sha256', secret).update(wallMessage(ts, user, role, perms, host)).digest('hex')}`;
}

/** The message of the form that signs the hub's user id too. */
export const wallMessageUid = (ts: number, uid: string, user: string, role: string, perms: string, host: string): string =>
  `${WALL_SIG_VERSION_UID}|${ts}|${uid}|${user}|${role}|${perms}|${host.toLowerCase()}`;

/** What axHub sends once it signs the user id (for the test and the installer's check). */
export function wallSignUid(secret: string, uid: string, user: string, role: string, perms: string, host: string, ts: number): string {
  return `${WALL_SIG_VERSION_UID}.${ts}.${createHmac('sha256', secret).update(wallMessageUid(ts, uid, user, role, perms, host)).digest('hex')}`;
}

/**
 * `v1.<ts>.<64 hex>`: recent, for this host, user / role / perms untouched. A short secret verifies nothing.
 * With `uid` given the signature must be the `v2` form, which covers the id as well; a `v1` signature never vouches
 * for an id, and a `v2` one is never taken without one.
 */
export function wallVerify(secret: string, sig: string, user: string, role: string, perms: string, host: string, now: number, maxAge = WALL_MAX_AGE_S, uid?: string): boolean {
  if (typeof secret !== 'string' || secret.length < WALL_MIN_SECRET || typeof sig !== 'string') return false;
  const parts = sig.split('.');
  const version = uid === undefined ? WALL_SIG_VERSION : WALL_SIG_VERSION_UID;
  if (parts.length !== 3 || parts[0] !== version || !/^[0-9]{1,12}$/.test(parts[1]) || !/^[0-9a-f]{64}$/.test(parts[2])) return false;
  const ts = Number(parts[1]);
  if (Math.abs(now - ts) > maxAge) return false;
  const want = createHmac('sha256', secret).update(uid === undefined ? wallMessage(ts, user, role, perms, host) : wallMessageUid(ts, uid, user, role, perms, host)).digest();
  return timingSafeEqual(want, Buffer.from(parts[2], 'hex'));
}

/* ================================================================== which Dev Console this is */

export interface HostInfo { domain: string; sandbox: boolean; sha: string }

/** The live one or the sandbox (`AMBERX_SANDBOX=1`, set only by the sandbox's installer), its host name and commit. */
export function hostInfo(env: (name: string) => string | undefined): HostInfo {
  const sandbox = (env(HOST_ENV.sandbox) ?? '').trim() === '1';
  const domain = (env(HOST_ENV.domain) ?? '').trim().toLowerCase();
  return { domain: /^[a-z0-9.-]{1,253}$/.test(domain) ? domain : sandbox ? SANDBOX_DOMAIN : HOST_DOMAIN, sandbox, sha: (env(HOST_ENV.sha) ?? '').trim().slice(0, 40) };
}

/**
 * The host's own shell command (`amberx.host`): which Dev Console this is. Plugins ask it through the bus (the Sandbox
 * plugin does), so none of them reads the environment. Read on every run, never cached.
 */
export function hostCommands(env: (name: string) => string | undefined): ShellCommandSpec[] {
  return [{
    id: HOST_COMMAND, label: 'Which Dev Console this is', group: 'Shell',
    phrases: ['which dev console is this', 'what host is this'],
    run: () => ({ ...hostInfo(env) }),
  }];
}

/* ================================================================== requests */

export interface HostRequest {
  method: string;
  /** path with or without a query */
  url: string;
  /** header names in lower case */
  headers: Record<string, string | undefined>;
  /** the body as text ('' when none) */
  body?: string;
  /** the server stopped reading the body: it was over its address's limit (`bodyLimitOf`), and `body` is empty */
  bodyTooBig?: boolean;
}
export interface HostResponse { status: number; headers: Record<string, string>; /** text, or the bytes of a font */ body: string | Uint8Array }
/** Who the hub's signed headers name: the hub username, the hub role, and the hub's own user id when it signs one. */
export interface HostCaller { name: string; role: 'admin' | 'user'; uid?: string }

/** The page, as text (read from the image when the process starts; the host itself opens no file). */
export interface HostPage { html: string; script: string; /** what the script imports to log the page's errors on axHub (amberx-page-errors@1) */ errorsScript?: string; /** what the script imports to lay out the desktop's widgets: the framework's desktop-widget rules (desktop-widget@1) */ widgetRules?: string; /** what the script imports to draw every drop-down: the framework's core/dropdown.mjs (dropdown@1) */ dropdown?: string; /** what the script imports to draw every dialog: the framework's window and dialog library (framework/libs/windows), bundled into one module */ windows?: string; /** what the script imports for motion, depth and glow, loading looks and little sounds on every control: the framework's polish library (framework/libs/polish), bundled into one module */ polish?: string; baseCss: string; /** the desktop's own layout (wallpaper, icon grid, dock): tokens of the look only */ desktopCss?: string; /** the fonts the skins wear (skin-fonts@1), by their path under /fonts/ (`<family>/<file>.woff2`), and each family's licence (`<family>/OFL.txt`) */ fonts?: Record<string, Uint8Array> }

/** What one desktop is drawn from: the owner's (the options below), or one account's own (amberx-users@1). */
export interface HostWorld {
  shell: AmberxShell;
  apps?: AppRegistry;
  settings?: HostOptions['settings'];
  edit?: AppEdit;
  land?: EditLand;
  skins?: SkinPreview;
  /** the person's own skins (amberx-skin-library@1): their copies, a skin tried on in the Skin Manager, the starter skin */
  skinLibrary?: SkinLibrary;
}

/** Users' own desktops (amberx-users@1): whether users may come in, and the desktop of each. */
export interface HostUsers {
  /** whether Brett has AmberX open to users (read as the console, every request) */
  open(): Promise<boolean>;
  /** the desktop of one account, made on its first request */
  world(account: string): Promise<HostWorld>;
  /** the ids of the apps a user may have: anything else the owner's shell has is the owner's */
  openApps(): ReadonlySet<string>;
}

export interface HostOptions {
  shell: AmberxShell;
  /**
   * the desktop's layout setting (`desktop.layout`, the id of a layout asset) and the person's layout rules
   * (desktop-layout@1 `LayoutRule`s, in their order), where the host keeps them: the page's layout engine places every
   * window's pieces from them. None = the default layout and no rules.
   */
  layout?: () => Promise<{ setting?: unknown; rules?: unknown } | null> | { setting?: unknown; rules?: unknown } | null;
  /** the app registry (amberx-app@1): apps installed from a manifest get their nav and app menu from it */
  apps?: AppRegistry;
  /** every app's settings screen (amberx-app-settings@1): the default settings interface (Notifications, About, Reset; on the desktop no Appearance) */
  settings?: AppSettings & {
    /** the Settings place (settings-page@1): its dock button and, while it shows, every app and plugin with the way to its page */
    place?: (at?: { covered?: boolean }) => Promise<unknown>;
    /** the desktop's own settings page while it is open (desktop-settings@1), drawn in a dialog */
    desktop?: () => Promise<unknown>;
    /** the desktop's right-click menu (desktop-menu@1): only what works on an empty spot of it */
    desktopMenu?: () => Promise<unknown>;
    /** the person's Polish (polish-panel@1): what the page's root wears (`root`), the person's own, on every draw */
    polish?: () => Promise<{ root: { attrs: Record<string, string>; vars: Record<string, string> } } | null>;
    /** the dock (desktop-dock@1): how it looks and behaves, its own menu and each app's menu on it */
    dock?: () => Promise<{ $axf: string; prefs: unknown; menu?: unknown; items?: unknown }>;
    /** how the windows, icons and wallpaper look (desktop-look@1), each person's own; a picture wallpaper's link only for its owner */
    deskLook?: (o?: { noPictures?: boolean }) => Promise<unknown>;
    /** each person's own title bar of each app (desktop-titlebar-edits@1): app or plugin id -> their edits of its bar */
    titleBarEdits?: () => Promise<unknown>;
    /** leaving the desktop in the AXF Console app (desktop-leave@1): whether a triple tap does, and the last leave a command asked */
    deskLeave?: () => Promise<unknown>;
    /** tips when the desktop opens (desktop-tips@1): the card while it is on the desktop, and whether they come up by themselves */
    deskTips?: () => Promise<unknown>;
    /** whether the tips card is on the desktop (asked every moment by the page in the app: nothing is read for it) */
    deskTipsOpen?: () => boolean;
    /** the tip the card is on ('' = away): paged or put away somewhere else, the page draws the desktop again */
    deskTipsShowing?: () => string;
    /** the widgets on the desktop (desktop-widgets@1), each person's own: what each shows now, its places and its menu */
    deskWidgets?: () => Promise<unknown>;
  };
  /** edit mode (amberx-edit@1): each open app's screen as edited, and what can be tapped and changed on it */
  edit?: AppEdit;
  /** the selection matrix (amberx-edit-landing@1): every logged tweak with a checkbox, and the landings asked */
  land?: EditLand;
  /** the skin preview (amberx-skin-preview@1): the preset skins tried on, one at a time, with every element on one screen */
  skins?: SkinPreview;
  /** the owner's own skins (amberx-skin-library@1): his copies, a skin tried on in the Skin Manager */
  skinLibrary?: SkinLibrary;
  /** the accounts (amberx-accounts@1): the stable id of who the hub named; none = people have a role and no id */
  accounts?: Pick<Accounts, 'person'>;
  /**
   * Runs a part of a request as somebody: the person the hub named on it (so a command knows who asked, and the
   * database reads and saves that person's rows and nobody else's), or the console itself (`CONSOLE_PERSON`) for the
   * two things done before or without a person: looking up who somebody is, and what axHub sends through its own
   * door. Nothing of a request touches the database outside one of these.
   */
  as?: <T>(person: Person, run: () => Promise<T>) => Promise<T>;
  /** axHub's way in (amberx-mcp@1): the offered commands as MCP tools; none = this host has no such door */
  mcp?: ShellMcp;
  /** every user's own desktop (amberx-users@1); none = a user only ever gets the "not ready" page */
  users?: HostUsers;
  /**
   * The owner's hands on accounts (amberx-people@1): a paused account gets the "paused" page and nothing else, and the
   * owner may look at a user's desktop as they see it (`/?as=<pass>`: read only, marked, written down).
   */
  people?: Pick<People, 'gate' | 'viewing'>;
  /** the page to serve at `/`; none = the host answers data only */
  page?: HostPage;
  /** the assets a look is compiled from (skins, themes, scale and control assets); none = no look */
  assets?: LookAssets;
  /** the environment (the installer's env file); read on every request, never cached */
  env: (name: string) => string | undefined;
  /** seconds since 1970 */
  now?: () => number;
  /** 'ready' | 'not_available' | 'starting': whether the shell has its database */
  database?: () => string;
}

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
});

/** The page may load only what this host serves: no inline script or style, nothing from another site, no framing. */
export const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const FILE_TYPES = Object.freeze({ html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8' } as const);
const file = (kind: keyof typeof FILE_TYPES, body: string): HostResponse => ({
  status: 200,
  headers: { ...JSON_HEADERS, 'content-type': FILE_TYPES[kind], 'content-security-policy': PAGE_CSP, 'x-frame-options': 'DENY' },
  body,
});

/** A bundled font or its licence (`/fonts/<family>/<file>`): the framework's own files, the same for everybody, kept a day. */
const FONT_PATH_RE = /^\/fonts\/([a-z0-9-]+\/(?:[a-z0-9-]+\.woff2|OFL\.txt))$/;
function fontFile(page: HostPage | undefined, path: string): HostResponse | null {
  const m = FONT_PATH_RE.exec(path);
  const bytes = m && page?.fonts ? page.fonts[m[1]!] : undefined;
  if (!m || !bytes) return null;
  const woff = m[1]!.endsWith('.woff2');
  return { status: 200, headers: { 'content-type': woff ? 'font/woff2' : 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin' }, body: bytes };
}
/**
 * The page's own files: the same for everybody signed in, no data in them (the page, its script and what it imports,
 * the framework's stylesheet and the desktop's layout). The fonts are `fontFile`. Served by the host that has the
 * page, and by the console role in front of the back end (backend-proxy.ts) from the same bytes.
 */
export const PAGE_FILES = Object.freeze(['/', '/main.mjs', '/page-errors.mjs', '/desktop-widget-rules.mjs', '/dropdown.mjs', '/windows.mjs', '/polish.mjs', '/axf.css', '/desktop.css'] as const);
/** One of the page's own files or a bundled font, by its path, or null: not one of them. */
export function pageFile(page: HostPage, path: string): HostResponse | null {
  switch (path) {
    case '/': return file('html', page.html);
    case '/main.mjs': return file('js', page.script);
    case '/page-errors.mjs': return file('js', page.errorsScript ?? '');
    // the desktop widgets' rules, the framework's own file: the page lays the widgets out with the engine itself
    case '/desktop-widget-rules.mjs': return file('js', page.widgetRules ?? '');
    // the framework's drop-down, its own file: every drop-down on the desktop is drawn with it
    case '/dropdown.mjs': return file('js', page.dropdown ?? '');
    // the framework's window and dialog library, bundled into one module: every dialog on the desktop is drawn with it
    case '/windows.mjs': return file('js', page.windows ?? '');
    // the framework's polish library, bundled into one module: every control's press, glow, page slide and sound
    case '/polish.mjs': return file('js', page.polish ?? '');
    case '/axf.css': return file('css', page.baseCss);
    case '/desktop.css': return file('css', page.desktopCss ?? '');
    default: return path.startsWith('/fonts/') ? fontFile(page, path) : null;
  }
}
const answer = (status: number, data: unknown): HostResponse => ({ status, headers: { ...JSON_HEADERS }, body: `${JSON.stringify(data)}\n` });
const refuse = (status: number, code: string, message: string): HostResponse => answer(status, { $axf: HOST_FRAME, ok: false, code, message });
const statusOf = (r: ShellResult): number => (r.ok ? 200 : r.code === 'not_available' ? 404 : r.code === 'invalid' ? 400 : 500);
const notAllowed = (command: string | undefined, message: string): HostResponse => answer(403, { $axf: HOST_FRAME, ok: false, code: NOT_ALLOWED_CODE, message, ...(command ? { command } : {}) });
const hdr = (req: HostRequest, name: string): string => String(req.headers[name] ?? '');

/** The signed-in person the wall's headers name, or null (wall not trusted, not a session, bad signature, bad name). */
export function callerOf(req: HostRequest, env: HostOptions['env'], now: number): HostCaller | null {
  const secret = (env(HOST_ENV.secret) ?? '').trim();
  if ((env(HOST_ENV.trust) ?? '').trim() !== '1' || secret.length < WALL_MIN_SECRET) return null;
  if (hdr(req, 'x-auth-via') !== 'session') return null;
  const user = hdr(req, 'x-auth-user'); const role = hdr(req, 'x-auth-role'); const perms = hdr(req, 'x-auth-perms');
  const sig = hdr(req, 'x-auth-sig');
  // the hub's user id counts only when the signature is the form that covers it; an id beside a v1 signature is
  // nobody's word and is not read
  const signsUid = sig.startsWith(`${WALL_SIG_VERSION_UID}.`);
  const uid = signsUid ? hdr(req, 'x-auth-uid') : undefined;
  if (uid !== undefined && !HUB_UID_RE.test(uid)) return null;
  if (!wallVerify(secret, sig, user, role, perms, hdr(req, 'host'), now, WALL_MAX_AGE_S, uid)) return null;
  const name = user.trim().toLowerCase(); const r = role.trim().toLowerCase();
  if (!NAME_RE.test(name) || (r !== 'admin' && r !== 'user')) return null;
  return { name, role: r, ...(uid !== undefined ? { uid } : {}) };
}

/** Whether the hub's signed headers name the owner: a hub admin. Everyone else signed in is a user. */
export const isOwner = (caller: HostCaller | null): boolean => !!caller && roleOf(caller.role) === 'owner';

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The page a user gets (page@1's one `state` block, drawn as plain HTML): the framework's stylesheet and the starter
 * look, no script, no press, nothing of the owner's.
 */
export function notReadyHtml(name: string): string { return statePageHtml(notReadyPage(name)); }

/** The page a paused account gets (amberx-people@1), drawn the same plain way. */
export function pausedHtml(name: string): string { return statePageHtml(pausedPage(name)); }

/** The owner's command that ends a look at somebody's desktop: the one press that works while looking. */
export const VIEW_STOP_COMMAND = `${SHELL_ID}.${PEOPLE_COMMANDS.viewStop}`;

function statePageHtml(page: { title: string; address: string; asset: string; blocks: Array<{ state: string; title: string; text: string }> }): string {
  const state = page.blocks[0];
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="color-scheme" content="light dark">
    <meta name="robots" content="noindex, nofollow">
    <title>${escapeHtml(page.title)}</title>
    <link rel="stylesheet" href="/axf.css">
    <link rel="stylesheet" href="/look.css">
  </head>
  <body>
    <main id="root" class="fx-frame" data-axf-target="${escapeHtml(page.address)}" data-axf-asset="${escapeHtml(page.asset)}">
      <div class="fx-state" role="status" data-state="${escapeHtml(state.state)}">
        <h1 class="fx-state__title">${escapeHtml(state.title)}</h1>
        <p class="fx-state__text">${escapeHtml(state.text)}</p>
      </div>
    </main>
  </body>
</html>
`;
}

/**
 * Whether the call carries axHub's own token for the MCP door (`Authorization: Bearer …`). Compared in constant time;
 * with no token set here, or a short one, nothing matches.
 */
export function hubTokenOk(req: HostRequest, env: HostOptions['env']): boolean {
  const want = (env(HOST_ENV.mcpToken) ?? '').trim();
  if (want.length < MCP_MIN_TOKEN) return false;
  const m = /^Bearer\s+(\S+)$/i.exec(hdr(req, 'authorization').trim());
  if (!m) return false;
  // hashed first, so the comparison takes the same time whatever was sent
  const a = createHmac('sha256', 'amberx-mcp').update(m[1]).digest();
  const b = createHmac('sha256', 'amberx-mcp').update(want).digest();
  return timingSafeEqual(a, b);
}

/** A write comes from this site itself: no Origin (not a browser), or this host's own https origin. */
export function sameOrigin(req: HostRequest): boolean {
  const origin = hdr(req, 'origin');
  if (!origin) return true;
  return origin.toLowerCase() === `https://${hdr(req, 'host').toLowerCase()}`;
}

function bodyOf(req: HostRequest): Record<string, unknown> | null {
  const text = req.body ?? '';
  if (!text.trim()) return {};
  if (req.bodyTooBig || Buffer.byteLength(text, 'utf8') > bodyLimitOf(req.url)) return null;
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

/** The shell as data: what a port draws the desktop from, and everything that can be run. */
export async function shellView(shell: AmberxShell, apps?: AppRegistry): Promise<Record<string, unknown>> {
  const workspace = await shell.workspace();
  // signed out the shell shows no app; then none is offered either
  const signedIn = !shell.auth || (await shell.auth.check()).signedIn;
  return {
    $axf: HOST_FRAME,
    ok: true,
    shell: shell.frame,
    state: shell.state(),
    screens: shell.screens(),
    desktop: await shell.desktop(),
    workspace,
    apps: shell.apps(),
    ...(apps ? {
      appViews: apps.views(workspace.windows),
      available: signedIn ? apps.available().map((m) => ({ id: m.id, name: m.name, ...(m.icon ? { icon: m.icon } : {}), ...(m.description ? { description: m.description } : {}), address: installAddress(m.id) })) : [],
    } : {}),
    commands: shell.commands(),
    engines: [...shell.engines.ids],
    appScreens: await appScreens(shell, workspace.windows, apps),
  };
}

/** The command an app or a plugin that stands on its own answers with its screen: `<app>.screen`. */
export const APP_SCREEN_COMMAND = 'screen';

/**
 * Each open window's own screen, where there is one. The shell runs `<app>.screen` with the window's size where the
 * app (or a plugin standing on its own) answers it; else, for an app made of plugins, `<plugin>.screen` of the plugin
 * whose page shows in the window (the app registry says which: the nav entry run last, else the first with a page).
 * The page draws what it answers: a `panes@1` screen (filters, list and opened item), or a `page@1` page
 * (`framework/core/engines/page.ts`: the page of any plugin, as data). An app without either keeps the window's
 * placeholder; one whose screen fails, or answers a page that is not a page@1 document, says so in its window and
 * the rest still draw.
 */
export async function appScreens(shell: AmberxShell, windows: ReadonlyArray<{ app: string; width?: number; height?: number; minimized?: boolean }>, apps?: AppRegistry): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const have = new Set(shell.commands().map((c) => c.id));
  for (const w of windows) {
    if (w.minimized) continue;
    // each window is its own (`key`: the app's id for its first, `<app>--<n>` for another one): its own page
    const key = (w as { key?: string }).key ?? w.app;
    const own = `${w.app}.${APP_SCREEN_COMMAND}`;
    const plugin = have.has(own) ? null : apps?.page(key) ?? null;
    const id = have.has(own) ? own : plugin?.screen ? `${plugin.plugin}.${APP_SCREEN_COMMAND}` : '';
    if (!id) continue;
    const r = await shell.run(id, { width: Math.round(Number(w.width) || 0), height: Math.round(Number(w.height) || 0), ...(key !== w.app ? { window: key } : {}) });
    // why it failed goes with it (`code`: not_allowed, not_available, failed…), so the page can say what to do next
    if (!r.ok) { out[key] = { ok: false, failed: true, code: r.code || 'failed', message: r.message || 'This screen could not be drawn.', ...(plugin ? { plugin: plugin.plugin, label: plugin.label } : {}) }; continue; }
    // a page is checked before it is handed on: the port draws it as it is, so it never has to guess
    const problems = r.kind === PAGE_KIND ? pageProblems(r) : [];
    out[key] = problems.length
      ? { ok: false, failed: true, code: 'invalid', message: `${plugin?.label ?? w.app} answered a page that is not a page@1 document: ${problems.slice(0, 3).join('; ')}`, ...(plugin ? { plugin: plugin.plugin, label: plugin.label } : {}) }
      : plugin ? { ...r, plugin: plugin.plugin } : r;
  }
  return out;
}

export function createHost(o: HostOptions): { handle(req: HostRequest): Promise<HostResponse> } {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const database = o.database ?? (() => (o.shell.db ? 'ready' : 'not_available'));

  /**
   * The look in force: axHub's appearance@1 document from the shell's part of the store (Postgres), compiled by the
   * framework's engines; no document, no database or one that does not answer = the starter skin the shell ships.
   * While the skin preview is open the page wears the skin being tried on instead, as it ships, on the side picked
   * there; closing the preview puts this look back. Signed out nothing is tried on.
   */
  /**
   * How many commands each shell has run, whoever ran them (a tap on another device, voice through Phone Connect,
   * REST, MCP): a page that sees the count move draws again, so a skin said to the phone reaches the desktop open on
   * the computer at once, with every window and what is typed in it kept. Counted from the first time it is asked.
   * A window's own page being read (`<app>.screen`, which every read of the shell runs for each open window) is no
   * change and is not counted: counted, every read moved the count, so every page drew itself again every two
   * seconds for good, and each draw closed whatever drop-down was open.
   */
  const turns = new WeakMap<AmberxShell, { n: number }>();
  const turnOf = (shell: AmberxShell): number => {
    let t = turns.get(shell);
    if (!t) { const c = { n: 0 }; t = c; turns.set(shell, c); shell.ran((command) => { if (!command.endsWith(`.${APP_SCREEN_COMMAND}`)) c.n += 1; }); }
    return t.n;
  };

  const ownerWorld: HostWorld = { shell: o.shell, apps: o.apps, settings: o.settings, edit: o.edit, land: o.land, skins: o.skins, skinLibrary: o.skinLibrary };

  async function look(w: HostWorld = ownerWorld): Promise<ShellLook | null> {
    if (!o.assets) return null;
    // the person's own copies are skins like the ones that ship (amberx-skin-library@1)
    const lib = w.skinLibrary;
    if (lib) { try { await lib.load(); } catch { /* the rows held last time stand */ } }
    const assets = lib ? lib.assets : o.assets;
    // a skin tried on in the Skin Manager (the whole desktop and every window), else in the preview
    const trying = lib?.trying() ?? w.skins?.trying();
    if (trying && (!w.shell.auth || (await w.shell.auth.check()).signedIn)) {
      const tried = previewLook(assets, trying.skin, trying.mode);
      if (tried) return tried;
    }
    let appearance: unknown = null;
    // (read as whoever is asking: the owner's look, or the user's own)
    try { appearance = w.shell.db ? await w.shell.db.store(SHELL_STORE_OWNER).value(LOOK_DOC, null) : null; } catch { appearance = null; }
    // an account that picked no skin wears the one the owner picked for new accounts
    if (lib && !normalizeAppearance(appearance)?.skin) {
      let starter: string | null = null;
      try { starter = await lib.starter(); } catch { starter = null; }
      if (starter) appearance = { ...(normalizeAppearance(appearance) ?? { $axf: APPEARANCE_FRAME }), skin: { id: starter } };
    }
    return shellLook(assets, appearance);
  }

  /**
   * The look of every app that wears its own (the skin or the side picked in its settings on axHub): the skin it
   * picked, else the one axHub names, compiled the same way and pinned to the side it picked (none = it follows the
   * device). An app with no pick is not here: it is drawn with the look above. Signed out, or with settings that do
   * not answer, no app has a look of its own. On the desktop (settings made with `desktop: true`) none ever does:
   * `looks()` names no app there, so every window wears the desktop's look and what an app was given is only kept.
   */
  async function appLooks(w: HostWorld = ownerWorld): Promise<Record<string, ShellLook>> {
    const out: Record<string, ShellLook> = {};
    if (!o.assets || !w.settings) return out;
    if (w.shell.auth && !(await w.shell.auth.check()).signedIn) return out;
    let picks: Awaited<ReturnType<AppSettings['looks']>> = {};
    try { picks = await w.settings.looks(); } catch { picks = {}; }
    let hub: ShellLook | null = null;
    for (const [app, pick] of Object.entries(picks)) {
      let l = pick.skin ? shellLook(o.assets, null, pick.skin) : null;
      // a skin the host no longer ships counts as no pick: the app wears what axHub names
      if (l && l.source !== 'app') l = null;
      if (!l && !pick.mode) continue;
      l ??= hub ??= await look(w);
      if (!l) continue;
      out[app] = pick.mode ? { ...l, mode: pick.mode } : l;
    }
    return out;
  }

  const as = <T>(person: Person, run: () => Promise<T>): Promise<T> => (o.as ? o.as(person, run) : run());

  async function handle(req: HostRequest): Promise<HostResponse> {
    const method = String(req.method || 'GET').toUpperCase();
    const path = String(req.url || '/').split('?')[0].replace(/\/+$/, '') || '/';

    // Every path says who may use it (amberx-access@1): one that is not listed is answered by nobody, and one that
    // is the owner's is refused to a user before anything of it runs.
    const route = routeOf(path, 'host');

    // a body over its address's limit (1 MB on /api/shell/run, 64 KB elsewhere) is never read or run: refused, the limit named
    if (req.bodyTooBig || Buffer.byteLength(req.body ?? '', 'utf8') > bodyLimitOf(req.url)) {
      const message = bodyTooBigMessage(req.url);
      if (route?.who === 'hub') return answer(413, { jsonrpc: '2.0', id: null, error: { code: -32600, message } });
      return refuse(413, 'invalid', message);
    }

    // open: says nothing but "up", so the container's health check and the installer need no session
    if (route?.who === 'anyone') {
      if (method !== 'GET' && method !== 'HEAD') return refuse(405, 'invalid', 'health is read with GET');
      const info = hostInfo(o.env);
      return answer(200, { $axf: HOST_FRAME, ok: true, shell: o.shell.frame, database: database(), sha: info.sha, ...(info.sandbox ? { sandbox: true } : {}) });
    }

    // axHub's way in: its own token, never a session (a session's way in is the page and /api/shell)
    if (route?.who === 'hub') {
      const tokenSet = (o.env(HOST_ENV.mcpToken) ?? '').trim().length >= MCP_MIN_TOKEN;
      if (!o.mcp || !tokenSet) return refuse(404, 'not_available', 'This console is not connected to axHub as a service (it has no token for it).');
      if (hdr(req, 'origin')) return refuse(403, 'not_allowed', 'This door is axHub\'s, not a browser\'s.');
      if (!hubTokenOk(req, o.env)) return refuse(401, 'not_signed_in', 'This door takes only axHub\'s own token.');
      if (method !== 'POST') return { status: 405, headers: { ...JSON_HEADERS, allow: 'POST' }, body: `${JSON.stringify({ $axf: HOST_FRAME, ok: false, code: 'invalid', message: 'The MCP door is asked with POST (no stream is kept open).' })}\n` };
      let message: unknown;
      try { message = JSON.parse(req.body ?? ''); } catch { return answer(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'The body is not JSON (64 KB at most).' } }); }
      // axHub's own door names no person: what comes through it is the hub acting for the owner, in the console's rows
      const out = await as(CONSOLE_PERSON, () => o.mcp!.handle(message));
      // a notification has nothing to answer
      if (out === null) return { status: 202, headers: { ...JSON_HEADERS }, body: '' };
      return answer(200, out);
    }

    const caller = callerOf(req, o.env, now());
    if (!caller) return refuse(401, 'not_signed_in', 'Sign in on axHub: this host answers only somebody signed in there.');
    // Who this is, from the hub's signed headers alone. The account id is looked up (and made on first sight); the
    // role is the hub's signed one whatever the accounts say, so a database that is away never makes anybody the owner.
    let person: Person = { account: '', role: roleOf(caller.role), name: caller.name, by: 'none' };
    if (o.accounts) {
      // no account id (no database, or an account tied to a hub id that was named without one): the role still
      // stands and nothing is owned, so nothing kept under an account can be reached
      // the accounts are the console's own rows: they are read as the console, before anybody is anybody
      const accounts = o.accounts;
      try { const p = await as(CONSOLE_PERSON, () => accounts.person({ username: caller.name, role: caller.role, ...(caller.uid !== undefined ? { uid: caller.uid } : {}) })); if (p) person = { ...p, role: roleOf(caller.role) }; } catch { /* the accounts are away */ }
    }
    // from here on everything runs as the person the hub named on this very request: whatever is read or saved is
    // that person's rows, held by Postgres, and a user can never be handed the console's
    return as(person, () => {
      if (!isOwner(caller)) return user(req, method, path, person);
      // the owner looking at a user's desktop as they see it: the page was opened with a pass (`/?as=<pass>`)
      const pass = o.people && o.users && (path.startsWith('/api/shell') || path === '/look.css') ? new URLSearchParams(String(req.url || '').split('?')[1] ?? '').get('as') : null;
      return pass !== null ? viewAs(req, method, path, pass) : serve(ownerWorld, req, method, path);
    });
  }

  /**
   * The owner looking at one user's desktop the way they see it. The pass was made by the owner's own command, which
   * wrote down who looked at whom; it ends by itself. Everything is read as that user, from that user's own desktop,
   * and nothing can be run: the one press that works is the owner's own "stop looking".
   */
  async function viewAs(req: HostRequest, method: string, path: string, pass: string): Promise<HostResponse> {
    if (path === '/api/shell/run' && method === 'POST' && sameOrigin(req) && bodyOf(req)?.command === VIEW_STOP_COMMAND) {
      const r = await o.shell.run(VIEW_STOP_COMMAND, { token: pass });
      return answer(statusOf(r), r);
    }
    let v: Awaited<ReturnType<People['viewing']>> = null;
    try { v = await as(CONSOLE_PERSON, () => o.people!.viewing(pass)); } catch { v = null; }
    if (!v) return refuse(403, VIEW_ENDED_CODE, 'This look at somebody\'s desktop has ended. Go back to your own desktop.');
    const seen = v;
    return as({ account: seen.account, role: 'user', name: seen.username, by: 'username' }, async () => {
      let w: HostWorld;
      try { w = await o.users!.world(seen.account); } catch { return refuse(503, 'not_available', `The desktop of ${seen.username} could not be made just now. Try again in a moment.`); }
      return serve(w, req, method, path, { sides: { owner: o.shell, user: w.shell, open: o.users!.openApps() }, name: seen.username, viewer: { until: seen.until } });
    });
  }

  /** A user who gets one plain page and nothing else: its two stylesheets, the page, and a refusal for every other path. */
  function plain(req: HostRequest, method: string, path: string, html: string, code: string, message: string): HostResponse {
    // The look is the starter one the framework ships, never the one the owner picked; nothing is read from the database for it.
    const reads = method === 'GET' || method === 'HEAD';
    if (reads && o.page && path === '/axf.css') return file('css', o.page.baseCss);
    if (reads && o.assets && path === '/look.css') { const l = shellLook(o.assets, null); if (l) return file('css', lookCss(l)); }
    if (reads && path.startsWith('/fonts/')) { const f = fontFile(o.page, path); if (f) return f; }
    if (reads && !path.startsWith('/api/') && path !== MCP_PATH && /text\/html/.test(hdr(req, 'accept'))) return { ...file('html', html), status: 403 };
    return refuse(403, code, message);
  }

  /** A signed-in person who is not the owner. */
  async function user(req: HostRequest, method: string, path: string, person: Person): Promise<HostResponse> {
    // an account Brett paused gets the "paused" page whether AmberX is open to users or not; what it has is kept
    if (o.people) {
      let paused = false;
      try { const people = o.people; paused = (await as(CONSOLE_PERSON, () => people.gate(person))).paused; } catch { paused = false; }
      if (paused) return plain(req, method, path, pausedHtml(person.name), PAUSED_CODE, `${pausedPage(person.name).title}. Everything you have here is kept; ask Brett to let you back in.`);
    }
    // AmberX open to users, and an account to keep a desktop under: their own desktop, and nothing of the owner's
    let open = false;
    try { open = !!o.users && !!userIdOf(person) && (await o.users.open()); } catch { open = false; }
    if (open && o.users) {
      let w: HostWorld;
      try { w = await o.users.world(person.account); } catch { return refuse(503, 'not_available', 'Your desktop could not be made just now. Load the page again in a moment.'); }
      const sides: RefusalSides = { owner: o.shell, user: w.shell, open: o.users.openApps() };
      return serve(w, req, method, path, { sides, name: person.name });
    }
    // A user while AmberX is closed to users: the plain page, the two stylesheets it is drawn with, and nothing else.
    return plain(req, method, path, notReadyHtml(person.name), NOT_READY_CODE, `${notReadyPage(person.name).title}. Nothing here is open to you yet.`);
  }

  /**
   * One desktop's page and API: the owner's, or a user's own (`guard` set). A user's view says whose desktop it is and
   * what its empty state says; a user's command or phrase that names anything of the owner's is refused before it runs.
   */
  async function serve(w: HostWorld, req: HostRequest, method: string, path: string, guard?: { sides: RefusalSides; name: string; /** the owner is only looking at this desktop */ viewer?: { until: string } }): Promise<HostResponse> {
    // a path that does not say who may use it is nothing; one that is the owner's is not a user's to ask
    const route = routeOf(path, 'host');
    if (!route || (route.who !== 'everyone' && route.who !== 'owner')) return refuse(404, 'not_available', 'Nothing here.');
    if (route.who === 'owner' && guard && !guard.viewer) return notAllowed(undefined, 'That is Brett\'s own and is not open to your account.');
    if (!routeTakes(route, method)) return refuse(405, 'invalid', `${route.path} is asked with ${route.methods.join(' or ')}.`);

    const files: Record<string, () => HostResponse | Promise<HostResponse>> = o.page ? Object.fromEntries(PAGE_FILES.map((p) => [p, () => pageFile(o.page!, p)!])) : {};
    // the look you wear and the Skin Manager's cards are read from the store (your own pick, your own list), so the
    // back end answers them with or without the page (server-role@1: the console role passes them on to it)
    Object.assign(files, {
      '/look.css': async () => {
        const l = await look(w);
        if (!l) return refuse(404, 'not_available', 'This host has no look.');
        // the look in force, then each overriding app's own, for its window only
        return file('css', [lookCss(l), ...Object.entries(await appLooks(w)).map(([app, own]) => lookCss(own, { scope: windowScope(app) }))].join(''));
      },
      // the Skin Manager's cards (amberx-skin-library@1): every skin in the person's list, each side, scoped to its
      // card, so the small picture of a desktop in it is drawn from the skin's own tokens
      '/skins.css': async () => {
        if (!w.skinLibrary) return refuse(404, 'not_available', 'This desktop has no skins to show.');
        await w.skinLibrary.load();
        return file('css', w.skinLibrary.cardCss());
      },
    });
    // the fonts the look names: bytes, the same for everybody (a name not shipped is nothing)
    if (o.page && path.startsWith('/fonts/')) {
      if (method !== 'GET' && method !== 'HEAD') return refuse(405, 'invalid', 'a font is read with GET');
      return fontFile(o.page, path) ?? refuse(404, 'not_available', 'No such font.');
    }
    if (Object.hasOwn(files, path)) {
      if (method !== 'GET' && method !== 'HEAD') return refuse(405, 'invalid', 'a page is read with GET');
      return files[path]();
    }

    if (path === '/' || path === '/api/shell') {
      if (method !== 'GET' && method !== 'HEAD') return refuse(405, 'invalid', 'the shell is read with GET');
      const turn = turnOf(w.shell);
      const l = await look(w);
      const view = await shellView(w.shell, w.apps);
      // a user's own desktop says whose it is, and what its empty state says to them
      if (guard) Object.assign(view, { desk: { for: guard.viewer ? 'viewing' : 'user', name: guard.name, empty: userDeskEmpty(((view.available ?? []) as unknown[]).length), ...(guard.viewer ? { viewing: { until: guard.viewer.until, stop: VIEW_STOP_COMMAND, text: `You are looking at the desktop of ${guard.name} as they see it. Nothing can be changed from here, and it is written down that you looked.` } } : {}) } });
      if (w.edit) {
        // an app's nav and app menu are drawn as they were edited: the asset changes saved on axHub, applied here
        const edit = await w.edit.views((view.workspace as { windows: Array<{ app: string; pinned?: boolean; maximized?: boolean }> }).windows);
        const views = { ...((view.appViews ?? {}) as Record<string, { nav: unknown; menu: unknown; page?: { plugin: string } }>) };
        // (every window of the app: its second window is drawn as edited too)
        for (const [app, e] of Object.entries(edit.apps)) for (const k of Object.keys(views).filter((x) => x === app || x.startsWith(`${app}--`))) {
          views[k] = { ...views[k]!, nav: e.nav ?? views[k]!.nav, menu: e.menu ?? views[k]!.menu };
          // an edited nav still says which entry's page is showing
          const now = views[k]!.page?.plugin;
          const nav = views[k]!.nav as { sections?: Array<{ items?: Array<{ plugin?: string; current?: boolean }> }> } | null;
          if (now && nav?.sections) views[k] = { ...views[k]!, nav: { ...nav, sections: nav.sections.map((sec) => ({ ...sec, items: (sec.items ?? []).map((it) => (it.plugin === now ? { ...it, current: true } : it)) })) } };
        }
        Object.assign(view, { edit, ...(view.appViews ? { appViews: views } : {}) });
      }
      // the selection matrix: each open app's Changes button and, where it is showing, every logged tweak with its checkbox
      if (w.land) Object.assign(view, { landing: await w.land.views((view.workspace as { windows: Array<{ app: string }> }).windows) });
      // the skin preview: the dock's Skins button, the skin in force and, while it is open, the skin tried on
      if (w.skins) Object.assign(view, { skins: await w.skins.view() });
      Object.assign(view, { turn });
      if (!w.settings) return answer(200, { ...view, ...(l ? { look: lookSummary(l) } : {}) });
      const own = await appLooks(w);
      return answer(200, {
        ...view,
        appSettings: await w.settings.views((view.workspace as { windows: Array<{ app: string }> }).windows),
        // (the skin preview is drawn on the desktop too: while it shows, the place is closed)
        ...(w.settings.place ? { settingsPlace: await w.settings.place({ covered: Boolean((view as { skins?: { screen?: unknown } }).skins?.screen) }) } : {}),
        ...(w.settings.desktop ? { desktopSettings: await w.settings.desktop() } : {}),
        // what a right-click, a hold or the menu key on an empty spot of the desktop offers (nothing while only looking)
        ...(w.settings.desktopMenu && !guard?.viewer ? { desktopMenu: await w.settings.desktopMenu() } : {}),
        // the person's Polish: what the page's root wears (calm to loud, motion, glow, sounds), so the whole desktop follows at once
        ...(w.settings.polish ? { polish: await (async () => { const p = await w.settings.polish!(); return p ? { root: p.root } : null; })() } : {}),
        // how the dock looks and behaves (each user's own), and what a hold on it or on one of its icons offers
        // (while only looking: how it looks, and no menu)
        ...(w.settings.dock ? { dock: await (async () => { const d = await w.settings.dock!(); return guard?.viewer ? { $axf: d.$axf, prefs: d.prefs } : d; })() } : {}),
        // how the windows, icons and wallpaper look (each user's own); while only looking, a picture of theirs is not handed on
        ...(w.settings.deskLook ? { deskLook: await w.settings.deskLook(guard?.viewer ? { noPictures: true } : {}) } : {}),
        // each app's title bar as the person changed it (their own; while only looking, the owner's, as they see it)
        ...(w.settings.titleBarEdits ? { titleBarEdits: await w.settings.titleBarEdits() } : {}),
        // leaving the desktop in the app: the triple tap's setting, and the last leave asked (nothing while only looking)
        ...(w.settings.deskLeave && !guard?.viewer ? { deskLeave: await w.settings.deskLeave() } : {}),
        // tips when the desktop opens: the dialog while it is open (never while only looking at somebody's desktop)
        ...(w.settings.deskTips && !guard?.viewer ? { deskTips: await w.settings.deskTips() } : {}),
        // the widgets on the desktop, beside the icons (while only looking: as they are, with no menu and no press)
        ...(w.settings.deskWidgets ? { deskWidgets: await (async () => { const v = await w.settings.deskWidgets!() as { widgets?: Array<Record<string, unknown>> }; return guard?.viewer ? { ...v, list: [], widgets: (v.widgets ?? []).map((x) => ({ ...x, menu: [], again: undefined })) } : v; })() } : {}),
        // what a window needs of its app's own look besides the stylesheet: the root attributes, stamped on the window
        appLooks: Object.fromEntries(Object.entries(own).map(([app, x]) => [app, { skin: x.skin, source: x.source, mode: x.mode, attrs: x.attrs }])),
        // the layout the desktop's layout setting names (desktop-layout@1): the page's layout engine places every window's pieces from it
        ...(await (async () => {
          const said = (await o.layout?.()) ?? null;
          const id = desktopLayoutId(said?.setting ?? l?.layout);
          return { layout: { id, data: o.assets?.('layout', id)?.data ?? null }, ...(Array.isArray(said?.rules) ? { layoutRules: said!.rules } : {}) };
        })()),
        ...(l ? { look: lookSummary(l), lookKey: [l.skin.id, l.source, l.mode, l.themes.light, l.themes.dark, ...(w.skinLibrary ? [`r${w.skinLibrary.rev()}`] : []), ...Object.entries(own).map(([app, x]) => `${app}=${x.skin.id}:${x.mode}`)].join(' ') } : {}),
      });
    }

    // what a page asks every moment: whether a leave was asked by voice, REST or MCP (desktop-leave@1, in the AXF Console app), and how many commands ran
    if (path === '/api/shell/leave') {
      if (method !== 'GET' && method !== 'HEAD') return refuse(405, 'invalid', 'it is read with GET');
      // and how many commands ran (a change made somewhere else: the page draws again)
      if (guard?.viewer || !w.settings?.deskLeave) return answer(200, { ok: true, deskLeave: null, turn: turnOf(w.shell) });
      // and whether the tips card is there and which tip it is on (desktop-tips@1): changed somewhere else, the page draws the desktop again
      return answer(200, { ok: true, turn: turnOf(w.shell), deskLeave: await w.settings.deskLeave(), ...(w.settings.deskTipsOpen ? { tipsOpen: w.settings.deskTipsOpen() } : {}), ...(w.settings.deskTipsShowing ? { tipsShowing: w.settings.deskTipsShowing() } : {}) });
    }

    if (path === '/api/shell/run' || path === '/api/shell/voice') {
      if (method !== 'POST') return refuse(405, 'invalid', 'commands are run with POST');
      if (!sameOrigin(req)) return refuse(403, 'not_allowed', 'A command is taken only from this site itself.');
      // the owner looking at somebody's desktop changes nothing on it, by a press or by voice
      if (guard?.viewer) return refuse(403, VIEW_ONLY_CODE, `You are looking at the desktop of ${guard.name}. Nothing can be changed from here: stop looking to go back to your own.`);
      const body = bodyOf(req);
      if (!body) return refuse(400, 'invalid', `The body must be a JSON object (${bytesInWords(bodyLimitOf(path))} at most).`);
      if (path === '/api/shell/voice') {
        if (typeof body.text !== 'string' || !body.text.trim()) return refuse(400, 'invalid', 'Say something: { "text": "…" }.');
        // what a user says that means one of the owner's tools is refused, whatever their own shell would make of it
        const no = guard ? ownerVoiceRefusal(guard.sides, body.text) : null;
        if (no) return notAllowed(undefined, no);
        const r = await w.shell.voice(body.text);
        return answer(statusOf(r), r);
      }
      if (typeof body.command !== 'string' || !body.command) return refuse(400, 'invalid', 'Name the command: { "command": "…", "args": {…} }.');
      const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? (body.args as Record<string, unknown>) : {};
      const no = guard ? ownerRefusal(guard.sides, body.command, args) : null;
      if (no) return notAllowed(body.command, no);
      const r = await w.shell.run(body.command, args);
      return answer(statusOf(r), r);
    }

    return refuse(404, 'not_available', 'Nothing here.');
  }

  return {
    async handle(req) {
      try { return await handle(req); } catch { return refuse(500, 'failed', 'The host could not answer.'); }
    },
  };
}

/* ================================================================== the RunPod browser service (services/runpod-browser) */

/**
 * runpod-browser-host@1: the host's two sides of the RunPod app's browser service, a container of its own on the
 * internal network that publishes no port (`deploy/install-devconsole.sh` runs it as `<name>-browser`).
 *
 *   the relay      `/api/runpod/browser/<route>` on the console's own address: the owner's page (and the owner's
 *                  commands, in process) reach the service only through here. The host checks the hub's signed
 *                  headers, lets the owner alone through (a user, a paused account, a look at somebody's desktop and
 *                  a write from another site are refused before anything is sent), adds the shared secret and a
 *                  pass it signs for the owner (`x-axf-pass`: person, role `owner`, who acts, 10 minutes at most),
 *                  and passes the answer back as it comes. The live picture is streamed through unbuffered and never
 *                  packed; a closed page ends the stream to the service at once.
 *   the callbacks  a port of its own on the internal network (`BROWSER_CALLBACK_PORT`, 7312; Traefik routes only
 *                  7310), asked by the service alone with the shared secret: the profile key (made once, kept in
 *                  axHub's Postgres) and the vault of sealed sign-ins (one row per person, ciphertext only).
 *
 * Which routes, what each takes and answers: `services/runpod-browser/README.md` → "Reached from the Dev Console".
 */
export const BROWSER_FRAME = 'runpod-browser-host@1';
export const BROWSER_PATH = '/api/runpod/browser';
export const BROWSER_CALLBACK_PORT = 7312;
export const BROWSER_MIN_SECRET = 32;
/** How long a pass the host signs lives: the service's longest (auth.ts `MAX_PASS_MS`). The picture asks again after it. */
export const BROWSER_PASS_MS = 10 * 60 * 1000;
/** The most a request to the service may carry (the service's own limit, server.ts `MAX_JSON`). */
export const BROWSER_MAX_BODY = 16 * 1024;
/** The most one sealed sign-in may be (bytes of ciphertext); a bigger one is refused and the sign-in is not kept. */
export const BROWSER_VAULT_MAX_BYTES = 32 * 1024 * 1024;
export const BROWSER_KEY_PATH = '/browser/key';
export const BROWSER_VAULT_PATH = '/browser/vault';
/** Where the key and the sealed sign-ins are kept: rows of the shell's own part of Postgres, read as the console. */
export const BROWSER_KEY_ROW = 'tables/runpod_browser_key/master.json';
export const browserVaultRow = (id: string): string => `tables/runpod_browser_vault/${id}.json`;
const VAULT_ID_RE = /^[0-9a-f]{40}$/;
/** The env names (values from the installer's root-only env file). */
export const BROWSER_ENV = Object.freeze({ url: 'AXF_BROWSER_URL', secret: 'AXF_BROWSER_SECRET', callbackPort: 'AXF_BROWSER_CALLBACK_PORT' } as const);
/** The service's routes the relay passes on, and nothing else (`GET /health` is the service's own). */
export const BROWSER_ROUTES: readonly string[] = Object.freeze([
  'GET /session', 'POST /session/start', 'POST /session/stop', 'POST /session/forget', 'POST /session/handback',
  'POST /session/sleep', 'POST /session/wake', 'POST /session/input', 'GET /session/stream',
  'GET /page/read', 'GET /page/where', 'POST /page/locate', 'POST /page/press', 'POST /page/type', 'POST /page/scroll', 'POST /page/back',
]);
export const BROWSER_STREAM_ROUTE = 'GET /session/stream';

export type BrowserActor = 'owner' | 'agent';
export interface BrowserPass { person: string; role: string; actor: BrowserActor; iat: number; exp: number }

function browserPassKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.from('axf-browser'), Buffer.from('axf-browser-pass:v1'), 32));
}
/**
 * A pass for the browser service, the same as the service's own `signPass` (services/runpod-browser/src/auth.ts):
 * the service is its own image, so its code is not imported here; runpod-browser.test.ts checks the two agree.
 */
export function signBrowserPass(secret: string, p: BrowserPass): string {
  const body = Buffer.from(JSON.stringify({ p: p.person, r: p.role, a: p.actor, i: p.iat, e: p.exp }), 'utf8').toString('base64url');
  const sig = createHmac('sha256', browserPassKey(secret)).update(`v1.${body}`).digest().toString('base64url');
  return `v1.${body}.${sig}`;
}

/** The service's address and the shared secret, or null: the website is not connected on this console. */
export function browserServiceOf(env: HostOptions['env']): { url: string; secret: string } | null {
  const url = (env(BROWSER_ENV.url) ?? '').trim().replace(/\/+$/, '');
  const secret = (env(BROWSER_ENV.secret) ?? '').trim();
  if (!/^http:\/\/[a-z0-9.-]+(?::\d+)?$/.test(url) || secret.length < BROWSER_MIN_SECRET) return null;
  return { url, secret };
}

const browserSay = (res: ServerResponse, status: number, code: string, message: string): void => {
  if (res.headersSent) { res.end(); return; }
  const text = `${JSON.stringify({ $axf: BROWSER_FRAME, ok: false, error: { code, message } })}\n`;
  res.writeHead(status, { ...JSON_HEADERS, 'content-length': String(Buffer.byteLength(text)) });
  res.end(text);
};
const headerOf = (req: IncomingMessage, name: string): string => { const v = req.headers[name]; return Array.isArray(v) ? v.join(',') : String(v ?? ''); };
const headersOf = (req: IncomingMessage): Record<string, string | undefined> => Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(',') : v]));
const secretMatches = (got: string, secret: string): boolean => {
  const a = createHmac('sha256', 'axf-browser-host').update(got).digest();
  const b = createHmac('sha256', 'axf-browser-host').update(`Bearer ${secret}`).digest();
  return timingSafeEqual(a, b);
};

/** What the host answers the page with from the service: its status and JSON as they are, the picture as a stream. */
const PASS_BACK = ['content-type', 'content-length', 'cache-control'];

export interface BrowserRelayOptions {
  env: HostOptions['env'];
  /** the owner's person id for the pass (the account id the host works out); none = the hub username */
  personOf?: (caller: HostCaller) => Promise<string>;
  /** ms since 1970 (the pass); seconds for the wall come from `nowSeconds` */
  now?: () => number;
  nowSeconds?: () => number;
  log?: (line: string) => void;
}
export interface BrowserRelay {
  /** whether this request is the relay's (the path is under `BROWSER_PATH`) */
  owns(url: string | undefined): boolean;
  /** answers a request under `BROWSER_PATH`: the owner's only, passed to the service with its secret and a pass */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  /**
   * The same service asked in process, for the owner's own commands on the host (the RunPod app's Website commands
   * by voice): a fetch whose address is a route (`/page/read`, `/api/runpod/browser/page/read` or a full URL with that
   * path), sent with the secret and a fresh pass for `person` as `actor`. Only the routes above; any other answers 404.
   */
  fetchFor(person: string, actor?: BrowserActor): (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;
}

export function createBrowserRelay(o: BrowserRelayOptions): BrowserRelay {
  // a connection of its own for every call: a kept-alive one left over from a service that restarted would fail the
  // first call after it (the internal network makes a new connection cheap)
  const agent = new HttpAgent({ keepAlive: false });
  const now = o.now ?? (() => Date.now());
  const nowSeconds = o.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const log = o.log ?? (() => {});
  const subOf = (url: string | undefined): { route: string; query: string } => {
    const [p = '', q = ''] = String(url ?? '').split('?');
    const path = p.replace(/\/+$/, '');
    return { route: path.startsWith(`${BROWSER_PATH}/`) ? path.slice(BROWSER_PATH.length) : path, query: q ? `?${q}` : '' };
  };
  const passFor = (secret: string, person: string, actor: BrowserActor): string => {
    const t = now();
    return signBrowserPass(secret, { person, role: 'owner', actor, iat: t, exp: t + BROWSER_PASS_MS });
  };

  return {
    owns(url) { const p = String(url ?? '').split('?')[0]!; return p === BROWSER_PATH || p.startsWith(`${BROWSER_PATH}/`); },

    async handle(req, res) {
      const method = String(req.method ?? 'GET').toUpperCase();
      const { route: sub, query } = subOf(req.url);
      const route = `${method} ${sub}`;
      const caller = callerOf({ method, url: req.url ?? '/', headers: headersOf(req) }, o.env, nowSeconds());
      // who is asking, from the hub's signed headers alone, before anything else is read
      if (!caller) { req.resume(); return browserSay(res, 401, 'not_signed_in', 'Sign in on axHub: the website is reached only by somebody signed in there.'); }
      if (!isOwner(caller)) { req.resume(); return browserSay(res, 403, 'not_owner', 'Only the console\'s owner can use this browser.'); }
      // the owner only looking at somebody's desktop changes nothing, the browser included
      if (/[?&]as=/.test(query)) { req.resume(); return browserSay(res, 403, VIEW_ONLY_CODE, 'You are looking at somebody\'s desktop: the website is not driven from there.'); }
      if (!BROWSER_ROUTES.includes(route)) {
        req.resume();
        return BROWSER_ROUTES.some((r) => r.endsWith(` ${sub}`)) ? browserSay(res, 405, 'invalid', `${BROWSER_PATH}${sub} is asked with ${BROWSER_ROUTES.filter((r) => r.endsWith(` ${sub}`)).map((r) => r.split(' ')[0]).join(' or ')}.`) : browserSay(res, 404, 'not_found', 'There is no such route of the browser.');
      }
      if (method === 'POST' && !sameOrigin({ method, url: req.url ?? '/', headers: headersOf(req) })) { req.resume(); return browserSay(res, 403, 'not_allowed', 'The browser is driven only from this site itself.'); }
      const service = browserServiceOf(o.env);
      if (!service) { req.resume(); return browserSay(res, 503, 'not_available', 'The website is not connected on this console: its browser service is not set up. The rest of the app works; open the site in the phone\'s own browser.'); }
      let body = '';
      if (method === 'POST') {
        const read = await readBody(req, BROWSER_MAX_BODY, headerOf(req, 'content-length'));
        if (read.tooBig) { res.on('finish', () => { req.resume(); setTimeout(() => req.destroy(), 2_000).unref(); }); return browserSay(res, 413, 'too_long', `The body is over ${bytesInWords(BROWSER_MAX_BODY)}, the most the browser takes. Nothing was sent.`); }
        body = read.body;
      } else req.resume();
      let person = caller.name;
      try { person = (await o.personOf?.(caller)) || caller.name; } catch { person = caller.name; }
      const actor: BrowserActor = headerOf(req, 'x-axf-actor').trim().toLowerCase() === 'agent' ? 'agent' : 'owner';
      const target = new URL(`${service.url}${sub}${query}`);
      const headers: Record<string, string> = { authorization: `Bearer ${service.secret}`, 'x-axf-pass': passFor(service.secret, person, actor), accept: route === BROWSER_STREAM_ROUTE ? 'multipart/x-mixed-replace' : 'application/json' };
      if (method === 'POST') { headers['content-type'] = 'application/json'; headers['content-length'] = String(Buffer.byteLength(body)); }
      await new Promise<void>((done) => {
        let answered = false;
        const up = httpRequest({ agent, host: target.hostname, port: Number(target.port) || 80, path: `${target.pathname}${target.search}`, method, headers, timeout: route === BROWSER_STREAM_ROUTE ? 0 : 60_000 }, (ans) => {
          answered = true;
          const out: Record<string, string> = { 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
          for (const k of PASS_BACK) { const v = ans.headers[k]; if (typeof v === 'string') out[k] = k === 'cache-control' ? 'no-store' : v; }
          if (route === BROWSER_STREAM_ROUTE) {
            // the live picture: every frame on as it comes, nothing held back (no packing, no proxy buffering)
            out['x-accel-buffering'] = 'no';
            delete out['content-length'];
            res.socket?.setNoDelay(true);
          }
          res.writeHead(ans.statusCode ?? 502, out);
          if (route === BROWSER_STREAM_ROUTE) res.flushHeaders();
          ans.pipe(res);
          ans.on('end', () => done());
          ans.on('error', () => { res.destroy(); done(); });
        });
        // the page went away: the service stops sending the picture at once
        const drop = () => { if (!res.writableFinished) up.destroy(); };
        res.on('close', drop);
        up.on('timeout', () => up.destroy(new Error('timeout')));
        up.on('error', () => {
          if (!answered) { log('the browser service did not answer'); browserSay(res, 502, 'unreachable', 'The browser service did not answer. It comes back by itself; try again in a moment.'); }
          else res.destroy();
          done();
        });
        up.end(method === 'POST' ? body : undefined);
      });
    },

    fetchFor(person, actor = 'owner') {
      return async (input, init = {}) => {
        const service = browserServiceOf(o.env);
        const method = String(init.method ?? 'GET').toUpperCase();
        const path = (() => { try { const u = new URL(input, 'http://relay'); return { p: u.pathname, q: u.search }; } catch { return { p: '', q: '' }; } })();
        const { route: sub } = subOf(path.p);
        const json = (status: number, code: string, message: string) => new Response(JSON.stringify({ $axf: BROWSER_FRAME, ok: false, error: { code, message } }), { status, headers: { 'content-type': 'application/json' } });
        if (!BROWSER_ROUTES.includes(`${method} ${sub}`)) return json(404, 'not_found', 'There is no such route of the browser.');
        if (!service) return json(503, 'not_available', 'The website is not connected on this console: its browser service is not set up.');
        const headers: Record<string, string> = { authorization: `Bearer ${service.secret}`, 'x-axf-pass': passFor(service.secret, person, actor) };
        if (init.body !== undefined) { headers['content-type'] = 'application/json'; headers['content-length'] = String(Buffer.byteLength(init.body)); }
        const u = new URL(`${service.url}${sub}${path.q}`);
        return new Promise<Response>((resolve, reject) => {
          const up = httpRequest({ agent, host: u.hostname, port: Number(u.port) || 80, path: `${u.pathname}${u.search}`, method, headers }, (ans) => {
            const h = new Headers();
            for (const [k, v] of Object.entries(ans.headers)) if (typeof v === 'string') h.set(k, v);
            const status = ans.statusCode ?? 502;
            resolve(new Response(status === 204 || status === 304 ? null : (Readable.toWeb(ans) as unknown as ReadableStream<Uint8Array>), { status, headers: h }));
          });
          const stop = () => { up.destroy(); const e = new Error('The call was stopped.'); e.name = 'AbortError'; reject(e); };
          if (init.signal?.aborted) return stop();
          init.signal?.addEventListener('abort', stop, { once: true });
          up.on('error', () => resolve(json(502, 'unreachable', 'The browser service did not answer.')));
          up.end(init.body);
        });
      };
    },
  };
}

/** The shell command the owner's own commands on the host reach the browser service with (`amberx.browser`). */
export const BROWSER_COMMAND = 'browser';
/** What `amberx.browser` answers: the service's status and JSON, as the relay would have passed them on. */
export interface BrowserCommandAnswer { status: number; answer: unknown }

/**
 * `amberx.browser`: the relay's `fetchFor`, as a command of the shell, for the owner's own commands on the host (the
 * RunPod app's Website tab and its voice commands run in the host, and a plugin reaches the host only through the
 * shell's commands). Takes `{ method, route, body?, actor? }`: a route of `BROWSER_ROUTES` under `BROWSER_PATH`, the
 * live picture left out (the page reads it from the relay itself). Whoever is asking is the one the host worked out for
 * this request (`who`): a user, or nobody, is refused with `not_owner` before anything is sent. Effect `host`: never
 * offered outside the console (axHub's MCP door does not list it).
 */
export function browserCommand(o: { relay: Pick<BrowserRelay, 'fetchFor'>; who: () => { role: string; id: string } | null }): ShellCommandSpec {
  return {
    id: BROWSER_COMMAND, label: 'Reach the RunPod app\'s browser', group: 'Shell', effect: 'host', phrases: [],
    takes: '{ method: "GET" | "POST", route: "/session…" or "/page…", body?, actor?: "owner" | "agent" }',
    run: async (args) => {
      const who = o.who();
      if (!who || who.role !== 'owner' || !who.id) throw Object.assign(new Error('Only the console\'s owner can use this browser.'), { code: 'not_owner' });
      const method = String(args.method ?? 'GET').toUpperCase();
      const route = String(args.route ?? '').split('?')[0]!.replace(/\/+$/, '');
      const sub = route.startsWith(`${BROWSER_PATH}/`) ? route.slice(BROWSER_PATH.length) : route;
      if (`${method} ${sub}` === BROWSER_STREAM_ROUTE) throw Object.assign(new Error('The live picture is read by the page from the relay itself.'), { code: 'invalid' });
      if (!BROWSER_ROUTES.includes(`${method} ${sub}`)) throw Object.assign(new Error('There is no such route of the browser.'), { code: 'not_found' });
      const body = method === 'POST' ? JSON.stringify(args.body && typeof args.body === 'object' ? args.body : {}) : undefined;
      if (body !== undefined && Buffer.byteLength(body) > BROWSER_MAX_BODY) throw Object.assign(new Error(`The body is over ${bytesInWords(BROWSER_MAX_BODY)}, the most the browser takes.`), { code: 'too_long' });
      const actor: BrowserActor = args.actor === 'agent' ? 'agent' : 'owner';
      const res = await o.relay.fetchFor(who.id, actor)(sub, { method, ...(body !== undefined ? { body } : {}) });
      let answer: unknown = null;
      try { const t = await res.text(); answer = t ? JSON.parse(t) : null; } catch { answer = null; }
      return { status: res.status, answer } satisfies BrowserCommandAnswer;
    },
  };
}

/** Where the callbacks keep what they keep: one owner's rows (the shell's own, read as the console). */
export interface BrowserVaultStore {
  value(rel: string, fallback?: unknown): Promise<unknown>;
  set(rel: string, data: unknown): Promise<unknown>;
  delete(rel: string): Promise<unknown>;
}
export interface BrowserCallbacksOptions {
  env: HostOptions['env'];
  /** the store, or null (no database: the key and the vault answer 503, and the sign-in is not kept) */
  store: () => BrowserVaultStore | null;
  /** runs a part as the console itself (the rows are the console's, no person's) */
  asConsole?: <T>(run: () => Promise<T>) => Promise<T>;
  /** a fresh key (tests hand in their own) */
  newKey?: () => Buffer;
  log?: (line: string) => void;
}

/**
 * The callbacks the browser service asks of the host, on their own port (never through Traefik):
 *   GET    /browser/key           { key: <base64, 32 bytes> }: made the first time, then the same one, kept in Postgres
 *   GET    /browser/vault/<id>    the sealed sign-in (application/octet-stream), 404 when there is none
 *   HEAD   /browser/vault/<id>    200 or 404
 *   PUT    /browser/vault/<id>    keeps it whole (32 MB at most; 413 over it)
 *   DELETE /browser/vault/<id>    removes it (Sign out and forget)
 * Each asked with `Authorization: Bearer <AXF_BROWSER_SECRET>`; anything else, or a call that came through a proxy,
 * is refused before anything is read. The vault holds only what the service sealed; the host cannot open it without
 * the key, and the key never leaves the host but to the service.
 */
export function createBrowserCallbacks(o: BrowserCallbacksOptions): { handle(req: IncomingMessage, res: ServerResponse): Promise<void> } {
  const asConsole = o.asConsole ?? (<T>(run: () => Promise<T>) => run());
  const log = o.log ?? (() => {});
  const newKey = o.newKey ?? (() => randomBytes(32));
  let making: Promise<string> | null = null;
  const keyOf = async (store: BrowserVaultStore): Promise<string> => {
    const have = (await store.value(BROWSER_KEY_ROW, null)) as { key?: string } | null;
    if (have && typeof have.key === 'string' && Buffer.from(have.key, 'base64').length >= 32) return have.key;
    // made once: two first asks at the same moment make one key
    making ??= (async () => {
      const key = newKey().toString('base64');
      await store.set(BROWSER_KEY_ROW, { key, at: new Date().toISOString() });
      const saved = (await store.value(BROWSER_KEY_ROW, null)) as { key?: string } | null;
      log('the browser\'s profile key was made and kept on axHub');
      return String(saved?.key ?? key);
    })().finally(() => { making = null; });
    return making;
  };
  const bytes = (res: ServerResponse, status: number, data: Buffer | null) => {
    res.writeHead(status, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'content-length': String(data?.length ?? 0) });
    res.end(data ?? undefined);
  };

  return {
    async handle(req, res) {
      const method = String(req.method ?? 'GET').toUpperCase();
      const path = String(req.url ?? '/').split('?')[0]!.replace(/\/+$/, '');
      const secret = (o.env(BROWSER_ENV.secret) ?? '').trim();
      // the service alone: the shared secret, and never a call that came through Traefik
      if (secret.length < BROWSER_MIN_SECRET || !secretMatches(headerOf(req, 'authorization'), secret) || headerOf(req, 'x-forwarded-for') || headerOf(req, 'x-forwarded-host')) { req.resume(); return browserSay(res, 401, 'not_signed_in', 'Only the browser service asks this.'); }
      const store = o.store();
      if (!store) { req.resume(); return browserSay(res, 503, 'not_available', 'This console has no database: the sign-in is not kept.'); }
      try {
        if (path === BROWSER_KEY_PATH) {
          req.resume();
          if (method !== 'GET') return browserSay(res, 405, 'invalid', 'The key is read with GET.');
          const key = await asConsole(() => keyOf(store));
          const text = `${JSON.stringify({ key })}\n`;
          res.writeHead(200, { ...JSON_HEADERS, 'content-length': String(Buffer.byteLength(text)) });
          return void res.end(text);
        }
        if (path.startsWith(`${BROWSER_VAULT_PATH}/`)) {
          const id = decodeURIComponent(path.slice(BROWSER_VAULT_PATH.length + 1));
          if (!VAULT_ID_RE.test(id)) { req.resume(); return browserSay(res, 400, 'invalid', 'That is not a vault id.'); }
          const row = browserVaultRow(id);
          if (method === 'GET' || method === 'HEAD') {
            req.resume();
            const v = (await asConsole(() => store.value(row, null))) as { blob?: string } | null;
            const blob = v && typeof v.blob === 'string' ? Buffer.from(v.blob, 'base64') : null;
            if (!blob) return browserSay(res, 404, 'not_found', 'Nothing is kept.');
            if (method === 'HEAD') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'content-length': String(blob.length) }); return void res.end(); }
            return bytes(res, 200, blob);
          }
          if (method === 'PUT') {
            const chunks: Buffer[] = [];
            let n = 0;
            const said = Number(headerOf(req, 'content-length'));
            if (said > BROWSER_VAULT_MAX_BYTES) { req.resume(); return browserSay(res, 413, 'too_long', 'That sealed sign-in is too big to keep.'); }
            for await (const c of req) { n += (c as Buffer).length; if (n > BROWSER_VAULT_MAX_BYTES) { req.destroy(); return browserSay(res, 413, 'too_long', 'That sealed sign-in is too big to keep.'); } chunks.push(c as Buffer); }
            const blob = Buffer.concat(chunks);
            if (!blob.length) return browserSay(res, 400, 'invalid', 'Nothing was sent.');
            await asConsole(() => store.set(row, { blob: blob.toString('base64'), bytes: blob.length, at: new Date().toISOString() }));
            return bytes(res, 204, null);
          }
          if (method === 'DELETE') { req.resume(); await asConsole(() => store.delete(row)); return bytes(res, 204, null); }
          req.resume();
          return browserSay(res, 405, 'invalid', 'The vault takes GET, HEAD, PUT and DELETE.');
        }
        req.resume();
        return browserSay(res, 404, 'not_found', 'Nothing here.');
      } catch {
        log('the browser\'s key or vault could not be reached in the database');
        return browserSay(res, 503, 'not_available', 'The database did not answer; the sign-in is kept next time.');
      }
    },
  };
}
