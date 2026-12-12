/**
 * The Passes dialog's right-click / long-press menu: only what can be done to the row under the pointer (a rule, a
 * console veto pass, an axHub pass). The dialog takes the menu over inside its own body (`data-fx-ctx-ignore`, so the
 * console's menu with its app-wide items never opens here); on empty space nothing opens. Every item is a registered
 * action (state.ts), so each is also a console-control@1 function.
 *
 * A row says what it is with `data-axp-passes-dialog-row="rule|<service>|<n>|<off 0/1>|<last 0/1>"`, `veto|<scope>` or
 * `hub|<id>|<revocable 0/1>` (n from 1).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { MenuItem } from '@console/axf/core';
import { MenuList, MenuScroll, useMenuFit, useRuntime } from '@console/axf/react';
import { rowMenu } from './core';

const ROW = '[data-axp-passes-dialog-row]';

export function ContextRoot({ children, className }: { children: ReactNode; className?: string }) {
  const rt = useRuntime();
  const [open, setOpen] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const press = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean } | null>(null);
  useMenuFit(box, 'point', () => open && { left: open.x, right: open.x, top: open.y, bottom: open.y }, {}, [open]);

  const show = (el: Element, x: number, y: number) => {
    const row = el.closest(ROW)?.getAttribute('data-axp-passes-dialog-row') ?? '';
    const items = (row ? rowMenu(row) : []) as MenuItem[];
    setOpen(items.length ? { x, y, items } : null);
    return items.length > 0;
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    const gone = () => setOpen(null);
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', gone);
    window.addEventListener('resize', gone);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key); window.removeEventListener('blur', gone); window.removeEventListener('resize', gone); };
  }, [open]);

  return (
    <div className={className} data-fx-ctx-ignore=""
      onContextMenu={(e) => {
        if (press.current?.fired) { e.preventDefault(); return; }
        const el = e.target as Element;
        // a text box keeps the browser's own menu (copy, paste) when it is not on a row
        if (show(el, e.clientX, e.clientY) || !el.closest('input, textarea, [contenteditable="true"]')) e.preventDefault();
      }}
      onPointerDown={(e) => {
        if (e.pointerType !== 'touch') return;
        const el = e.target as Element, x = e.clientX, y = e.clientY;
        if (!el.closest(ROW) || el.closest('input, textarea, select, button')) return;
        if (press.current) clearTimeout(press.current.t);
        press.current = { x, y, fired: false, t: setTimeout(() => { if (press.current) press.current.fired = show(el, x, y); }, rt.behavior().interaction.longPressMs) };
      }}
      onPointerMove={(e) => { const p = press.current; if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > Math.max(6, rt.behavior().interaction.dragThreshold)) { clearTimeout(p.t); press.current = null; } }}
      onPointerUp={() => { const p = press.current; if (p && !p.fired) { clearTimeout(p.t); press.current = null; } }}
      onPointerCancel={() => { if (press.current) clearTimeout(press.current.t); press.current = null; }}
      onClickCapture={(e) => { if (press.current?.fired) { e.preventDefault(); e.stopPropagation(); press.current = null; } }}>
      {children}
      {open && (
        <div ref={box} className="fx-ctx fx-popover axp-passes-dialog__ctx" style={{ left: open.x, top: open.y }} role="presentation" onContextMenu={(e) => e.preventDefault()}>
          <MenuScroll box={box}><MenuList items={open.items} onDone={() => setOpen(null)} /></MenuScroll>
        </div>
      )}
    </div>
  );
}
