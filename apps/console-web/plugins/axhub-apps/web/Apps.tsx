/**
 * Apps — every app CI has built, from the console's own copy of the app catalog (apps.json + the APKs), the app built
 * last first, each with its version, build number and build time. Download asks the console for a short-lived address
 * of that APK and goes to it, so the phone downloads the file from the console itself and opening it installs the app.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Chip, Container, Note, useRuntime } from '@console/axf/react';
import { formatSize, formatWhen, shortSha } from '@console/axf/libs/hub';
import { isLoading, refresh, snapshot, startDownload, subscribe, type AppBuild, type CatalogApp } from './catalog';

const builtOn = (iso: string | null): string => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'build time unknown';
};

function BuildRow({ app, b, latest }: { app: CatalogApp; b: AppBuild; latest?: boolean }) {
  const rt = useRuntime();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    const why = await startDownload(app.project, b.file);
    setBusy(false);
    if (why) rt.toast(`${app.name} didn't download: ${why}`, 'danger', 'Apps');
    else rt.toast(`${app.name} ${b.version} is downloading. Open it when it finishes to install it.`, 'success', 'Apps');
  };
  return (
    <div className="fx-row fx-row--wrap">
      <Button tone={latest ? 'primary' : 'ghost'} icon="download" busy={busy} onClick={() => void download()}>Download</Button>
      <span>
        Version {b.version} · build {b.build ?? 'unknown'}
      </span>
      <span className="fx-muted">
        Built {builtOn(b.builtAt)}{b.builtAt ? ` (${formatWhen(b.builtAt)})` : ''}{b.size !== null ? ` · ${formatSize(b.size)}` : ''}
      </span>
      {shortSha(b.sha256) && <span className="fx-mono fx-muted">{shortSha(b.sha256)}</span>}
    </div>
  );
}

export function Apps() {
  const cat = useSyncExternalStore(subscribe, snapshot);
  const loading = useSyncExternalStore(subscribe, isLoading);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { void refresh(); }, []);

  return (
    <div className="fx-stack fx-stack--lg">
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Built by CI</p>
          <h1>Apps</h1>
          <p className="fx-muted">
            Every app the framework's CI has built, newest first. Download one, then open the finished download to install it.
            {cat?.updatedAt ? ` Catalog updated ${formatWhen(cat.updatedAt)}.` : ''}
          </p>
        </div>
        <div className="fx-row fx-row--wrap">
          <Button icon="refresh" busy={loading} onClick={() => void refresh()}>Refresh</Button>
        </div>
      </header>

      {loading && !cat && <Container title="Reading the catalog" icon="clock"><p className="fx-muted">One moment.</p></Container>}

      {cat?.status === 'signed-out' && <Note tone="warning" icon="shield">The console didn't let this browser read the catalog. Sign in to the console, then press Refresh.</Note>}
      {cat?.status === 'unreachable' && <Note tone="danger" icon="alert">The catalog couldn't be read. {cat.error}</Note>}
      {cat?.status === 'off' && <Note tone="warning" icon="alert">This console keeps no app catalog (its shared data folder isn't mounted).</Note>}

      {cat?.status === 'ok' && cat.apps.length === 0 && (
        <Container title="No apps yet" icon="package">
          <p className="fx-muted">They appear here after the next successful build.</p>
        </Container>
      )}

      {cat?.apps.map((a) => (
        <Container key={a.project} title={a.name} icon="package" actions={<Chip>{a.platform}</Chip>}>
          <div className="fx-stack">
            <BuildRow app={a} b={a.latest} latest />
            {a.earlier.length > 0 && (
              <>
                <div className="fx-row fx-row--wrap">
                  <Button icon={open === a.project ? 'minus' : 'plus'} onClick={() => setOpen(open === a.project ? null : a.project)}>Earlier builds</Button>
                  <Chip>{a.earlier.length}</Chip>
                </div>
                {open === a.project && a.earlier.map((b) => <BuildRow key={b.file} app={a} b={b} />)}
              </>
            )}
          </div>
        </Container>
      ))}
    </div>
  );
}
