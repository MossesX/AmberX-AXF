/**
 * {{APP_ID}}: its landing page is wired for edit mode (edit-pages@1), made by `axf create-app`.
 *
 *   npx -y tsx src/page.test.ts
 *
 * Builds the page (`src/page.ts`) as it is drawn on a phone and on a computer and asks `editPageProblems` with the
 * pieces axf.manifest.json lists as fixed (`edit.fixed`). Fails when a block, a tab or a tool has no id or no name, an
 * id is there twice, a fixed piece is not on the page or has no reason, or a piece's id is not the same on every draw.
 */
import { editPageProblems, editScreenOf, type FixedPiece } from './axf/core/edit-pages';
import { pageProblems } from './axf/core/engines/page';
import manifest from '../axf.manifest.json';
import { APP_ID, homePage } from './page';

const fixed: FixedPiece[] = ((manifest as { edit?: { fixed?: FixedPiece[] } }).edit?.fixed) ?? [];
const failures: string[] = [];
const check = (what: string, problems: string[]) => {
  if (problems.length) failures.push(`${what}:\n    ${problems.join('\n    ')}`);
  else console.log(`  ✓ ${what}`);
};

const draws = [
  homePage({ name: 'Landing', width: 400 }),
  homePage({ name: 'Another name', width: 1400 }),
];
draws.forEach((page, i) => {
  check(`draw ${i + 1}: the page is a page@1 document`, pageProblems(page));
  check(`draw ${i + 1}: every block, tab and tool has an id and a name, and no id is there twice`, editPageProblems(page, fixed));
});
const ids = draws.map((page) => editScreenOf(page, { app: APP_ID, fixed }).parts.map((p) => p.id).join(' '));
check('a piece has the same id on every draw', ids.every((x) => x === ids[0]) ? [] : ids);
check('the page has pieces edit mode can reach', ids[0] ? [] : ['no piece on the page has an id and a name']);

if (failures.length) throw new Error(`${APP_ID} page: ${failures.length} failure(s)\n  ✗ ${failures.join('\n  ✗ ')}`);
console.log(`${APP_ID} page: wired for edit mode`);
