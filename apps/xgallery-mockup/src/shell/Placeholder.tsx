import { Container, Note } from '../axf/react';
import type { ScreenMeta } from './screens';

/** Shown on a planned route whose screen folder isn't there yet. */
export function Placeholder({ meta, param }: { meta: ScreenMeta; param?: string }) {
  return (
    <div className="xg-placeholder">
      <Container title={param ? `${meta.title}: ${param}` : meta.title}>
        <Note tone="info" icon="info">This screen isn’t built yet.</Note>
      </Container>
    </div>
  );
}
