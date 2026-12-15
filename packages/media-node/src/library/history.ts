// Usage is a projection of live timelines, so retries, unused copies, undone edits and deleted films do not accumulate hits.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PROJECT_ID, TELLCUT_ROOT } from '../paths.ts';
import { readLinks, writeJsonFile } from './store.ts';

export interface LibraryFilm {
  id: string;
  /** File modification time, not an export/publication date. */
  modified: number;
  genre?: string;
  looks: string[];
  counts: Record<string, number>;
  modules: string[];
  copies: string[];
}
interface Snapshot { film: LibraryFilm; files: Record<string, string>; active: boolean }

function stamp(path: string) {
  try { const s = statSync(path); return s.size + ':' + s.mtimeMs + ':' + s.ctimeMs; } catch { return ''; }
}

function parse(file: string) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; }
}

function summarize(dir: string, id: string): Snapshot | undefined {
  const file = join(dir, 'project.json'), files: Record<string, string> = { 'project.json': stamp(file) };
  if (!files['project.json']) return;
  const data = parse(file);
  if (!Array.isArray(data?.tracks)) return;
  const modules: string[] = Array.isArray(data.meta?.fx) ? data.meta.fx : [];
  const counts: Record<string, number> = Object.create(null);
  const add = (key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
  const looks = new Set<string>();
  let active = false;
  const preset = data.meta?.preset;
  for (const hint of [preset?.fields?.look, preset?.fields?.tone, preset?.fields?.style]) {
    if (typeof hint === 'string' && hint) looks.add(hint);
  }
  for (const track of data.tracks) {
    if (!Array.isArray(track?.items) || track.muted || track.hidden) continue;
    for (const item of track.items) {
      if (item?.muted || item?.hidden || !(item?.end > item?.start)) continue;
      active = true;
      if (typeof item?.type === 'string') add(item.type);
      if (track.kind !== 'music' || !/^score-[\w-]+$/.test(item.media)) continue;
      // Custom score names differ from their style id. The sidecar was written at composition time.
      const sidecar = 'media/' + item.media + '.json';
      files[sidecar] = stamp(join(dir, sidecar));
      const style = files[sidecar] && parse(join(dir, sidecar))?.style;
      if (style && typeof style === 'string') add('music:' + style);
    }
  }
  files['fx/lib/links.json'] = stamp(join(dir, 'fx/lib/links.json'));
  const copies = Object.entries(readLinks(dir)).filter(([, link]) => link?.file && modules.includes(link.file)).map(([slug]) => slug);
  const genre = preset?.fields?.genre || preset?.id;
  const film: LibraryFilm = { id, modified: statSync(file).mtimeMs, counts, modules, copies, looks: [...looks] };
  if (typeof genre === 'string' && genre !== 'custom') film.genre = genre;
  return { film, files, active };
}

/** The CLI's rebuildable cache lives outside projects and contains counts, never transcripts or media. */
export function libraryHistory(projects: string, cacheFile: string | undefined =
  resolve(projects) === resolve(TELLCUT_ROOT, 'projects') ? join(TELLCUT_ROOT, '.cache', 'library-history-v1.json') : undefined): LibraryFilm[] {
  if (!existsSync(projects)) return [];
  const previous = cacheFile && parse(cacheFile);
  const current: Record<string, Snapshot> = Object.create(null);
  let changed = false;
  for (const folder of readdirSync(projects, { withFileTypes: true })) {
    const id = folder.name;
    if (!folder.isDirectory() || !PROJECT_ID.test(id)) continue;
    const dir = join(projects, id);
    try {
      const cached = previous?.[id] as Snapshot | undefined;
      if (cached?.film?.id === id && cached.files?.['project.json'] && typeof cached.active === 'boolean' &&
          cached.film.counts && Array.isArray(cached.film.modules) && Array.isArray(cached.film.copies) && Array.isArray(cached.film.looks) &&
          Object.entries(cached.files).every(([f, s]) => stamp(join(dir, f)) === s)) {
        current[id] = cached;
      } else {
        const snap = summarize(dir, id);
        if (snap) { current[id] = snap; changed = true; }
      }
    } catch { /* A project being moved, or an unreadable one, cannot hide the rest of the library. */ }
  }
  if (cacheFile && (changed || Object.keys(previous ?? {}).length !== Object.keys(current).length)) {
    try { mkdirSync(dirname(cacheFile), { recursive: true }); writeJsonFile(cacheFile, current); } catch { /* optional cache */ }
  }
  return Object.values(current).filter(s => s.active).map(s => s.film)
    .sort((a, b) => b.modified - a.modified || a.id.localeCompare(b.id));
}
