/**
 * What an account's limit means, shown the same way in Accounts and Job routing (build
 * saved-claude-logins-never-end-up-on-a-spent-refr, Nov 9 2026, Brett: "The refresh token fail is different than the no
 * credits fail ... its status needs to be listed in the orchestrator and in the Claude settings").
 *
 * Kinds from deploy/claude-workers.mjs (worker-state.json limits):
 *   refresh  the saved refresh token is spent: out until the account is signed in again (no date)
 *   usage    a usage window or out of credits: out until the date its message gave
 *   auth     another login failure: tried again shortly
 * `then` = out of credits until a date, with a spent sign-in behind it: no sign-in before that date.
 */
import { Chip } from '@console/axf/react';

export interface Limited { until: string; kind: string; reason: string; then?: string }

const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const credits = (l: Limited) => /credit/i.test(l.reason);

/** The chip's words and tone. */
export function limitChip(l: Limited): { text: string; tone: 'warning' | 'danger'; title: string } {
  if (l.then) return { text: `Out of credits until ${when(l.until)}`, tone: 'warning', title: `${l.reason}. Signing in before then can't bring it back.` };
  if (l.kind === 'refresh') return { text: 'Sign-in expired', tone: 'danger', title: 'A build failed on a spent refresh token. Builds skip this account until it is signed in again.' };
  if (l.kind === 'auth') return { text: `Login failed · retry ${when(l.until)}`, tone: 'warning', title: l.reason };
  return { text: `${credits(l) ? 'Out of credits' : 'Out'} until ${when(l.until)}`, tone: 'warning', title: l.reason };
}

/** No sign-in while the account is out of credits until a date: it can't help before then. */
export function signinWaits(l: Limited | null | undefined): string {
  if (!l) return '';
  if (l.then || (l.kind === 'usage' && credits(l))) return `Out of credits until ${when(l.until)}: sign in after that`;
  return '';
}

export function LimitChip({ l }: { l: Limited }) {
  const c = limitChip(l);
  return <span title={c.title}><Chip tone={c.tone}>{c.text}</Chip></span>;
}
