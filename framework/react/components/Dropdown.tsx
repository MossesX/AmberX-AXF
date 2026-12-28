/**
 * The framework's drop-down for React (dropdown@1; spec framework/spec/DROPDOWN.md). It is the plain-JavaScript core
 * (`framework/core/dropdown.mjs`, the same one the AmberX desktop draws with) mounted in a React tree, so every web
 * drop-down behaves the same: single or many choices, search in long lists, groups, icons, disabled choices, a None
 * choice, loading and empty states, the list drawn in the page (never a window of its own, never cut off), a sheet on a
 * phone for a long list, keyboard, a tap outside, screen readers and voice.
 *
 *   <Dropdown label="Fruit" value={v} options={[{ value: 'a', label: 'Apple' }]} onChange={setV} />
 *   <Select aria-label="Sort" value={v} onChange={(e) => setV(e.target.value)}><option value="az">A → Z</option></Select>
 *
 * `Select` takes what a native <select> takes (its <option> and <optgroup> children, `onChange(e)` with
 * `e.target.value`), so a <select> moves over by its tag alone. `SelectField` (Forms.tsx) draws a `Dropdown`.
 *
 * With `target` (a console-control@1 address, e.g. `setting:fruit`) the drop-down is a control target: voice, REST and
 * MCP open it and set it (`control.set:<address>:<value>`, the value or what was said). Without one it is still
 * reached through the core's own list (`dropdownAt(id)`).
 */
import { Children, isValidElement, useEffect, useLayoutEffect, useRef, type ReactElement, type ReactNode } from 'react';
import {
  createDropdown, type CreateDropdownOptions, type DropdownHandle, type DropdownOption, type DropdownOptionInput, type DropdownValue,
} from '../../core/dropdown.mjs';
import { useControlTarget } from '../controlTargets';
import { useOptionalRuntime } from '../AxfProvider';

/** The drop-down library's settings (libs/dropdown): how long a list gets a search box, and long lists as a sheet on a phone. */
export const DROPDOWN_SETTING_KEYS = { searchAt: 'axf.dropdown.searchAt', phoneSheet: 'axf.dropdown.phoneSheet' } as const;

export interface DropdownProps {
  options: ReadonlyArray<DropdownOptionInput | string>;
  /** the chosen value; with `multiple`, the chosen values */
  value: DropdownValue;
  onChange: (value: DropdownValue, option: DropdownOption | null) => void;
  multiple?: boolean;
  /** the None choice's words (value ""), shown first */
  none?: string;
  placeholder?: string;
  /** the accessible name (and the sheet's title on a phone) */
  label?: string;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
  disabled?: boolean;
  loading?: boolean;
  /** words when there are no choices */
  empty?: string;
  search?: 'auto' | boolean;
  sheet?: 'auto' | boolean;
  size?: 'sm';
  className?: string;
  /** no fx-input look: `className` styles the field */
  bare?: boolean;
  title?: string;
  kind?: 'select' | 'time' | 'date';
  time?: CreateDropdownOptions['time'];
  min?: string;
  max?: string;
  /** console-control@1 address: voice, REST and MCP open and set it */
  target?: string;
  /** data-axf-command: the command a pick runs, where a host binds one */
  command?: string;
}

function coreOptions(p: DropdownProps, prefs: { searchAt?: number; phoneSheet?: boolean } = {}): Partial<CreateDropdownOptions> {
  return {
    searchAt: prefs.searchAt,
    options: p.options, value: p.value, multiple: p.multiple, none: p.none, placeholder: p.placeholder, label: p.label, id: p.id,
    describedBy: p.describedBy, invalid: p.invalid, required: p.required, disabled: p.disabled, loading: p.loading, empty: p.empty,
    search: p.search ?? 'auto', sheet: p.sheet ?? (prefs.phoneSheet === false ? false : 'auto'), size: p.size, className: p.className, bare: p.bare, title: p.title,
    kind: p.kind ?? 'select', time: p.time, min: p.min, max: p.max, address: p.target, command: p.command,
  };
}

/** The framework's drop-down. */
export function Dropdown(props: DropdownProps) {
  const host = useRef<HTMLSpanElement | null>(null);
  const dd = useRef<DropdownHandle | null>(null);
  const change = useRef(props.onChange);
  change.current = props.onChange;
  const rt = useOptionalRuntime();
  const at = Number(rt?.settings.get(DROPDOWN_SETTING_KEYS.searchAt));
  const prefs = { searchAt: Number.isFinite(at) && at > 0 ? at : undefined, phoneSheet: rt?.settings.get(DROPDOWN_SETTING_KEYS.phoneSheet) !== false };
  useLayoutEffect(() => {
    const d = createDropdown({ ...coreOptions(props, prefs), onChange: (v, o) => change.current(v, o) });
    host.current?.append(d.el);
    dd.current = d;
    return () => { d.destroy(); dd.current = null; };
    // made once; every render after it updates the same field
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => { dd.current?.update(coreOptions(props, prefs)); });
  const ref = useControlTarget(props.target ? {
    address: props.target, kind: 'setting', label: props.label ?? props.target,
    element: () => dd.current?.el ?? null,
    get: () => dd.current?.value(),
    set: (v) => {
      const d = dd.current;
      if (!d) return undefined;
      const r = Array.isArray(v) ? (d.update({ value: v.map(String) }), { value: v }) : d.say(String(v ?? ''));
      if ('error' in r && r.error) throw new Error(r.error);
      return d.value();
    },
    open: () => dd.current?.open(),
    isDisabled: () => Boolean(props.disabled),
  } : null, [props.target]);
  useEffect(() => { ref(dd.current?.el ?? null); });
  return <span className="fx-pick-host" ref={host} />;
}

/* ---------------- Select: a native <select>'s inputs, the framework's drop-down ---------------- */

export interface SelectProps {
  value?: string;
  defaultValue?: string;
  onChange?: (e: { target: { value: string }; currentTarget: { value: string } }) => void;
  children?: ReactNode;
  className?: string;
  disabled?: boolean;
  required?: boolean;
  id?: string;
  title?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  /** console-control@1 address */
  target?: string;
}

const textOf = (n: ReactNode): string => {
  if (n === null || n === undefined || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(textOf).join('');
  if (isValidElement(n)) return textOf((n.props as { children?: ReactNode }).children);
  return '';
};

/** The choices a <select>'s children name: <option value? disabled?> and <optgroup label>, in order. */
export function optionsFromChildren(children: ReactNode, group = ''): DropdownOptionInput[] {
  const out: DropdownOptionInput[] = [];
  Children.forEach(children, (c) => {
    if (!isValidElement(c)) return;
    const el = c as ReactElement<{ value?: unknown; disabled?: boolean; label?: string; children?: ReactNode }>;
    if (el.type === 'option') {
      const label = textOf(el.props.children);
      out.push({ value: el.props.value === undefined ? label : String(el.props.value), label, disabled: Boolean(el.props.disabled), ...(group ? { group } : {}) });
    } else if (el.type === 'optgroup') {
      out.push(...optionsFromChildren(el.props.children, String(el.props.label ?? '')));
    } else if (el.props.children) {
      out.push(...optionsFromChildren(el.props.children, group));
    }
  });
  return out;
}

/** A native <select>'s inputs, drawn as the framework's drop-down (the className styles the field, as before). */
export function Select({ value, defaultValue, onChange, children, className, disabled, required, id, title, target, ...aria }: SelectProps) {
  const options = optionsFromChildren(children);
  const current = value ?? defaultValue ?? options[0]?.value ?? '';
  return (
    <Dropdown
      options={options} value={current} disabled={disabled} required={required} id={id} title={title} target={target}
      label={aria['aria-label'] ?? title} describedBy={aria['aria-describedby']} invalid={aria['aria-invalid'] === true || aria['aria-invalid'] === 'true'}
      className={className} bare={Boolean(className && !/\bfx-input\b/.test(className))} placeholder=""
      onChange={(v) => { const s = String(v); onChange?.({ target: { value: s }, currentTarget: { value: s } }); }}
    />
  );
}
