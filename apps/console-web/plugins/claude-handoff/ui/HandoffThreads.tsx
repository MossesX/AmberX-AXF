/**
 * The hand-written threads editor (Handoff Session → Threads to recreate).
 *
 * Threads only a person knows about (a claude.ai chat, something waiting on a decision) can't be found from git or
 * GitHub, so they are listed here: a title and the first message a new thread on the other account starts with. The
 * Handoff Session prompt puts each one under "Threads to recreate", after the unfinished changes and the open PRs.
 *
 * Self-contained: its own calls to the plugin's `threads` routes (list, add, edit, remove, reorder) and its own
 * layout-only stylesheet. `onChange` hears the list after every change.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Chip, Note, TextField } from '@console/axf/react';
import { pluginApi } from '@console/plugins';
import './handoff-threads.css';

export interface HandoffThread { id: string; title: string; firstMessage: string }
interface Limits { title: number; firstMessage: number; entries: number }
interface ThreadsDoc { entries: HandoffThread[]; limits?: Limits }

const api = pluginApi('claude-handoff', 'The Claude handoff plugin');
const LIMITS: Limits = { title: 120, firstMessage: 4000, entries: 100 };
const MESSAGE_HINT = 'What the thread is, its branch or PR, where it stopped and what to do next. Left empty, a short one is written from the title. Reading the rules and _claude/THREADS.md first is added by itself.';

/** Moves the entry at `from` to `to`; the same list when either is out of range. */
export function moved<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

export function HandoffThreads({ onChange }: { onChange?: (entries: HandoffThread[]) => void }) {
  const [entries, setEntries] = useState<HandoffThread[] | null>(null);
  const [limits, setLimits] = useState<Limits>(LIMITS);
  const [drafts, setDrafts] = useState<Record<string, Partial<HandoffThread>>>({});
  const [fresh, setFresh] = useState({ title: '', firstMessage: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const took = useCallback((doc: ThreadsDoc) => {
    setEntries(doc.entries);
    if (doc.limits) setLimits(doc.limits);
    setErr('');
    onChange?.(doc.entries);
  }, [onChange]);

  useEffect(() => { api.call<ThreadsDoc>('threads').then(took, (e: Error) => setErr(e.message)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (work: () => Promise<ThreadsDoc>, after?: () => void) => {
    setBusy(true);
    try { took(await work()); after?.(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const draft = (e: HandoffThread): HandoffThread => ({ ...e, ...drafts[e.id] });
  const edit = (id: string, p: Partial<HandoffThread>) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...p } }));
  const forget = (id: string) => setDrafts(({ [id]: _gone, ...rest }) => rest);
  const changed = (e: HandoffThread) => { const d = draft(e); return d.title !== e.title || d.firstMessage !== e.firstMessage; };
  const tooLong = (t: { title: string; firstMessage: string }) => (t.title.trim().length > limits.title ? `At most ${limits.title} characters` : '');
  const messageTooLong = (t: { firstMessage: string }) => (t.firstMessage.length > limits.firstMessage ? `At most ${limits.firstMessage} characters` : '');

  const add = () => run(() => api.post<ThreadsDoc>('threads', { title: fresh.title, firstMessage: fresh.firstMessage }), () => setFresh({ title: '', firstMessage: '' }));
  const save = (e: HandoffThread) => { const d = draft(e); return run(() => api.put<ThreadsDoc>(`threads/${e.id}`, { title: d.title, firstMessage: d.firstMessage }), () => forget(e.id)); };
  const remove = (e: HandoffThread) => run(() => api.del<ThreadsDoc>(`threads/${e.id}`), () => forget(e.id));
  const move = (from: number, to: number) => {
    if (!entries) return undefined;
    const next = moved(entries, from, to);
    if (next === entries) return undefined;
    setEntries(next); // shown at once; the saved order answers
    return run(() => api.post<ThreadsDoc>('threads/order', { ids: next.map((x) => x.id) }));
  };

  if (!entries) return err ? <Note tone="danger">{err}</Note> : <p className="axp-claude-handoff-threads__meta">Reading the threads list…</p>;
  const full = entries.length >= limits.entries;
  const canAdd = !!fresh.title.trim() && !tooLong(fresh) && !messageTooLong(fresh) && !full && !busy;

  return (
    <section className="axp-claude-handoff-threads" aria-label="Hand-written threads to recreate">
      <div className="axp-claude-handoff-threads__head">
        <Chip tone={entries.length ? 'accent' : undefined}>{entries.length} hand-written thread{entries.length === 1 ? '' : 's'}</Chip>
        <span className="axp-claude-handoff-threads__meta">Unfinished changes and open pull requests are added by themselves. List here what only a thread knows.</span>
      </div>
      {err && <Note tone="danger">{err}</Note>}

      {entries.length > 0 && (
        <ol className="axp-claude-handoff-threads__list">
          {entries.map((e, i) => {
            const d = draft(e);
            const bad = !d.title.trim() || !!tooLong(d) || !!messageTooLong(d);
            return (
              <li key={e.id} className="axp-claude-handoff-threads__entry" data-thread={e.id}>
                <details className="axp-claude-handoff-threads__item">
                  <summary>
                    <span className="axp-claude-handoff-threads__n">{i + 1}.</span>
                    <span className="axp-claude-handoff-threads__title">{e.title}</span>
                    {changed(e) && <Chip tone="warning">not saved</Chip>}
                    {!e.firstMessage && <Chip>no first message</Chip>}
                  </summary>
                  <div className="axp-claude-handoff-threads__fields">
                    <TextField label="Title" value={d.title} error={d.title.trim() ? tooLong(d) : 'A thread needs a title'} onChange={(v) => edit(e.id, { title: v })} required />
                    <TextField label="First message" hint={MESSAGE_HINT} value={d.firstMessage} error={messageTooLong(d)} onChange={(v) => edit(e.id, { firstMessage: v })} rows={5} />
                  </div>
                  <div className="axp-claude-handoff-threads__actions" role="toolbar" aria-label={`Thread ${i + 1}: ${e.title}`}>
                    <Button tone="primary" icon="save" disabled={busy || bad || !changed(e)} onClick={() => void save(e)}>Save</Button>
                    {changed(e) && <Button tone="ghost" icon="undo" disabled={busy} onClick={() => forget(e.id)}>Undo edits</Button>}
                    <Button tone="ghost" icon="chevron-up" disabled={busy || i === 0} onClick={() => void move(i, i - 1)}>Move up</Button>
                    <Button tone="ghost" icon="chevron-down" disabled={busy || i === entries.length - 1} onClick={() => void move(i, i + 1)}>Move down</Button>
                    <Button tone="danger" icon="trash" disabled={busy} confirm={`Remove "${e.title}" from the threads list?`} onClick={() => void remove(e)}>Remove</Button>
                  </div>
                </details>
              </li>
            );
          })}
        </ol>
      )}

      <details className="axp-claude-handoff-threads__item" open={entries.length === 0}>
        <summary>Add a thread</summary>
        <div className="axp-claude-handoff-threads__fields">
          <TextField label="Title" value={fresh.title} placeholder="Voice notes: mic switch" error={tooLong(fresh)} onChange={(v) => setFresh({ ...fresh, title: v })} />
          <TextField label="First message" hint={MESSAGE_HINT} value={fresh.firstMessage} placeholder="PR #51 is ready. The mic switch waits on a model pick: check the branch, tell me where it stands." error={messageTooLong(fresh)} onChange={(v) => setFresh({ ...fresh, firstMessage: v })} rows={4} />
        </div>
        <div className="axp-claude-handoff-threads__actions" role="toolbar" aria-label="Add a thread">
          <Button tone="primary" icon="plus" disabled={!canAdd} onClick={() => void add()}>Add thread</Button>
          {full && <span className="axp-claude-handoff-threads__meta">The list is full ({limits.entries} threads): remove one first.</span>}
        </div>
      </details>
    </section>
  );
}
