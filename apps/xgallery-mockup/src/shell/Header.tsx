import type { ComponentType } from 'react';
import { Switch, useAxfState, useRuntime } from '../axf/react';
import { DEFAULT_ROUTE } from './screens';
import { href } from './router';
import { modeOf, setMode } from './theme';

/** The brand mark lives in src/look/Logo.tsx (found by path, so the shell builds before the look is there). */
const logoModules = import.meta.glob<{ Logo?: ComponentType; default?: ComponentType }>('../look/Logo.tsx', { eager: true });
const Logo: ComponentType | undefined = Object.values(logoModules).map((m) => m.Logo ?? m.default).find(Boolean);

/** The bar above every screen: the logo (home link) and the light / dark switch. */
export function Header() {
  const rt = useRuntime();
  const state = useAxfState();
  const mode = modeOf(rt, state.active['color-theme']);
  return (
    <header className="xg-header">
      <a className="xg-header__brand" href={href(DEFAULT_ROUTE)} aria-label={`${rt.manifest.app.name}: home`}>
        {Logo ? <Logo /> : <span className="xg-header__name">X Gallery</span>}
      </a>
      <div className="xg-header__tools" role="toolbar" aria-label="Appearance">
        <Switch
          label="Dark mode"
          hideLabel
          text={mode === 'dark' ? 'Dark' : 'Light'}
          checked={mode === 'dark'}
          onChange={(dark) => setMode(rt, dark ? 'dark' : 'light')}
          title="Switch between the dark and light look"
        />
      </div>
    </header>
  );
}
