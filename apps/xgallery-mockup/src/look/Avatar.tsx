import { useState } from 'react';
import './look.css';

/**
 * Avatar in the old AmberX demo's style: a round portrait over a tinted gradient with a drawn silhouette underneath
 * (the silhouette shows while the photo loads or if it fails). `ring` draws the accent ring the demo used for the
 * signed-in user; `live` swaps it for the live ring with a glow.
 *
 * `who: 'brett'` is Brett's own avatar. Any other string picks a stable avatar from the anonymous set: the same name
 * always gets the same face (same hash as the old demo's av()).
 */
export type AvatarSize = 'sm' | 'md' | 'lg';

export interface AvatarProps {
  who: 'brett' | string;
  size?: AvatarSize;
  live?: boolean;
  /** Accent ring (the old demo drew it on the signed-in user). Defaults to on for Brett. */
  ring?: boolean;
  /** Accessible name; defaults to `who`. Pass '' for a decorative avatar next to a visible name. */
  label?: string;
}

export const ANON_AVATAR_COUNT = 12;

const base = (): string => {
  const b = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return b.endsWith('/') ? b : `${b}/`;
};

/** Stable index into the anonymous set for any name. */
export function anonIndex(who: string): number {
  let h = 7;
  for (const ch of who) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 2147483647;
  return h % ANON_AVATAR_COUNT;
}

export function avatarSrc(who: string): string {
  if (who.toLowerCase() === 'brett') return `${base()}avatars/brett.jpg`;
  return `${base()}avatars/anon-${String(anonIndex(who) + 1).padStart(2, '0')}.jpg`;
}

export function Avatar({ who, size = 'md', live = false, ring, label }: AvatarProps) {
  const [failed, setFailed] = useState(false);
  const isBrett = who.toLowerCase() === 'brett';
  const showRing = ring ?? isBrett;
  const name = label ?? (isBrett ? 'Brett' : who);
  const tone = anonIndex(who) % 3;
  const cls = [
    'xg-avatar',
    `xg-avatar--${size}`,
    `xg-avatar--tone-${tone}`,
    showRing && !live ? 'is-ring' : '',
    live ? 'is-live' : '',
  ].filter(Boolean).join(' ');

  return (
    <span className={cls} role={name ? 'img' : undefined} aria-label={name ? (live ? `${name}, live` : name) : undefined} aria-hidden={name ? undefined : true}>
      <svg className="xg-avatar__figure" viewBox="0 0 40 40" aria-hidden="true">
        <circle cx="20" cy="14.5" r="7.6" />
        <path d="M5.5 40 Q5.5 25.5 20 25.5 Q34.5 25.5 34.5 40 Z" />
      </svg>
      {!failed && (
        <img className="xg-avatar__photo" src={avatarSrc(who)} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />
      )}
    </span>
  );
}

export default Avatar;
