import { useCallback, useEffect, useState } from 'react';
import { Button, Note, Section, SelectField, TextField, controlRegistry, flashWhenReady, useRuntime } from '@console/axf/react';
import { pluginApi } from '@console/plugins';

/*
 * Settings → Plugins → Build orchestrator → Build store (build-store-profiles@1, the one table). A build store profile
 * is a whole named store of plans and builds; one is active, and the orchestrator, Pending, the Queue, Building and
 * Plan Studio 2.0 show the active store's rows only. This panel lists the stores with their counts, switches the active
 * one and makes a new, empty one. The same calls as REST GET/POST store-profiles and store-profiles/active, the MCP
 * commands store-profile-list / store-profile-switch, `profiles.mjs store …`, and the console action
 * build-orchestrator.store-profile-switch:<name> (voice: "switch build store to <name>").
 * Deep link: view:builds/tab:store-profiles. That address lives on the Builds page: this plugin fills the page's
 * `builds.top` slot with StoreProfilesSlot, which shows nothing until the address is opened (console-control@1 open /
 * focus), then shows this same panel above the list; `set …=<name>` switches the store, `state` answers the active one.
 */
export const STORE_PROFILES_ANCHOR = 'build-orchestrator-store-profiles';
export const STORE_PROFILES_ADDRESS = 'view:builds/tab:store-profiles';
export const STORE_PROFILES_SLOT_ANCHOR = 'build-orchestrator-store-profiles-slot';
/** What Brett says to switch: "switch build store to old". */
export const STORE_SWITCH_PHRASE = 'switch build store to <name>';
export type StoreProfile = { id: string; name: string; description?: string; active: boolean; rows?: number; plans?: number; builds?: number; status?: Record<string, number> };
export type StoreProfiles = { ok?: boolean; active: string; profiles: StoreProfile[]; mode?: string; say?: string; changed?: boolean; from?: string };

const api = pluginApi('build-orchestrator', 'Build orchestrator', { unavailable: 'The build orchestrator is switched off or its server part is not running.' });
/** Fired on `window` after any switch or create made from this console (panel, action, voice, deep link): an open panel reloads. */
export const STORE_PROFILES_CHANGED = 'axf:build-store-profiles-changed';
const changed = (r: StoreProfiles) => { window.dispatchEvent(new CustomEvent(STORE_PROFILES_CHANGED)); return r; };
export const storeProfilesApi = {
  list: () => api.call<StoreProfiles>('store-profiles'),
  switchTo: (profile: string) => api.post<StoreProfiles>('store-profiles/active', { profile }).then(changed),
  create: (name: string, select = false) => api.post<StoreProfiles>('store-profiles', { name, select }).then(changed),
};
/** One store in one line: "old · 183 plans · 1158 builds (landed 52, …)". */
export function storeLine(p: StoreProfile): string {
  const st = Object.entries(p.status ?? {}).filter(([k]) => k !== 'plan').map(([k, v]) => `${k} ${v}`).join(', ');
  return `${p.name}${p.plans === undefined ? '' : ` · ${p.plans} plans · ${p.builds ?? 0} builds`}${st ? ` (${st})` : ''}`;
}
/** The name in a spoken or typed "switch build store to <name>" ('' when it is not that sentence). */
export function parseStoreSwitch(text: string): string {
  const m = /^\s*(?:please\s+)?(?:switch|change|set)\s+(?:the\s+)?builds?\s+store(?:\s+profile)?\s+(?:to|over to)\s+(?:the\s+)?(.+?)(?:\s+(?:profile|store))?[\s.!]*$/i.exec(text ?? '');
  return m?.[1] ? m[1].trim().replace(/^["']|["']$/g, '') : '';
}

export function StoreProfilesPanel() {
  const rt = useRuntime();
  const [state, setState] = useState<StoreProfiles | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const load = useCallback(() => storeProfilesApi.list().then((s) => { setState(s); setError(''); }).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); const on = () => void load(); window.addEventListener(STORE_PROFILES_CHANGED, on); return () => window.removeEventListener(STORE_PROFILES_CHANGED, on); }, [load]);
  const run = async (work: () => Promise<StoreProfiles>, done: (r: StoreProfiles) => string) => {
    setBusy(true);
    try { const r = await work(); setState(r); rt.toast(r.say || done(r), 'success'); }
    catch (e) { rt.toast((e as Error).message, 'danger'); }
    finally { setBusy(false); }
  };
  if (error) return <Note tone="warning">Build store: {error}</Note>;
  if (!state) return <p className="fx-small fx-muted">Loading…</p>;
  const options = state.profiles.map((p) => ({ value: p.id, label: storeLine(p) }));
  const taken = state.profiles.some((p) => p.id === name.trim().toLowerCase() || p.name.toLowerCase() === name.trim().toLowerCase());
  return (
    <div className="fx-stack" id={STORE_PROFILES_ANCHOR}>
      <SelectField label="Active build store" hint={`Every builds and plans screen shows this store only; the others keep everything they hold. Say "${STORE_SWITCH_PHRASE.replace('<name>', state.profiles.find((p) => !p.active)?.id ?? 'old')}".`}
        value={state.active} disabled={busy} options={options} onChange={(v) => void run(() => storeProfilesApi.switchTo(v), (r) => `Build store: ${r.active}`)} />
      {state.mode && state.mode !== 'cutover' && <Note tone="info">The one table is in {state.mode} mode: the screens still read the older builds store and plan tree until it is cut over (data-mode table cutover).</Note>}
      <TextField label="New build store" hint="A new store starts empty: no plans, no builds." value={name} onChange={setName} error={taken ? 'There is a store with that name' : undefined} />
      <div role="toolbar" aria-label="Build store actions" className="fx-row">
        <Button tone="primary" icon="plus" disabled={busy || !name.trim() || taken} onClick={() => void run(() => storeProfilesApi.create(name.trim()), () => `Build store "${name.trim()}" created`).then(() => setName(''))}>Create</Button>
        <Button tone="neutral" icon="refresh" disabled={busy} onClick={() => void load()}>Reload</Button>
      </div>
    </div>
  );
}

/** The Builds page's `builds.top` slot: the deep link's target. Nothing is drawn until the address is opened. */
export function StoreProfilesSlot() {
  const rt = useRuntime();
  const [open, setOpen] = useState(false);
  useEffect(() => controlRegistry(rt).register({
    address: STORE_PROFILES_ADDRESS, kind: 'tab', label: 'Build store profiles', keywords: ['build store', 'store profile', 'profiles', 'switch build store', 'old', 'fresh'],
    open: () => { setOpen(true); flashWhenReady(() => document.getElementById(STORE_PROFILES_SLOT_ANCHOR), 5000); },
    get: async () => { try { return (await storeProfilesApi.list()).active; } catch { return null; } },
    set: async (v: unknown) => (await storeProfilesApi.switchTo(String(v))).active,
  }), [rt]);
  if (!open) return null;
  return (
    <div id={STORE_PROFILES_SLOT_ANCHOR}>
      <Section title="Build store" aside={<Button size="sm" tone="neutral" icon="x" onClick={() => setOpen(false)}>Close</Button>}>
        <StoreProfilesPanel />
      </Section>
    </div>
  );
}
