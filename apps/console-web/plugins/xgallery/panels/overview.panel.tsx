/**
 * X Gallery → Overview: is the app up, whether the console is signed in as the owner, where it lives (a link into
 * the app) and what it holds (media, albums, posts, comments).
 * Reads GET /api/plugins/xgallery/status; the page's Refresh asks again past the server's short cache.
 */
import { useCallback, useEffect, useState } from 'react';
import { Chip, Container, Note } from '@console/axf/react';
import { getStatus, usePage, useXGallerySettings, type Count, type XGalleryPanel, type XGalleryStatus } from '../web/api';

const COUNTS: { key: keyof XGalleryStatus['counts']; label: string }[] = [
  { key: 'media', label: 'Photos and videos' },
  { key: 'albums', label: 'Albums' },
  { key: 'posts', label: 'Posts' },
  { key: 'comments', label: 'Comments' },
];

const countText = (c: Count | undefined): string => (!c || !c.ok || c.n === null ? '–' : `${c.n.toLocaleString()}${c.more ? '+' : ''}`);

/** What is wrong, in one plain sentence; empty when nothing is. */
function problem(s: XGalleryStatus): { tone: 'danger' | 'warning'; text: string } | null {
  if (!s.urlOk) return { tone: 'danger', text: 'The console\'s address for X Gallery is not one it may call. Set XGALLERY_URL on the console to the app\'s https address.' };
  if (!s.up) return { tone: 'danger', text: s.health.status ? `X Gallery is not working: it answered ${s.health.status}.` : 'X Gallery is down: it did not answer.' };
  const missing = [!s.health.data && 'its data store', !s.health.secret && 'its signing secret', !s.health.web && 'its built web app'].filter(Boolean);
  if (missing.length) return { tone: 'danger', text: `X Gallery is running but is missing ${missing.join(', ')}.` };
  if (!s.tokenSet) return { tone: 'warning', text: 'The console has no owner service token (XGALLERY_SERVICE_TOKEN), so it only sees what visitors see.' };
  if (s.owner === false) return { tone: 'warning', text: 'X Gallery does not accept the console\'s owner service token, so the console only sees what visitors see.' };
  return null;
}

function Overview() {
  const settings = useXGallerySettings();
  const { refresh } = usePage();
  const [status, setStatus] = useState<XGalleryStatus | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback((fresh: boolean) => {
    setLoading(true);
    return getStatus(fresh).then((s) => { setStatus(s); setError(''); }, (e: unknown) => setError(e instanceof Error ? e.message : 'The status could not be read.')).finally(() => setLoading(false));
  }, []);
  useEffect(() => { void load(refresh > 0); }, [load, refresh]);

  const wrong = status ? problem(status) : null;
  return (
    <>
      <Container title="Status" icon="monitor">
        <div className="fx-stack fx-stack--sm">
          {error && <Note tone="danger">{error}</Note>}
          {status && (
            <div className="fx-row fx-row--tight fx-row--wrap">
              <Chip tone={status.up ? 'success' : 'danger'}>{status.up ? 'Up' : 'Down'}</Chip>
              {status.up && <Chip tone={status.owner ? 'success' : 'warning'}>{status.owner ? 'Signed in as owner' : 'Visitor view only'}</Chip>}
            </div>
          )}
          {wrong && <Note tone={wrong.tone}>{wrong.text}</Note>}
          {status && !status.restartReady && <p className="fx-muted">Restart is off: the console needs XGALLERY_COOLIFY_UUID, COOLIFY_URL and COOLIFY_TOKEN.</p>}
          {status && (
            <dl className="axp-xgallery__facts">
              <dt>Public address</dt><dd><a href={settings.appUrl} target="_blank" rel="noreferrer noopener">{settings.appUrl}</a></dd>
              <dt>Console reads from</dt><dd>{status.url}</dd>
              <dt>Upload limit</dt><dd>{Math.min(settings.uploadCapMb, Math.floor(status.uploadMaxBytes / (1024 * 1024)))} MB</dd>
              <dt>Checked</dt><dd>{new Date(status.at).toLocaleTimeString()}</dd>
            </dl>
          )}
          {loading && <p className="fx-muted" role="status">Checking…</p>}
        </div>
      </Container>
      <Container title="In the gallery" icon="grid">
        <div className="axp-xgallery__counts">
          {COUNTS.map((c) => (
            <div className="axp-xgallery__count" key={c.key}>
              <span className="axp-xgallery__count-n">{countText(status?.counts[c.key])}</span>
              <span className="axp-xgallery__count-label">{c.label}</span>
            </div>
          ))}
        </div>
      </Container>
    </>
  );
}

export const panel: XGalleryPanel = { id: 'overview', label: 'Overview', icon: 'home', order: 0, render: () => <Overview /> };
