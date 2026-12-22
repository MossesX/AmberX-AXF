/**
 * Text-level and table controls (control-registry@1, framework/core/engines/control-registry.mjs): the elements an app
 * or plugin used to write as raw tags (span, p, h1–h4, label, a, hr, table / tr / td). Each renders one engine-styled
 * class from framework/ui/axf.css that reads only --fx-* tokens, so swapping the skin restyles it with no code edits.
 * Kotlin twins: AxfText, AxfHeading, AxfEyebrow, AxfDivider, AxfBadge (axf-ui); Label, Link and Table are deferred gaps
 * (framework/spec/PORTING.md).
 */
import type { ReactNode } from 'react';
import { safeHref } from './Markdown';

export type TextTone = 'muted' | 'accent' | 'success' | 'warning' | 'danger';

export interface TextProps {
  children?: ReactNode;
  /** `span` (inline, the default) or `p` (a paragraph) or `div`. */
  as?: 'span' | 'p' | 'div';
  tone?: TextTone;
  size?: 'xs' | 'sm' | 'md';
  strong?: boolean;
  mono?: boolean;
  /** One line, cut with an ellipsis. */
  truncate?: boolean;
  title?: string;
  className?: string;
}

/** A text span or paragraph: the framework's text element (Kotlin AxfText). */
export function Text({ children, as: Tag = 'span', tone, size, strong, mono, truncate, title, className }: TextProps) {
  const cls = ['fx-text', tone && `is-${tone}`, size && `fx-text--${size}`, strong && 'fx-text--strong', mono && 'fx-text--mono', truncate && 'fx-text--truncate', className]
    .filter(Boolean).join(' ');
  return <Tag className={cls} title={title}>{children}</Tag>;
}

/** A heading, level 1–4 (Kotlin AxfHeading). */
export function Heading({ children, level = 2, className }: { children?: ReactNode; level?: 1 | 2 | 3 | 4; className?: string }) {
  const Tag = (`h${level}`) as 'h1' | 'h2' | 'h3' | 'h4';
  return <Tag className={`fx-heading fx-heading--${level} ${className ?? ''}`}>{children}</Tag>;
}

/** A standalone label (for a control drawn without <Field>, which carries its own). */
export function Label({ children, htmlFor, className }: { children?: ReactNode; htmlFor?: string; className?: string }) {
  return <label className={`fx-label ${className ?? ''}`} htmlFor={htmlFor}>{children}</label>;
}

/** The small all-caps line over a title (Kotlin AxfEyebrow). */
export function Eyebrow({ children, className }: { children?: ReactNode; className?: string }) {
  return <p className={`fx-eyebrow ${className ?? ''}`}>{children}</p>;
}

/** A link to a web or mail address (http, https, mailto only); external ones open in a new tab. In-app actions are Buttons. */
export function Link({ href, children, external, title, className }: { href: string; children?: ReactNode; external?: boolean; title?: string; className?: string }) {
  const safe = safeHref(href);
  if (!safe) return <span className={`fx-text ${className ?? ''}`} title={title}>{children}</span>;
  const ext = external ?? /^https?:/i.test(safe);
  return <a className={`fx-link ${className ?? ''}`} href={safe} title={title} target={ext ? '_blank' : undefined} rel={ext ? 'noopener noreferrer' : undefined}>{children}</a>;
}

/** A divider line, across (default) or down (Kotlin AxfDivider). */
export function Divider({ vertical, className }: { vertical?: boolean; className?: string }) {
  return <hr className={`fx-divider${vertical ? ' fx-divider--v' : ''} ${className ?? ''}`} aria-orientation={vertical ? 'vertical' : undefined} />;
}

/** A small pill with a count or a word (Kotlin AxfBadge). */
export function Badge({ children, title, className }: { children?: ReactNode; title?: string; className?: string }) {
  return <span className={`fx-badge ${className ?? ''}`} title={title}>{children}</span>;
}

/** A table, styled by the grid tokens (component-tokens@1 `grid`). For sorting, paging and editing use lib-datagrid. */
export function Table({ children, matrix, label, className }: { children?: ReactNode; matrix?: boolean; label?: string; className?: string }) {
  return (
    <div className="fx-tablewrap">
      <table className={`fx-table${matrix ? ' fx-table--matrix' : ''} ${className ?? ''}`} aria-label={label}>{children}</table>
    </div>
  );
}

/** A table row; `selected` highlights it, `onClick` makes the whole row tappable. */
export function TableRow({ children, selected, onClick, className }: { children?: ReactNode; selected?: boolean; onClick?: () => void; className?: string }) {
  return (
    <tr className={`${selected ? 'is-selected' : ''} ${className ?? ''}`.trim() || undefined} aria-selected={selected || undefined}
      data-fx-row={onClick ? '' : undefined} onClick={onClick}>{children}</tr>
  );
}

/** A table cell; `head` makes it a header cell. */
export function TableCell({ children, head, colSpan, className }: { children?: ReactNode; head?: boolean; colSpan?: number; className?: string }) {
  const Tag = head ? 'th' : 'td';
  return <Tag className={className} colSpan={colSpan} scope={head ? 'col' : undefined}>{children}</Tag>;
}
