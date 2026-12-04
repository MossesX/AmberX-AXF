import './look.css';

/**
 * The AmberX logo from the logo pack (framework/assets/logo-mark/amberx.json and amberx-lockup.json), drawn inline so
 * every colour comes from theme tokens: the gem in the brand colours, the X cut in the page background and the name in
 * the text colour. A light or dark theme changes those tokens, so the logo follows light/dark with no extra logic.
 * Static copies for use outside React live in public/logos/.
 */
export interface LogoProps {
  variant?: 'mark' | 'full';
  /** Accessible name; defaults to "AmberX". */
  label?: string;
}

function Gem() {
  return (
    <svg className="xg-logo__mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path className="xg-logo__gem" d="M12 2.5 20.2 7.2 V16.8 L12 21.5 3.8 16.8 V7.2 Z" />
      <path className="xg-logo__facet" d="M12 2.5 20.2 7.2 12 12 3.8 7.2 Z" />
      <path className="xg-logo__cut" d="M8.2 8.6 15.8 15.4 M15.8 8.6 8.2 15.4" />
    </svg>
  );
}

export function Logo({ variant = 'mark', label = 'AmberX' }: LogoProps) {
  return (
    <span className={`xg-logo xg-logo--${variant}`} role="img" aria-label={label}>
      <Gem />
      {variant === 'full' && <span className="xg-logo__name" aria-hidden="true">AmberX</span>}
    </span>
  );
}

export default Logo;
