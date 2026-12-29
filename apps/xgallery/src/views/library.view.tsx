/**
 * Library (/library, owner only): every photo and video in the gallery, newest first, with All / Photos / Videos. It is
 * where the owner selects several at once and acts on them together: add them to an album (the album picked from the
 * framework's drop-down) or delete them (asks first). Reached from Albums → Library and from the app menu (Gallery →
 * Library); it has no nav entry of its own.
 *
 * Select mode: press and hold a tile on a phone, the tick box or Shift + click on a computer, or Select on the bar
 * (components/Selection). A tap outside select mode opens the item as before.
 *
 * Layout only below: every colour, size, gap and radius is a theme token; controls are the framework's.
 */
import { useCallback, useMemo, useState } from 'react';
import { Button, TabGroup, type TabDef } from '../axf/react';
import type { Media, MediaFilter } from '../api/media';
import { MediaGrid } from '../components/MediaGrid';
import { SelectionBar, useSelection } from '../components/Selection';
import { navigate } from '../lib/router';

export const path = '/library';
export const title = 'Library';
export const icon = 'grid';
export const ownerOnly = true;

const CSS = `
.xg-library { display: flex; flex-direction: column; gap: var(--fx-dens-gap-lg); padding: var(--fx-dens-gap-lg); min-width: 0; }
.xg-library__head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--fx-dens-gap-sm) var(--fx-dens-gap-md); }
.xg-library__titles { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--fx-dens-gap-xs) var(--fx-dens-gap-md); min-width: 0; }
.xg-library__title { margin: 0; font-family: var(--fx-font-display); font-size: var(--fx-type-scale-2xl); color: var(--fx-text); }
.xg-library__sub { margin: 0; font-size: var(--fx-type-scale-sm); color: var(--fx-muted); }
.xg-library__bar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--fx-dens-gap-sm); }
:where([data-fx-narrow]) .xg-library { padding: var(--fx-dens-gap-sm); gap: var(--fx-dens-gap-md); }
:where([data-fx-narrow]) .xg-library__title { font-size: var(--fx-type-scale-lg); }
`;

export function Component() {
  const [kind, setKind] = useState<MediaFilter>('all');
  const [items, setItems] = useState<Media[]>([]);
  const [reload, setReload] = useState(0);
  const ids = useMemo(() => items.map((m) => m.id), [items]);
  const sel = useSelection(ids);
  const onItems = useCallback((all: Media[]) => setItems(all), []);

  const tabs: TabDef<MediaFilter>[] = [
    { value: 'all', label: 'All' },
    { value: 'photo', label: 'Photos' },
    { value: 'video', label: 'Videos', icon: 'play' },
  ];

  return (
    <div className="xg-library">
      <style>{CSS}</style>
      <header className="xg-library__head">
        <div className="xg-library__titles">
          <h1 className="xg-library__title">Library</h1>
          <p className="xg-library__sub">{sel.active ? 'Tap photos and videos to select them.' : 'Every photo and video, newest first.'}</p>
        </div>
        <div className="xg-library__bar" role="toolbar" aria-label="Library" data-axf-toolbar="xgallery.library">
          <Button size="sm" tone="ghost" icon="arrow-left" onClick={() => navigate('/albums')}>Albums</Button>
          {!sel.active && <Button size="sm" icon="check" disabled={!items.length} onClick={sel.start}>Select</Button>}
          <Button size="sm" tone="primary" icon="upload" onClick={() => navigate('/upload')}>Upload</Button>
        </div>
      </header>

      <SelectionBar sel={sel} onDone={() => setReload((n) => n + 1)} />

      <TabGroup id="xgallery.library.kind" asset="xg-album-kind" label="Show" value={kind} onChange={(k) => { sel.exit(); setKind(k); }} tabs={tabs} />

      <MediaGrid
        kind={kind}
        reloadKey={reload}
        onItems={onItems}
        selection={sel}
        emptyLabel={kind === 'photo' ? 'No photos yet. Upload adds some.' : kind === 'video' ? 'No videos yet. Upload adds some.' : 'Nothing here yet. Upload adds photos and videos.'}
      />
    </div>
  );
}
