import type { DialogMap } from './axf/react';
import { VOICE_DIALOG } from './gallery/commands';
import { COMMANDS, type CommandGroup } from './gallery/words';

/** App dialogs opened through the dialog engine (`rt.openDialog(id)`). The shell has none of its own. */

const ORDER: CommandGroup[] = ['Go', 'Gallery', 'Photo or video', 'Album', 'Viewer', 'Upload', 'Select', 'Help'];
const WHERE: Record<CommandGroup, string> = {
  Go: 'Anywhere.',
  Gallery: 'Anywhere.',
  'Photo or video': 'In the viewer, or on a photo’s or video’s own page.',
  Album: 'In an album.',
  Viewer: 'While a photo or video is open full screen.',
  Upload: 'On the upload screen.',
  Select: 'In an album or the library.',
  Help: 'Anywhere.',
};
const spoken = (p: string) => `“${p.replace('*', '…')}”`;

/** What can I say: every command, grouped, with the words that run it (the same list voice matches against). */
function VoiceHelp() {
  return (
    <div className="fx-stack" data-xg-voice-help="">
      <p className="fx-muted">Say any of these. Words in “…” name something: an album, for example “open album Trip”.</p>
      {ORDER.map((g) => {
        const list = COMMANDS.filter((c) => c.group === g);
        if (!list.length) return null;
        return (
          <section key={g} className="fx-stack" aria-label={g}>
            <h3>{g}</h3>
            <p className="fx-muted">{WHERE[g]}</p>
            <ul className="fx-stack">
              {list.map((c) => (
                <li key={c.id}>
                  <strong>{c.label}</strong>{c.owner ? ' (owner)' : ''}: {c.phrases.slice(0, 3).map(spoken).join(', ')}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

export const dialogs: DialogMap = {
  [VOICE_DIALOG]: { title: 'What can I say', icon: 'mic', render: () => <VoiceHelp /> },
};
