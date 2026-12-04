import { Placeholder } from '../shell/Placeholder';
import { useRoute } from '../shell/router';
import type { Screen } from '../shell/screens';

/** The shell view of one screen: the screen with its route param, or a placeholder until its folder exists. */
export function ScreenView({ screen }: { screen: Screen }) {
  const route = useRoute();
  const param = route.id === screen.meta.id ? route.param : undefined;
  const { Component } = screen;
  return Component ? <Component param={param} /> : <Placeholder meta={screen.meta} param={param} />;
}
