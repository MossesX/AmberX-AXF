/**
 * James's backups, from Brett's console (server/backup.py; Brett, Dec 20 2026: "no encryption"). Every night at 03:30
 * UTC the VPS backs up James's hub (his hub's data and projects, his pages' data) as a plain .tar.gz, not encrypted.
 * Brett sees them here, backs up now, and restores one when James's container breaks: the VPS first backs up what is
 * there now, stops his two containers, puts the backup back and starts them again, within a minute of the tap.
 *
 * Framework controls and engine classes only (Button, Chip, Container, Note; fx-row, fx-stack, fx-table).
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Chip, Container, Note, useRuntime } from '@console/axf/react';
import { LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';
import { formatBytes } from './hubFiles';

const FOLDER = 'hub-landing';
const TITLE = "James's backups";
const api = pluginApi(FOLDER, 'The landing page', { tokenHome: 'Home → Console token' });
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export interface Backup { name: string; kind: 'nightly' | 'manual' | 'before-restore'; at: string; size: number }
export interface BackupStatus {
  configured: boolean; reachable: boolean; encrypted: false; error?: string;
  backups?: Backup[]; pending?: { backup: boolean; restore: string | null }; log?: string[]; nightly?: string;
}

export const backupApi = {
  status: () => api.call<BackupStatus>('james/backups'),
  run: () => api.post<BackupStatus>('james/backups/run', {}),
  restore: (name: string) => api.post<BackupStatus>('james/backups/restore', { name, confirm: name }),
};

const KIND_LABEL: Record<Backup['kind'], string> = { nightly: 'Nightly', manual: 'Manual', 'before-restore': 'Before a restore' };
const when = (at: string) => at.replace('T', ' ').replace('Z', '');

export function BackupsPanel() {
  const rt = useRuntime();
  const [st, setSt] = useState<BackupStatus | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try { setSt(await backupApi.status()); setProblem(''); } catch (e) { setProblem(say(e, "James's backups couldn't be read.")); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (what: string, run: () => Promise<BackupStatus>, done: string) => {
    setBusy(what);
    try { const r = await run(); setSt((s) => ({ ...(s ?? r), ...r, configured: true, reachable: true })); rt.toast(done, 'success', TITLE); }
    catch (e) { rt.toast(say(e, 'That didn\'t go through.'), 'danger', TITLE); }
    setBusy('');
  };
  if (problem && !st) return <Note tone="danger">{problem}</Note>;
  if (!st) return <LoadingSkeleton rows={2} label="Loading James's backups" />;
  const live = st.configured && st.reachable && !st.error;
  const queued = st.pending?.backup || !!st.pending?.restore;
  return (
    <div className="fx-stack" data-axf-target="panel:hub-landing.backups">
      <Note>Every night at {st.nightly ?? '03:30 UTC'} the VPS backs up James's hub (his accounts, files, galleries and pages) as a plain archive, not encrypted. Restore one here if his container breaks; what is there now is backed up first.</Note>
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Button size="sm" tone="primary" icon="download" id="hub-landing-backup-now" disabled={!live || !!st.pending?.backup} busy={busy === 'run'} onClick={() => void act('run', backupApi.run, 'Backup asked for: the VPS takes it within a minute.')}>Back up now</Button>
        <Button size="sm" icon="refresh" id="hub-landing-backups-refresh" onClick={() => void load()}>Refresh</Button>
      </div>
      {!live && <Note tone={st.configured ? 'danger' : 'info'}>{st.error ?? "James's backups didn't answer."}</Note>}
      {live && queued && <Note tone="warning">{st.pending?.restore ? `Restoring ${st.pending.restore} within a minute: James's hub stops briefly.` : 'A backup is waiting: the VPS takes it within a minute.'}</Note>}
      {live && (
        <Container title="Backups" icon="layers">
          {(st.backups ?? []).length === 0 ? <Note>No backups yet. The first nightly one comes at {st.nightly ?? '03:30 UTC'}, or back up now.</Note> : (
            <table className="fx-table" aria-label="James's backups">
              <thead><tr><th>When (UTC)</th><th>Kind</th><th>Size</th><th /></tr></thead>
              <tbody>
                {(st.backups ?? []).map((b) => (
                  <tr key={b.name}>
                    <td title={b.name}>{when(b.at)}</td>
                    <td><Chip tone={b.kind === "nightly" ? "accent" : undefined}>{KIND_LABEL[b.kind]}</Chip></td>
                    <td>{formatBytes(b.size)}</td>
                    <td>
                      <Button size="sm" tone="danger" icon="undo" id={`hub-landing-backup-restore-${b.name}`} disabled={queued} busy={busy === b.name}
                        confirm={`Restore James's hub to ${when(b.at)} UTC? His hub stops for a minute and what it holds now is replaced (it is backed up first).`}
                        onClick={() => void act(b.name, () => backupApi.restore(b.name), `Restore of ${when(b.at)} asked for: the VPS does it within a minute.`)}>Restore</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Container>
      )}
      {live && (st.log ?? []).length > 0 && (
        <Container title="What the VPS did" icon="list">
          <ul className="fx-stack fx-small" aria-label="Backup log">{(st.log ?? []).slice(0, 10).map((l, i) => <li key={`${i}-${l}`}>{l}</li>)}</ul>
        </Container>
      )}
    </div>
  );
}
