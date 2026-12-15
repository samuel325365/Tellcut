// The user's own library (spec 2026-10-29-my-library §4.1): blocks and music styles saved from projects, kept in
// projects/_library/ (not in git, like every project). The tools and the server read and write it only through here.
//   blocks/<slug>/entry.json   the entry (BlockEntry without its slug); fx/…, media/… laid out as in the project; thumb.png
//   score/<slug>.js, <slug>.json  a music style and its entry (StyleEntry without its slug)
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { renameRetry } from '../fsutil.ts';

export const libraryRoot = (projectsDir: string) => join(projectsDir, '_library');

/** one card: a block type of an entry, with the name and description the user sees */
export interface LibraryType { type: string; name: string; desc: string; category?: string; presetOf?: string }
/** where an entry was saved from: a project and the file in it */
export interface LibraryFrom { project: string; file: string }
/** Optional hints set by the owner. Usage and recency are derived from saved timelines. */
export interface LibraryTags { genres?: string[]; looks?: string[] }
/** an fx module and what it needs; `main` and `files` are relative to the entry's folder, laid out as in the project */
export interface BlockEntry { slug: string; types: LibraryType[]; main: string; files: string[]; from: LibraryFrom; savedAt: string; version: string; tags?: LibraryTags;
  /** the source project's theme when it was saved: the thumbnail and previews draw with it */
  theme?: unknown }
export interface StyleEntry { slug: string; id: string; name: string; desc: string; from: LibraryFrom; savedAt: string; version: string; tags?: LibraryTags }

/** a refusal the page words in its language (err.<code>, with params) */
export class LibraryError extends Error {
  constructor(public code: string, message: string, public params: Record<string, string> = {}) { super(message); }
}

export const SLUG = /^[a-z0-9][a-z0-9-]{0,40}$/;
const checkSlug = (slug: string) => { if (!SLUG.test(slug)) throw new LibraryError('library.badSlug', `不是合格的名稱：${slug}`, { slug }); };

export const blocksDir = (root: string) => join(root, 'blocks');
export const stylesDir = (root: string) => join(root, 'score');
export function blockDir(root: string, slug: string) { checkSlug(slug); return join(blocksDir(root), slug); }

const readJson = (file: string): any => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
/** writes through a temporary file of this call's own (two processes, or two saves, never share one), so a failure never leaves
 *  half a file */
export function writeJsonFile(file: string, value: unknown) {
  const tmp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try { writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`); renameRetry(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

export function readBlock(root: string, slug: string): BlockEntry | null {
  const e = readJson(join(blockDir(root, slug), 'entry.json'));
  return e && Array.isArray(e.types) ? { ...e, slug } : null;
}
export function readStyle(root: string, slug: string): StyleEntry | null {
  checkSlug(slug);
  const e = readJson(join(stylesDir(root), `${slug}.json`));
  return e && typeof e.id === 'string' && existsSync(join(stylesDir(root), `${slug}.js`)) ? { ...e, slug } : null;
}
export function writeBlockEntry(root: string, e: BlockEntry) { const { slug, ...rest } = e; writeJsonFile(join(blockDir(root, slug), 'entry.json'), rest); }
export function writeStyleEntry(root: string, e: StyleEntry) { const { slug, ...rest } = e; checkSlug(slug); writeJsonFile(join(stylesDir(root), `${slug}.json`), rest); }

/** Metadata is local to the entry. Editing it cannot invalidate the code in a project. */
export function tagEntry(root: string, slug: string, style: boolean, tags: LibraryTags): LibraryTags {
  const e = style ? readStyle(root, slug) : readBlock(root, slug);
  if (!e) throw new LibraryError('library.noEntry', `我的積木裡沒有 ${slug}`, { slug });
  const next = { ...e.tags, ...tags };
  for (const k of ['genres', 'looks'] as const) {
    const cleaned = [...new Set((next[k] ?? []).map((s) => s.trim()).filter(Boolean))];
    if (cleaned.length) next[k] = cleaned; else delete next[k];
  }
  if (Object.keys(next).length) e.tags = next; else delete e.tags;
  if ('id' in e) writeStyleEntry(root, e); else writeBlockEntry(root, e);
  return next;
}

/** fx/lib/links.json in a project: which entry (by slug) and version each copy of My blocks is (use.ts writes it) */
export type CopyLinks = Record<string, { file: string; version: string; types: string[] }>;
export const linksFile = (projectDir: string) => join(projectDir, 'fx', 'lib', 'links.json');
export function readLinks(projectDir: string): CopyLinks {
  try { const x = JSON.parse(readFileSync(linksFile(projectDir), 'utf8')); return x && typeof x === 'object' ? x : {}; } catch { return {}; }
}

const names = (dir: string, f: (n: string) => boolean) => { try { return readdirSync(dir).filter(f).sort(); } catch { return []; } };

/** every entry, by slug; a folder that is not an entry (half written, edited by hand) is left out */
export function listLibrary(root: string): { blocks: BlockEntry[]; styles: StyleEntry[] } {
  const blocks = names(blocksDir(root), (n) => SLUG.test(n)).map((s) => readBlock(root, s)).filter((e): e is BlockEntry => !!e);
  const styles = names(stylesDir(root), (n) => n.endsWith('.json') && SLUG.test(n.slice(0, -5))).map((n) => readStyle(root, n.slice(0, -5))).filter((e): e is StyleEntry => !!e);
  return { blocks, styles };
}

const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** a file another program holds (Windows) as a refusal the page words; any other failure as it was */
export function lockedError(e: unknown, slug: string): unknown {
  return LOCKED.has((e as NodeJS.ErrnoException)?.code ?? '') ? new LibraryError('library.locked', `有檔案正被別的程式使用（${slug}），關掉後再試`, { slug }) : e;
}

/** an entry's folder gone for good: renamed aside first (as removeProject does), so a file in use fails the rename and leaves the
 *  entry whole, instead of a delete that stops halfway; the aside folder (a dot name, skipped by listLibrary) is then removed, and
 *  one a file still holds is left to the server's next start (cleanup.ts) */
export function dropBlockDir(root: string, slug: string) {
  const away = join(blocksDir(root), `.${slug}.deleting-${process.pid}-${Date.now()}`);
  try { renameSync(blockDir(root, slug), away); } catch (e) { throw lockedError(e, slug); }
  try { rmSync(away, { recursive: true, force: true }); } catch { /* cleanup.ts */ }
}

export function removeBlock(root: string, slug: string) {
  if (!existsSync(blockDir(root, slug))) throw new LibraryError('library.noEntry', `我的積木裡沒有 ${slug}`, { slug });
  dropBlockDir(root, slug);
}
/** the entry file first: without it the style is no longer listed, whatever happens to its module */
export function removeStyleFiles(root: string, slug: string) {
  try { for (const ext of ['.json', '.js']) rmSync(join(stylesDir(root), `${slug}${ext}`), { force: true }); } catch (e) { throw lockedError(e, slug); }
}
export function removeStyle(root: string, slug: string) {
  if (!readStyle(root, slug)) throw new LibraryError('library.noEntry', `我的積木裡沒有 ${slug}`, { slug });
  removeStyleFiles(root, slug);
}

/** a card's name, description or category changed; the others stay */
export function renameType(root: string, slug: string, type: string, patch: Partial<Omit<LibraryType, 'type'>>): BlockEntry {
  const e = readBlock(root, slug), t = e?.types.find((x) => x.type === type);
  if (!e || !t) throw new LibraryError('library.noEntry', `我的積木裡沒有 ${slug} ${type}`, { slug });
  for (const k of ['name', 'desc', 'category'] as const) if (typeof patch[k] === 'string') t[k] = patch[k]!.trim() || (k === 'name' ? t.name : '');
  if (t.category === '') delete t.category;
  writeBlockEntry(root, e);
  return e;
}
export function renameStyle(root: string, slug: string, patch: { name?: string; desc?: string }): StyleEntry {
  const e = readStyle(root, slug);
  if (!e) throw new LibraryError('library.noEntry', `我的積木裡沒有 ${slug}`, { slug });
  if (patch.name?.trim()) e.name = patch.name.trim();
  if (typeof patch.desc === 'string') e.desc = patch.desc.trim();
  writeStyleEntry(root, e);
  return e;
}

/** puts a finished folder in place of `target`: the old one is moved aside first and put back when the move fails (an open file on
 *  Windows), so a failure never leaves neither (final review I3); the old one is removed only once the new one is in place */
export function swapDir(stage: string, target: string) {
  if (!existsSync(target)) { renameRetry(stage, target); return; }
  const old = join(dirname(target), `.${basename(target)}.old-${process.pid}-${Date.now()}`);
  renameRetry(target, old);
  try { renameRetry(stage, target); }
  catch (e) { renameRetry(old, target); throw e; }
  try { rmSync(old, { recursive: true, force: true }); } catch { /* a leftover .old folder is skipped by listLibrary, removed at the server's next start */ }
}

/** the files' contents in path order, hashed: a new version whenever any of them changes */
export function versionOf(dir: string, files: string[]): string {
  const h = createHash('sha1');
  for (const f of [...files].sort()) { h.update(f); h.update('\0'); h.update(readFileSync(join(dir, f))); h.update('\0'); }
  return h.digest('hex').slice(0, 12);
}

/** a slug from a name (ASCII words joined by hyphens), else from `fallback`; -2, -3… when taken */
export function slugFor(name: string, fallback: string, taken: Set<string>): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36).replace(/-+$/, '');
  const base = clean(name) || clean(fallback) || 'item';
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}
