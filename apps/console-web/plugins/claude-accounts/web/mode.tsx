/**
 * Account mode (rule 33): the `accounts.mode` switch (one | multi) and, in one-account mode, the account picker.
 * Builds → Claude accounts, Settings → Plugins → Claude accounts and the banner chip's dialog all draw this one control.
 *
 * It only draws and reports: the host (index.tsx) holds the data and sends POST mode { mode, account? }. Both changes are
 * Brett's own signed-in click, so the server refuses the console token (sessions, MCP, voice) and the control is marked
 * owner-only for the UI driver (`data-axf-owner-only`): a voice or a script can find and read it, never press it.
 *
 * console-control@1: `setting:accounts.mode` (state: one | multi) and `setting:accounts.account` (state: the picked
 * account), under whichever screen shows them; action `claude-accounts.mode` opens the page on it.
 *
 * Layout (setting axf.claude-accounts.mode.layout, or `layout` fixed by the host): switch (a One account switch),
 * segmented (a two-way choice), cards (mode and account cards). Each is a settings asset (UI Review choice set
 * claude-accounts-mode).
 */
import { useSyncExternalStore } from 'react';
import { Button, ChoiceGrid, Note, Segmented, SelectField, Switch, useRuntime } from '@console/axf/react';
import asSwitch from '../assets/settings/claude-accounts-mode-switch.json';
import asSegmented from '../assets/settings/claude-accounts-mode-segmented.json';
import asCards from '../assets/settings/claude-accounts-mode-cards.json';

export const MODE_LAYOUT_KEY = 'axf.claude-accounts.mode.layout';
export const MODE_ASSETS = [asSwitch, asSegmented, asCards] as const;
export type ModeLayout = 'switch' | 'segmented' | 'cards';
export type Mode = 'one' | 'multi';

export interface ModeOption { name: string; label: string; email: string; plan: string; active: boolean; limited: { until: string; kind: string; reason: string } | null }
/** GET mode. */
export interface ModeView {
  mode: Mode; account: string; effective: string; pinned: string; canChange: boolean; buildAccount: string; active: string;
  consoleMatches: boolean; known: boolean; pending: { op: string; name: string; by: string } | null; options: ModeOption[];
}

const ONE_HINT = 'The console and every build use the one account you pick, and nothing switches accounts: a build whose account hits its limit stops and says so.';
const MULTI_HINT = 'Builds go to every worker account, and a job moves to the next account when its own hits a limit.';
const PICK_HINT = 'Used from the next build on; running builds keep theirs.';
const optionLabel = (o: ModeOption) => [o.label || o.name, o.label ? o.name : '', o.email, o.plan, o.active ? 'console now' : '', o.limited ? 'out now' : ''].filter(Boolean).join(' · ');

export function AccountMode({ view, busy, said, onSet, layout: fixed, chooser = false }: {
  view: ModeView; busy: boolean; said: { text: string; bad: boolean } | null;
  /** Ask for a mode (and, for one, an account: '' = keep the pick, else the console's account). */
  onSet: (mode: Mode, account?: string) => void;
  /** A layout fixed by the host (the dialog and the settings panel); otherwise the setting decides. */
  layout?: ModeLayout;
  /** Show the layout dropdown (the page). */
  chooser?: boolean;
}) {
  const rt = useRuntime();
  const picked = useSyncExternalStore((fn) => rt.settings.subscribe(fn), () => String(rt.settings.get(MODE_LAYOUT_KEY) ?? ''), () => '');
  const asset = MODE_ASSETS.find((a) => a.id === picked) ?? asSwitch;
  const layout = (fixed ?? asset.data.view) as ModeLayout;
  const one = view.mode === 'one';
  const locked = busy || !view.canChange;
  const current = view.account || view.effective;
  const pick = (name: string) => { if (name && name !== view.account) onSet('one', name); };

  const modeControl = layout === 'switch'
    ? <Switch label="One account" hint={one ? ONE_HINT : `Off: multi account. ${MULTI_HINT}`} checked={one} disabled={locked} onChange={(v) => onSet(v ? 'one' : 'multi')} />
    : layout === 'segmented'
      ? (
        <div className="fx-stack fx-stack--sm">
          <Segmented<Mode> label="Account mode" value={view.mode} disabled={locked} onChange={(m) => onSet(m)}
            options={[{ value: 'one', label: 'One account', icon: 'user' }, { value: 'multi', label: 'Multi account', icon: 'layers' }]} />
          <p className="axp-ca-help">{one ? ONE_HINT : MULTI_HINT}</p>
        </div>
      )
      : (
        <ChoiceGrid label="Account mode" selected={[view.mode]} onToggle={(id) => { if (id !== view.mode) onSet(id as Mode); }}
          choices={[{ id: 'one', title: 'One account', text: ONE_HINT, icon: 'user', disabled: locked }, { id: 'multi', title: 'Multi account', text: MULTI_HINT, icon: 'layers', disabled: locked }]} />
      );

  const picker = layout === 'cards'
    ? (
      <div className="fx-stack fx-stack--sm">
        <ChoiceGrid label="The one account" selected={current ? [current] : []} onToggle={pick}
          choices={view.options.map((o) => ({ id: o.name, title: o.label || o.name, text: [o.label ? o.name : '', o.email, o.plan].filter(Boolean).join(' · '), icon: 'key',
            tag: o.limited ? 'Out now' : o.active ? 'Console now' : undefined, disabled: locked }))} />
        <p className="axp-ca-help">{PICK_HINT}</p>
      </div>
    )
    : <SelectField label="Account" value={current} disabled={locked} options={view.options.map((o) => ({ value: o.name, label: optionLabel(o) }))} onChange={pick} hint={PICK_HINT} />;

  return (
    <div className="fx-stack axp-ca-mode" data-layout={layout} data-mode={view.mode} data-build-account={view.buildAccount || 'off'} data-axf-owner-only="">
      <div data-axf-target="setting:accounts.mode" data-value={view.mode}>{modeControl}</div>
      {one && <div data-axf-target="setting:accounts.account" data-value={current}>{picker}</div>}
      {!view.canChange && <Note>Only you change this, signed in as yourself: a session, a voice command or the console token can read it but not set it.</Note>}
      {one && view.account && !view.known && <Note tone="warning">{view.account} isn't saved on the VPS any more: builds wait until you pick another account.</Note>}
      {one && !view.consoleMatches && <Note tone="warning">The console is still on {view.active}{view.pending?.op === 'use' && view.pending.name === view.buildAccount ? `: the switch to ${view.buildAccount} is waiting for your approval.` : `. Switch to ${view.buildAccount} in the list below to ask again.`}</Note>}
      {!one && view.pinned && (
        <Note tone="warning">
          {view.pinned} still takes every build (an older pick). <Button size="sm" tone="ghost" disabled={locked} onClick={() => onSet('multi')}>Let every worker take builds</Button>
        </Note>
      )}
      {said && <Note tone={said.bad ? 'danger' : 'info'}>{said.text}</Note>}
      {chooser && !fixed && <SelectField label="Layout" className="axp-ca-mode__layout" value={asset.id} options={MODE_ASSETS.map((a) => ({ value: a.id, label: a.name }))} onChange={(v) => rt.settings.set(MODE_LAYOUT_KEY, v)} />}
    </div>
  );
}
