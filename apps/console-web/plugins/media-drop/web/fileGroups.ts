/**
 * The file list as groups: one row per original, with the files the tools made of it under it (pure functions).
 *
 * A tool names what it makes after the clip it worked on: `<name>_<kind>` (Fuvk.mp4 gives Fuvk_voice.wav,
 * Fuvk_voice_only.mp4, Fuvk_cut.mp4, Fuvk_captions.srt, Fuvk_transcript.txt, Fuvk_clean_…), and a tool run on one of
 * those adds to the name again (Fuvk_voice_only_captioned.mp4). So in one folder every file whose name starts with a
 * video's or a recording's name and an underscore is a version of it, and the list shows the original alone until its
 * row is opened. A file that shares the original's name with another ending (Fuvk.srt) is a version too. Anything else
 * is a group of one.
 */
import { filePath, filterFiles, kindOf, sortFiles, type FileRow, type Kind, type Sort } from './core.ts';

export interface FileGroup {
  /** "folder/name" of the original: the group's id while the list is on screen */
  key: string;
  /** the original: the row that always shows */
  head: FileRow;
  /** what was made of it, by name; shown only while the row is open */
  versions: FileRow[];
}

/** A file's name without its ending (a name that is only an ending, `.env`, is kept whole), as the tools read it. */
export function stemOf(name: string): string {
  const core = name.replace(/^\.+|\.+$/g, '');
  return core.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
}

const SOURCE_RANK: Record<Kind, number> = { video: 0, audio: 1, image: 2, other: 3 };
const isSource = (f: FileRow): boolean => SOURCE_RANK[kindOf(f.type, f.name)] <= 1;
const byName = (a: FileRow, b: FileRow): number => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** The stem of the original a file named `stem` was made of: the shortest video or recording name it starts with, then `_`. */
function originOf(stem: string, sources: Set<string>): string {
  for (let at = stem.indexOf('_'); at > 0; at = stem.indexOf('_', at + 1)) {
    const lead = stem.slice(0, at);
    if (sources.has(lead)) return lead;
  }
  return stem;
}

/** Every file in a group: its original's, or its own. Folders are kept apart; the order is the files' own. */
export function groupFiles(files: FileRow[]): FileGroup[] {
  const sources = new Map<string, Set<string>>(); // folder → the names (without endings) of its videos and recordings
  for (const f of files) {
    if (!isSource(f)) continue;
    if (!sources.has(f.folder)) sources.set(f.folder, new Set());
    sources.get(f.folder)!.add(stemOf(f.name));
  }
  const sets = new Map<string, FileRow[]>(); // folder + the original's stem → its files
  const loose: FileRow[] = [];
  for (const f of files) {
    const known = sources.get(f.folder);
    const stem = stemOf(f.name);
    const origin = known ? originOf(stem, known) : stem;
    if (!known?.has(origin)) { loose.push(f); continue; }
    const id = `${f.folder}\n${origin}`;
    if (!sets.has(id)) sets.set(id, []);
    sets.get(id)!.push(f);
  }
  const groups: FileGroup[] = loose.map((f) => ({ key: filePath(f.folder, f.name), head: f, versions: [] }));
  for (const [id, set] of sets) {
    const origin = id.slice(id.indexOf('\n') + 1);
    // the original: the file that carries the name itself, a video before a recording, the oldest of two alike
    const head = set.filter((f) => stemOf(f.name) === origin && isSource(f))
      .sort((a, b) => SOURCE_RANK[kindOf(a.type, a.name)] - SOURCE_RANK[kindOf(b.type, b.name)] || a.modified.localeCompare(b.modified) || byName(a, b))[0];
    if (head) groups.push({ key: filePath(head.folder, head.name), head, versions: set.filter((f) => f !== head).sort(byName) });
    else groups.push(...set.map((f) => ({ key: filePath(f.folder, f.name), head: f, versions: [] })));
  }
  return groups;
}

/**
 * The groups the list shows: a group stays while its original or one of its versions matches the search and the Show
 * filter (its versions stay whole, so an opened row never hides what was made), in the order of the originals.
 */
export function shownGroups(groups: FileGroup[], query: string, kind: Kind | '', sort: Sort): FileGroup[] {
  const kept = groups.filter((g) => filterFiles([g.head, ...g.versions], query, kind).length > 0);
  const at = new Map(kept.map((g) => [g.head, g] as const));
  return sortFiles(kept.map((g) => g.head), sort).map((h) => at.get(h)!);
}

/** The group a file ("folder/name") is in, and whether it is one of its versions (not the original). */
export function groupHolding(groups: FileGroup[], path: string): { key: string; version: boolean } | null {
  for (const g of groups) {
    if (g.key === path) return { key: g.key, version: false };
    if (g.versions.some((f) => filePath(f.folder, f.name) === path)) return { key: g.key, version: true };
  }
  return null;
}

/** "3 versions", "1 version": what the original's row says it holds. */
export const versionsWord = (n: number): string => `${n} version${n === 1 ? '' : 's'}`;
