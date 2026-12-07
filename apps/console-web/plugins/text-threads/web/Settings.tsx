/** Settings → Plugins → Text Threads: the service address and the name of the environment variable with its token. */
import { useEffect, useState } from 'react';
import { Button, Note, TextField, useRuntime } from '@console/axf/react';
import { api, type Settings } from './api';

export function TextThreadsSettings() {
  const rt = useRuntime();
  const [cur, setCur] = useState<Settings | null>(null);
  const [url, setUrl] = useState('');
  const [env, setEnv] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const take = (s: Settings) => { setCur(s); setUrl(s.serviceUrl ?? ''); setEnv(s.tokenEnv ?? ''); };
  useEffect(() => { api.settings().then(take, (e: unknown) => setError(e instanceof Error ? e.message : String(e))); }, []);
  const save = async () => {
    setBusy(true);
    try { take(await api.saveSettings({ serviceUrl: url.trim(), tokenEnv: env.trim() })); rt.toast('Text Threads settings saved.', 'success'); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  if (error && !cur) return <Note tone="danger">{error}</Note>;
  if (!cur) return <p className="fx-muted">Reading the settings…</p>;
  return (
    <div className="axp-text-threads__panel">
      <TextField label="Service address" type="url" value={url} onChange={setUrl} placeholder={cur.defaults?.serviceUrl} hint="Where the Text Threads site runs; Open on a thread goes there too." />
      <TextField label="Token variable" mono value={env} onChange={setEnv} placeholder={cur.defaults?.tokenEnv} hint="The environment variable with the service token (AXF_TEXT_THREADS_… or TT_…). The token itself is never shown." />
      {cur.tokenSet ? <Note tone="success">The token variable is set.</Note> : <Note tone="warning">The token variable is not set in the console's environment: the lists stay empty until it is.</Note>}
      {error && <Note tone="danger">{error}</Note>}
      <div className="axp-text-threads__row"><Button tone="primary" icon="save" busy={busy} disabled={busy} onClick={() => void save()}>Save Text Threads settings</Button></div>
    </div>
  );
}
