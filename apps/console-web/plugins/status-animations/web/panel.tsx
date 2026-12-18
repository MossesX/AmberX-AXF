/**
 * Settings → Plugins → Status animations: one compact row per status with its live mini preview; tapping a row opens
 * its options in folded sections (Motion, Colour and glow, Still look, Where it plays), so nothing shows until it's
 * needed. Right-click / long-press a row for its menu (engine.rowMenu: only what works on that row, in submenus).
 * Every control here is also a command (`status-animations.*`, index.tsx): voice, REST, MCP.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Container, IconButton, MenuList, MenuScroll, Note, SelectField, Slider, Switch, useMenuFit, useRuntime } from '@console/axf/react';
import type { MenuItem as AxfMenuItem } from '@console/axf/core';
import { CONTRACT, LISTS, OPTIONS, PREVIEW_ATTR, SECTIONS, rowMenu, summary, type MenuItem, type Option, type Row, type Section, type Values } from './engine.ts';
import { fold, getState, getUi, inherit, patchUi, jumpTargets, open, preview, resetAll, resetOne, setGlobal, setValues, turn, useAnimations } from './store';

const SLIDE_WAIT = 350;

/* ---------------------------------------------------------------- one option */

function OptionField({ o, value, inherited, onChange, onInherit }: { o: Option; value: unknown; inherited?: boolean; onChange: (v: unknown) => void; onInherit?: () => void }) {
  const tag = inherited ? ' · default' : '';
  let field: ReactNode;
  if (o.kind === 'bool') field = <Switch label={`${o.label}${tag}`} checked={value === true} onChange={(v) => onChange(v)} hint={o.help} />;
  else if (o.kind === 'enum') field = <SelectField label={`${o.label}${tag}`} value={String(value)} hint={o.help} options={(LISTS[o.list ?? ''] ?? []).map((x) => ({ value: x.id, label: x.label }))} onChange={(v) => onChange(v)} />;
  else field = <Slider label={`${o.label}${tag}`} value={Number(value)} min={o.min} max={o.max} step={o.step} onChange={(v) => onChange(v)} />;
  return (
    <div className="axp-sa__opt" data-axf-target={`setting:status-animations.${o.id}`}>
      {field}
      {onInherit && !inherited && <Button size="sm" tone="quiet" icon="undo" onClick={onInherit}>Use the default</Button>}
    </div>
  );
}

function Sections({ row, only }: { row?: Row; only?: (o: Option) => boolean }) {
  const { state } = useAnimations();
  const opts = OPTIONS.filter((o) => (only ? only(o) : true));
  return (
    <div className="axp-sa__sections">
      {SECTIONS.map((s) => {
        const list = opts.filter((o) => o.section === s.id);
        if (!list.length) return null;
        return (
          <Container key={s.id} title={s.label} icon={ICON[s.id]} collapsible defaultOpen={s.id === 'motion'}>
            <p className="axp-sa__hint">{s.help}</p>
            <div className="axp-sa__grid">
              {list.map((o) => row
                ? <OptionField key={o.id} o={o} value={row.values[o.id]} inherited={o.inherit && row.inherits.includes(o.id)}
                    onChange={(v) => setValues(row.id, { [o.id]: v } as Partial<Values>, o.kind === 'range' ? SLIDE_WAIT : 0)}
                    onInherit={o.inherit ? () => inherit(row.id, o.id) : undefined} />
                : <OptionField key={o.id} o={o} value={(state.global as unknown as Record<string, unknown>)[o.id]} onChange={(v) => setGlobal({ [o.id]: v }, o.kind === 'range' ? SLIDE_WAIT : 0)} />)}
            </div>
          </Container>
        );
      })}
    </div>
  );
}
const ICON: Record<Section, string> = { motion: 'play', look: 'palette', still: 'minus', where: 'layout' };

/* ---------------------------------------------------------------- one status row */

function StatusRow({ row }: { row: Row }) {
  const { ui, state } = useAnimations();
  const isOpen = ui.open === row.id;
  const head = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ui.focus !== row.id || !head.current) return;
    head.current.scrollIntoView({ block: 'center' });
    head.current.focus({ preventScroll: true });
    const t = setTimeout(() => { if (getUi().focus === row.id) patchUi({ focus: '' }); }, 0);
    return () => clearTimeout(t);
  }, [ui.focus, row.id]);
  const off = !row.values.on || !state.global.on;
  return (
    <div className={`axp-sa__row${isOpen ? ' is-open' : ''}${off ? ' is-off' : ''}`} data-axp-sa-row={row.id} data-axf-target={`row:status-animations-${row.id.replace(':', '-')}`}>
      <div className="axp-sa__line">
        <button ref={head} type="button" data-fx-row data-axf-target={`button:status-animations-open-${row.id.replace(':', '-')}`} className="axp-sa__head"
          aria-expanded={isOpen} onClick={() => (isOpen ? fold(row.id) : open(row.id))}>
          <span className="axp-sa__preview" data-tone={row.values.tone} {...{ [PREVIEW_ATTR]: row.id }} key={ui.playing === row.id ? 'play' : 'rest'}>{row.label}</span>
          <span className="axp-sa__sum">{summary(row.values)}{row.changed.length ? ' · changed' : ''}</span>
        </button>
        <Switch hideLabel label={`${row.label} (${row.group}) animation on`} checked={row.values.on} onChange={(v) => void turn(row.id, v ? 'on' : 'off')} />
        <IconButton icon="play" label={`Preview ${row.label}`} onClick={() => preview(row.id)} />
      </div>
      {isOpen && (
        <div className="axp-sa__body">
          {row.from && <p className="axp-sa__hint">Default from the old orchestrator's "{row.from}".</p>}
          <Sections row={row} />
          <div className="fx-row fx-row--wrap">
            <Button size="sm" icon="play" onClick={() => preview(row.id)}>Preview</Button>
            {row.changed.length > 0 && <Button size="sm" icon="undo" onClick={() => void resetOne(row.id)}>Reset {row.label}</Button>}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- the right-click menu (only inside this panel) */

const toAxf = (items: MenuItem[]): AxfMenuItem[] => items as unknown as AxfMenuItem[];
function menuAt(el: Element): MenuItem[] {
  const row = el.closest('[data-axp-sa-row]')?.getAttribute('data-axp-sa-row');
  if (row) return rowMenu(getState(), row, { open: getUi().open === row, clip: getUi().clip, jumps: jumpTargets() });
  if (el.closest('.axp-sa')) {
    const g = getState().global;
    return [
      { id: 'all', label: g.on ? 'Turn every animation off' : 'Turn every animation on', icon: g.on ? 'x-circle' : 'eye', action: `status-animations.on:all:${g.on ? 'off' : 'on'}` },
      { id: 'live', label: g.preview ? 'Stop live previews' : 'Play live previews', icon: 'play', action: `status-animations.global:preview:${g.preview ? 'off' : 'on'}` },
      { id: 'sep', separator: true },
      { id: 'reset-all', label: 'Reset every status and the defaults', icon: 'undo', action: 'status-animations.reset-all' },
    ];
  }
  return [];
}

function ContextRoot({ children }: { children: ReactNode }) {
  const rt = useRuntime();
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const press = useRef<{ t: ReturnType<typeof setTimeout>; fired: boolean } | null>(null);
  useMenuFit(box, 'point', () => menu && { left: menu.x, right: menu.x, top: menu.y, bottom: menu.y }, {}, [menu]);
  const show = (el: Element, x: number, y: number) => { const items = menuAt(el); setMenu(items.length ? { x, y, items } : null); return items.length > 0; };
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key); };
  }, [menu]);
  return (
    <div data-fx-ctx-ignore=""
      onContextMenu={(e) => { if (show(e.target as Element, e.clientX, e.clientY)) e.preventDefault(); }}
      onPointerDown={(e) => {
        if (e.pointerType !== 'touch') return;
        const el = e.target as Element, x = e.clientX, y = e.clientY;
        press.current = { fired: false, t: setTimeout(() => { if (press.current) press.current.fired = show(el, x, y); }, rt.behavior().interaction.longPressMs) };
      }}
      onPointerMove={() => { if (press.current && !press.current.fired) { clearTimeout(press.current.t); press.current = null; } }}
      onPointerUp={() => { if (press.current && !press.current.fired) { clearTimeout(press.current.t); press.current = null; } }}
      onClickCapture={(e) => { if (press.current?.fired) { e.preventDefault(); e.stopPropagation(); press.current = null; } }}>
      {children}
      {menu && (
        <div ref={box} className="fx-ctx fx-popover axp-sa__ctx" style={{ left: menu.x, top: menu.y }} role="presentation" onContextMenu={(e) => e.preventDefault()}>
          <MenuScroll box={box}><MenuList items={toAxf(menu.items)} onDone={() => setMenu(null)} /></MenuScroll>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- the panel */

export function AnimationsPanel() {
  const { state, ui } = useAnimations();
  const g = state.global;
  const reduced = typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.getAttribute('data-fx-motion') === 'reduced');
  return (
    <ContextRoot>
      <div className="axp-sa fx-stack">
        <div className="fx-row fx-row--wrap axp-sa__top">
          <Switch label="Status animations" checked={g.on} onChange={(v) => void turn('all', v ? 'on' : 'off')} hint="Every status badge, slots-dialog row and grid row." />
          <Switch label="Live previews" checked={g.preview} onChange={(v) => setGlobal({ preview: v })} hint="Play every preview here; off = still until you tap Preview." />
        </div>
        {reduced && <Note tone="info">Reduced motion is on, so nothing moves: each status keeps its still look. The console's Animations switch (Settings → Appearance) stops them too.</Note>}
        {ui.error && <Note tone="warning">{ui.error}</Note>}
        {state.duplicates.length > 0 && <Note tone="warning">These look the same: {state.duplicates.map(([a, b]) => `${a} and ${b}`).join(', ')}. Give one of each its own animation.</Note>}
        <Container title="Defaults every status follows" icon="sliders" collapsible defaultOpen={false}>
          <p className="axp-sa__hint">A status follows these until it sets its own (its option then shows without "· default").</p>
          <Sections only={(o) => !!o.inherit} />
        </Container>
        {CONTRACT.groups.map((grp) => {
          const rows = state.statuses.filter((r) => r.group === grp.id);
          if (!rows.length) return null;
          return (
            <section key={grp.id} className="axp-sa__group" aria-label={grp.label}>
              <p className="fx-eyebrow">{grp.label}</p>
              {rows.map((r) => <StatusRow key={r.id} row={r} />)}
            </section>
          );
        })}
        <div className="fx-row fx-row--wrap">
          <Button size="sm" icon="undo" onClick={() => void resetAll()} confirm="Put every status and the defaults back on the shipped animations?">Reset every status</Button>
        </div>
      </div>
    </ContextRoot>
  );
}
