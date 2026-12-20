// @ts-nocheck: a Node test, not part of the console's build
/*
 * James's right-click menu, spot by spot (test.py runs this with tsx): a fake page is built the way the real pages draw
 * (the same console-control addresses and framework button ids), each kind of spot is "clicked", and the menu that
 * comes up is printed as JSON for test.py to check. Also: the same clicks with a plugin switched off.
 */
import { readFileSync } from 'node:fs';
import { menuForSpot, spotAt, type SpotItem, type SpotNode } from './web/jamesSpots.ts';

interface Fake extends SpotNode { children: Fake[]; parentElement: Fake | null }
function el(tagName: string, attrs: Record<string, string> = {}, kids: (Fake | string)[] = []): Fake {
  const n: Fake = {
    tagName: tagName.toUpperCase(), id: attrs.id ?? '', children: [], parentElement: null,
    getAttribute: (a) => (a in attrs ? attrs[a]! : null),
    get textContent() { return kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); },
  };
  for (const k of kids) if (typeof k !== 'string') { k.parentElement = n; n.children.push(k); }
  return n;
}

const app = JSON.parse(readFileSync(new URL('./assets/james-app.json', import.meta.url), 'utf8'));
const targets = app.contextMenu.asset.data.targets as Record<string, SpotItem[]>;

// the shell, holding the Files page, the Gallery (an album open, with a viewer), and the desktop; the banner above
const fileName = el('strong', {}, ['report: final.pdf']);
const fileRow = el('li', { 'data-axf-target': 'row:mcpfiles/report-final-pdf' }, [el('div', {}, [fileName, el('span', {}, ['2 MB'])]), el('button', { id: 'mcpfiles-download-report-final-pdf' }, ['Download'])]);
const filesEmpty = el('p', {}, ['Drop files here']);
const filesPage = el('div', { 'data-axf-target': 'panel:mcpfiles.page' }, [filesEmpty, el('ul', {}, [fileRow])]);

const photo = el('img', { alt: 'beach.jpg' });
const photoTile = el('li', { 'data-axf-target': 'row:mcpgallery/beach-jpg' }, [el('button', { 'aria-label': 'Show beach.jpg' }, [photo, el('span', {}, ['beach.jpg'])])]);
const video = el('video', { 'aria-label': 'party.mp4' });
const videoTile = el('li', { 'data-axf-target': 'row:mcpgallery/party-mp4' }, [el('button', {}, [video])]);
const viewerName = el('strong', {}, ['beach.jpg']);
const viewer = el('div', { 'data-axf-target': 'panel:mcpgallery.viewer' }, [el('span', {}, [viewerName]), el('button', { id: 'mcpgallery-viewer-share' }, ['Share link']), el('button', { id: 'mcpgallery-viewer-next' }, ['Next'])]);
const galleryEmpty = el('div', { class: 'fx-stack' }, []);
const albumHead = (shared: boolean) => [el('button', { id: 'mcpgallery-back' }, ['Albums']), el('button', { id: 'mcpgallery-select' }, ['Select']), ...(shared ? [el('button', { id: 'mcpgallery-share-album' }, ['Share link'])] : []), el('button', { id: 'mcpgallery-album-settings' }, ['Album settings'])];
const galleryPage = el('div', { 'data-axf-target': 'panel:mcpgallery.page' }, [...albumHead(true), galleryEmpty, el('ul', {}, [photoTile, videoTile]), viewer]);
// a private album: nothing in it can be shared
const privPhoto = el('img', { alt: 'secret.jpg' });
el('div', { 'data-axf-target': 'panel:mcpgallery.page' }, [...albumHead(false), el('ul', {}, [el('li', { 'data-axf-target': 'row:mcpgallery/secret-jpg' }, [el('button', {}, [privPhoto])])])]);
// the album list
const albumName = el('strong', {}, ['Summer']);
const albumTile = el('li', { 'data-axf-target': 'row:mcpgallery/album-a1' }, [el('button', { 'aria-label': 'Summer: 3 photos' }, [albumName])]);
const privAlbumName = el('strong', {}, ['Diary']);
const albumsEmpty = el('p', {}, ['Your albums']);
el('div', { 'data-axf-target': 'panel:mcpgallery.page' }, [albumsEmpty, el('ul', {}, [albumTile, el('li', { 'data-axf-target': 'row:mcpgallery/album-a2' }, [el('button', { 'aria-label': 'Diary: 1 photo, private' }, [privAlbumName])])])]);

const shell = el('div', { 'data-axp-hub-launcher': 'shell' }, [el('section', {}, [filesPage]), el('section', {}, [galleryPage])]);
const shellEmpty = el('p', {}, ['Shell']);
shell.children.push(shellEmpty); shellEmpty.parentElement = shell;

const iconLabel = (t: string) => el('span', { class: 'axp-hub-landing-desk-label' }, [t]);
const gridIcon = el('li', { 'data-axp-desk-icon': 'files', 'data-axp-desk-editing': 'no' }, [el('button', {}, [el('span', {}, [iconLabel('Files')])])]);
const dockIcon = el('li', { 'data-axp-desk-icon': 'photos', 'data-axp-desk-editing': 'no' }, [el('button', {}, [iconLabel('Photos')])]);
const editIcon = el('li', { 'data-axp-desk-icon': 'videos', 'data-axp-desk-editing': 'yes' }, [el('button', {}, [iconLabel('Videos')])]);
const deskEmpty = el('div', { class: 'axp-hub-landing-desk' }, []);
el('div', { 'data-axp-hub-launcher': 'desktop' }, [deskEmpty, el('ul', { 'data-axp-desk-area': 'grid' }, [gridIcon, editIcon]), el('ul', { 'data-axp-desk-area': 'dock' }, [dockIcon])]);

const landingEmpty = el('h1', {}, ['Welcome']);
el('div', { 'data-axp-hub-launcher': 'landing' }, [landingEmpty]);

const note = (slug: string, title: string, fix: string | null) => el('div', { class: 'fx-note' }, [el('div', {}, [el('span', {}, [el('strong', {}, [title])]), el('div', {}, [...(fix ? [el('button', { id: `hubbanner-fix-${slug}` }, [fix])] : []), el('button', { id: `hubbanner-dismiss-${slug}` }, ['Dismiss'])])])]);
const brokenNote = note('hub-banner-server', "Your hub's server isn't answering", 'Try again');
const newNote = note('hub-banner-new-hub-themes', 'New: Themes', 'Open');
const plainNote = note('hub-banner-storage', "This browser's storage is full", null);
const bannerGap = el('div', { class: 'fx-stack' }, [brokenNote, newNote, plainNote]);
el('div', { 'data-axf-target': 'panel:hubbanner.items' }, [bannerGap]);

const nowhere = el('div', {}, []);

const SPOTS: Record<string, Fake> = {
  file: fileName, 'files-page': filesEmpty, photo, video, viewer: viewerName, 'private-photo': privPhoto, album: albumName, 'private-album': privAlbumName,
  'gallery-album': galleryEmpty, 'gallery-albums': albumsEmpty, shell: shellEmpty, 'desk-icon': gridIcon.children[0]!, 'dock-icon': dockIcon, 'editing-icon': editIcon,
  desktop: deskEmpty, landing: landingEmpty, 'banner-broken': brokenNote.children[0]!, 'banner-new': newNote, 'banner-plain': plainNote, 'banner-gap': bannerGap, nowhere,
};

const ALL = [
  'mcplanding.edit', 'mcplanding.refresh', 'mcpdesktop.edit', 'mcpdesktop.home', 'mcpdesktop.launch', 'mcpdesktop.pin', 'mcpdesktop.unpin', 'mcpdesktop.edit-icon', 'mcpdesktop.remove',
  'mcpshell.menu', 'mcpshell.where', 'mcpshell.go', 'control.press',
  'mcpfiles.file-download', 'mcpfiles.file-delete', 'mcpfiles.upload', 'mcpfiles.refresh',
  'mcpgallery.view', 'mcpgallery.share-file', 'mcpgallery.select', 'mcpgallery.album', 'mcpgallery.share-album', 'mcpgallery.album-earlier', 'mcpgallery.album-later', 'mcpgallery.delete-album',
  'mcpgallery.previous', 'mcpgallery.next', 'mcpgallery.close-viewer', 'mcpgallery.photos', 'mcpgallery.videos', 'mcpgallery.albums', 'mcpgallery.links', 'mcpgallery.new-album', 'mcpgallery.refresh',
];
const PAGES = ['files', 'photos', 'videos', 'chatgpt', 'settings'];

const flat = (items: SpotItem[]): string[] => items.flatMap((i) => (i.separator ? ['|'] : i.items ? [`${i.label}>`, ...flat(i.items).map((x) => `  ${x}`)] : [`${i.label} = ${i.action}${i.confirm ? ' (asks)' : ''}`]));
const run = (known: string[], pages: string[]) => Object.fromEntries(Object.entries(SPOTS).map(([k, n]) => {
  const spot = spotAt(n);
  return [k, { target: spot.target, items: flat(menuForSpot(targets, spot, { known: new Set(known), pages: new Set(pages) })) }];
}));

console.log(JSON.stringify({
  on: run(ALL, PAGES),
  // the Files plugin off: its commands and its page are gone
  filesOff: run(ALL.filter((a) => !a.startsWith('mcpfiles.')), PAGES.filter((p) => p !== 'files')),
  // the Gallery plugin off
  galleryOff: run(ALL.filter((a) => !a.startsWith('mcpgallery.')), PAGES.filter((p) => p !== 'photos' && p !== 'videos')),
}));
