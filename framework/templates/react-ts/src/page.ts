import { PAGE_CONTRACT, PAGE_KIND, pageNarrow, type PageDoc } from './axf/core/engines/page';

/**
 * The landing page of this app as a page@1 document, made by `axf create-app`. `src/views/Home.tsx` draws it: every
 * piece on it (the head and each section) takes its id and its name from here, so edit mode (edit-pages@1,
 * `src/axf/core/edit-pages.ts`) can rename, move, fold and restyle each one, and an edit still fits after the page's
 * data changes.
 *
 * Keep every block, every tab of a nav and every group and tool of a toolbar with an id (the same on every draw, never
 * made from data) and a name (a title or a label). `src/page.test.ts` asks `editPageProblems` and fails otherwise.
 * A piece that must not be edited is listed in axf.manifest.json: "edit": { "fixed": [{ "piece": "id", "reason": "why" }] }.
 */
export const APP_ID = '{{APP_ID}}';

/** The ids of the landing page's pieces, in the order it ships them. */
export const HOME_PIECES = Object.freeze({
  head: 'head',
  project: 'project',
  structure: 'structure',
  nextSteps: 'next-steps',
  activeAssets: 'active-assets',
} as const);

export interface HomePageInput {
  /** the app's name on screen */
  name: string;
  /** the width of the window it is drawn in, in CSS pixels */
  width?: number;
}

/** The landing page, as data. */
export function homePage({ name, width }: HomePageInput): PageDoc {
  const title = `${name.trim() || APP_ID} is ready`;
  return {
    $axf: PAGE_CONTRACT,
    kind: PAGE_KIND,
    screen: APP_ID,
    title,
    address: `view:${APP_ID}/home`,
    narrow: pageNarrow(Number(width)),
    blocks: [
      {
        kind: 'head',
        id: HOME_PIECES.head,
        title,
        eyebrow: 'Initialized with AmberX AXF',
        actions: [{ id: 'settings', label: 'Open settings', command: 'app.settings', hint: 'Opens the settings of this app.' }],
      },
      { kind: 'section', id: HOME_PIECES.project, title: 'Project', blocks: [] },
      { kind: 'section', id: HOME_PIECES.structure, title: 'Baked structure', blocks: [] },
      { kind: 'section', id: HOME_PIECES.nextSteps, title: 'Next steps', blocks: [] },
      { kind: 'section', id: HOME_PIECES.activeAssets, title: 'Active assets', blocks: [] },
    ],
    said: title,
  };
}

/** The name a piece of the landing page is drawn with (its title or label on the page). */
export function pieceName(page: PageDoc, id: string): string {
  const b = page.blocks.find((x) => 'id' in x && x.id === id) as { title?: string; label?: string } | undefined;
  return b?.title ?? b?.label ?? id;
}
