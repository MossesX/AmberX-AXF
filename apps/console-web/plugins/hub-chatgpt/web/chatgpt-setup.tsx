/**
 * ChatGPT setup (`view:mcp-chatgpt`): connect ChatGPT (custom connectors / developer mode) to the files in Files through
 * the plugin's remote MCP endpoint (server/mcp_server.py, OAuth in server/oauth.py). The page shows the address to paste
 * into ChatGPT, the steps, a connect code to type on the sign-in page ChatGPT opens, what the endpoint can read, and the
 * connected apps with Disconnect.
 *
 * Framework controls and engine classes only (Button, Container, Note; fx-row, fx-stack, fx-mono), token-driven, phone
 * first. Every button is a console-control@1 target by its id, and every action is a command by name
 * (`function:mcpchatgpt.<x>`, registerChatgptActions).
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Container, Note, useRuntime } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';

export const CHATGPT_VIEW = 'mcp-chatgpt';
export const CHATGPT_TITLE = 'ChatGPT';
const FOLDER = 'hub-chatgpt';
const api = pluginApi(FOLDER, 'ChatGPT setup', { tokenHome: 'Home → Console token' });
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/* ---------- the server ---------- */

export interface ChatgptConnection { id: string; name: string; redirectHosts: string[]; registered: string; connected: boolean; lastUsed: string | null }
export interface ChatgptSetup { path: string; url: string | null; scope: string; tools: { name: string; title: string; description: string }[]; extract: Record<string, string>; connections: ChatgptConnection[] }
export interface ConnectCode { code: string; expiresAt: string; minutes: number }

export const chatgptApi = {
  setup: () => api.call<ChatgptSetup>('chatgpt'),
  code: () => api.post<ConnectCode>('chatgpt/connect-code', {}),
  disconnect: (id: string) => api.del<{ disconnected: string }>(`chatgpt/connections/${encodeURIComponent(id)}`),
};

/** The address ChatGPT connects to: the server's public address when set, else this console's own origin. */
export const endpointUrl = (s: ChatgptSetup | null): string => (s ? s.url ?? `${window.location.origin}${s.path}` : '');

/* ---------- one state for the page and the commands ---------- */

interface PageState { setup: ChatgptSetup | null; error: string; code: ConnectCode | null; busy: boolean }
let state: PageState = { setup: null, error: '', code: null, busy: false };
const subs = new Set<() => void>();
const set = (patch: Partial<PageState>) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

async function load(): Promise<void> {
  try { set({ setup: await chatgptApi.setup(), error: '' }); } catch (e) { set({ error: say(e, 'The ChatGPT setup couldn\'t be read.') }); }
}

async function makeCode(rt: AxfRuntime): Promise<void> {
  set({ busy: true });
  try { const code = await chatgptApi.code(); set({ code }); rt.toast(`Connect code ${code.code}: type it on ChatGPT's sign-in page within ${code.minutes} minutes.`, 'success', CHATGPT_TITLE); } catch (e) { rt.toast(say(e, 'No connect code could be made.'), 'danger', CHATGPT_TITLE); }
  set({ busy: false });
}

async function copyUrl(rt: AxfRuntime): Promise<void> {
  if (!state.setup) await load();
  const url = endpointUrl(state.setup);
  if (!url) { rt.toast('The address isn\'t known yet.', 'warning', CHATGPT_TITLE); return; }
  try { await navigator.clipboard.writeText(url); rt.toast('Address copied. Paste it into ChatGPT as the MCP server URL.', 'success', CHATGPT_TITLE); } catch { rt.toast(`Copy this address: ${url}`, 'info', CHATGPT_TITLE); }
}

async function disconnect(rt: AxfRuntime, id: string): Promise<void> {
  const c = state.setup?.connections.find((x) => x.id === id || x.name === id);
  if (!c) { rt.toast(`No connected app ${id || '(none given)'}.`, 'warning', CHATGPT_TITLE); return; }
  try { await chatgptApi.disconnect(c.id); rt.toast(`${c.name} is disconnected: it can't read your files any more.`, 'success', CHATGPT_TITLE); } catch (e) { rt.toast(say(e, 'It couldn\'t be disconnected.'), 'danger', CHATGPT_TITLE); }
  await load();
}

export function registerChatgptActions(rt: AxfRuntime): void {
  const open = () => rt.navigate(CHATGPT_VIEW);
  rt.actions.register('mcpchatgpt.open', open, { label: 'Open ChatGPT setup', effect: 'navigate' });
  rt.actions.register('mcpchatgpt.code', () => { open(); void makeCode(rt); }, { label: 'ChatGPT: make a connect code', effect: 'write' });
  rt.actions.register('mcpchatgpt.copy-url', () => void copyUrl(rt), { label: 'ChatGPT: copy the MCP server address', effect: 'read' });
  rt.actions.register('mcpchatgpt.refresh', () => void load(), { label: 'ChatGPT: read the setup again', effect: 'read' });
  rt.actions.register('mcpchatgpt.disconnect', ([...parts]) => void disconnect(rt, parts.join(':')), { label: 'ChatGPT: disconnect an app (its id or name)', params: true, effect: 'destructive' });
}

/* ---------- the page ---------- */

const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : 'never');

export function ChatgptSetupPage() {
  const rt = useRuntime();
  const p = useSyncExternalStore(subscribe, () => state);
  useEffect(() => { void load(); }, []);
  const refresh = useCallback(() => void load(), []);
  if (p.error && !p.setup) return <Note tone="danger">{p.error}</Note>;
  if (!p.setup) return <LoadingSkeleton rows={4} label="Loading the ChatGPT setup" />;
  const s = p.setup;
  const url = endpointUrl(s);
  return (
    <div className="fx-stack">
      <Container title="Connect ChatGPT to your files" icon="sparkles" actions={(
        <Button size="sm" tone="quiet" icon="refresh" id="mcpchatgpt-refresh" aria-label="Read the setup again" onClick={refresh}>Refresh</Button>
      )}>
        <div className="fx-stack">
          <p>ChatGPT can list, search and read the files you keep in Files. It can't change or delete them.</p>
          <div className="fx-stack">
            <strong>MCP server URL</strong>
            <code className="fx-mono">{url}</code>
            <div className="fx-row fx-row--wrap">
              <Button tone="primary" icon="copy" id="mcpchatgpt-copy" onClick={() => void copyUrl(rt)}>Copy the address</Button>
            </div>
          </div>
          <ol className="fx-stack">
            <li>In ChatGPT open <strong>Settings → Apps &amp; Connectors → Advanced settings</strong> and turn on <strong>Developer mode</strong>.</li>
            <li>Back in <strong>Apps &amp; Connectors</strong>, press <strong>Create</strong>. Give it a name (Files), paste the address above as the <strong>MCP server URL</strong> and pick <strong>OAuth</strong> for authentication.</li>
            <li>Press <strong>Make a connect code</strong> below, then <strong>Create</strong> in ChatGPT. It opens a sign-in page here: type the code there and press <strong>Allow</strong>.</li>
            <li>In a chat, turn the connector on from the <strong>+</strong> menu and ask about your files.</li>
          </ol>
          <div className="fx-row fx-row--wrap">
            <Button icon="key" id="mcpchatgpt-code" busy={p.busy} onClick={() => void makeCode(rt)}>Make a connect code</Button>
          </div>
          {p.code && (
            <Note tone="success" icon="key">Connect code <code className="fx-mono">{p.code.code}</code>. It works once, until {when(p.code.expiresAt)}.</Note>
          )}
          {!s.url && window.location.protocol !== 'https:' && (
            <Note tone="warning">ChatGPT only connects over https. Open the console at its https address, or set AXF_MCP_PUBLIC_URL on the server.</Note>
          )}
        </div>
      </Container>

      <Container title="Connected apps" icon="cloud">
        {s.connections.length === 0
          ? <EmptyState icon="cloud" compact>Nothing is connected yet.</EmptyState>
          : (
            <div className="fx-stack">
              {s.connections.map((c) => (
                <div key={c.id} className="fx-row fx-row--wrap">
                  <div className="fx-stack">
                    <strong>{c.name}</strong>
                    <span className="fx-muted">{c.connected ? 'Connected' : 'Registered, not signed in'} · last used {when(c.lastUsed)} · {c.redirectHosts.join(', ')}</span>
                  </div>
                  <Button size="sm" tone="danger" icon="x" id={`mcpchatgpt-disconnect-${c.id}`} aria-label={`Disconnect ${c.name}`} confirm={`Disconnect ${c.name}? It stops reading your files until it is connected again.`} onClick={() => void disconnect(rt, c.id)}>Disconnect</Button>
                </div>
              ))}
            </div>
          )}
      </Container>

      <Container title="What ChatGPT can do" icon="info" collapsible defaultOpen={false}>
        <div className="fx-stack">
          {s.tools.map((t) => (
            <div key={t.name} className="fx-stack">
              <strong>{t.title} <code className="fx-mono">{t.name}</code></strong>
              <span className="fx-muted">{t.description}</span>
            </div>
          ))}
          <strong>Text pulled out of</strong>
          <span className="fx-muted">PDF: {s.extract.pdf}. Word, spreadsheets and slides: {s.extract.word}. Pictures: {s.extract.images}.</span>
        </div>
      </Container>
    </div>
  );
}
