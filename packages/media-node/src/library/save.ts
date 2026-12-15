// Saving into the user's library (spec 2026-10-29-my-library §4.2): an fx module with the files it imports and the project
// files it names (fonts, pictures), or a music style. The entry keeps the project's layout (fx/…, media/…), so
// media.fileUrl('media/…') finds the same file in a preview of the entry and in any project it is copied into.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { renameRetry } from '../fsutil.ts';
import { loadProjectFx, RELATIVE_IMPORT as IMPORT } from '../fx.ts';
import { loadStyles, SCORE_LIBRARY } from '../score/local.ts';
import { STYLES } from '../score/styles.ts';
import { arrangementKey, equivalentPreset, styleGroups } from './dedup.ts';
import { blockDir, blocksDir, dropBlockDir, LibraryError, linksFile, listLibrary, lockedError, readBlock, readLinks, removeStyleFiles, slugFor, stylesDir, swapDir, versionOf, writeBlockEntry, writeJsonFile, writeStyleEntry,
  type BlockEntry, type LibraryFrom, type LibraryType, type StyleEntry } from './store.ts';

export type OnConflict = 'replace' | 'keep-both';
export interface SaveBlockInput { root: string; projectDir: string; projectId: string; file: string;
  names?: Record<string, Partial<Omit<LibraryType, 'type'>>>; onConflict?: OnConflict }
export type SaveResult = { entry: BlockEntry; skipped: string[] } | { conflict: { slug: string; name: string; types: string[]; equivalent?: string } };

const MEDIA = /['"](media\/[^'"\n]+)['"]/g;
const COMPUTED = /`[^`]*media\/[^`]*\$\{[^`]*`/g;
const toPosix = (p: string) => p.split(sep).join('/');
/** a relative import's file: a copy's version stamp (?lib=…) or any other query left out */
const fileOf = (spec: string) => spec.replace(/[?#].*$/, '');
const STAMP = /\?lib=[0-9a-f]*$/, JS = /\.m?js$/;
/** every relative import of a copy's modules carries the entry's version (`./util.js?lib=<version>`): the loaders stamp only the file
 *  meta.fx names, so without it an updated copy's own module and its helpers kept coming out of the browser's and Node's module
 *  cache (the URL they had before the update) until a page reload; with it, each version is a module graph of its own. Not `?v=`:
 *  vitest's module ids drop that query, so the tests could not tell the versions apart */
export const stampImports = (src: string, version: string) => src.replace(IMPORT, (m, spec: string) => m.replace(spec, () => `${spec.replace(STAMP, '')}?lib=${version}`));
/** the stamps taken off again: a copy saved back into My blocks */
export const unstampImports = (src: string) => src.replace(IMPORT, (m, spec: string) => m.replace(spec, () => spec.replace(STAMP, '')));

/** the project files `file` needs (paths relative to the project): its relative imports, followed, and the media/… files it
 *  names in a plain string. A path built at run time cannot be followed: it is listed in `skipped`. An import that leaves
 *  fx/ is refused, as the entry is copied into fx/lib/<slug>/ where it would no longer be found. */
export function collectFiles(projectDir: string, file: string): { files: string[]; skipped: string[] } {
  const root = resolve(projectDir), fxRoot = join(root, 'fx');
  const files = new Set<string>(), skipped: string[] = [], todo = [resolve(root, file)];
  while (todo.length) {
    const abs = todo.pop()!, rel = toPosix(relative(root, abs));
    if (files.has(rel)) continue;
    if (!abs.startsWith(fxRoot + sep)) throw new LibraryError('library.outsideFx', `${rel} 在 fx 資料夾之外`, { file: rel });
    if (!existsSync(abs)) { skipped.push(rel); continue; }
    files.add(rel);
    const src = readFileSync(abs, 'utf8');
    for (const m of src.matchAll(IMPORT)) todo.push(resolve(dirname(abs), fileOf(m[1])));
    for (const m of src.matchAll(MEDIA)) {
      const p = resolve(root, m[1]);
      if (p.startsWith(join(root, 'media') + sep) && existsSync(p)) files.add(toPosix(relative(root, p)));
      else skipped.push(m[1]);
    }
    for (const m of src.matchAll(COMPUTED)) skipped.push(m[0]);
  }
  return { files: [...files], skipped };
}

/** `from` in quotes changed to `to` when it appears exactly once (a block's type id in its module); null otherwise */
export function renameId(src: string, from: string, to: string): string | null {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), re = new RegExp(`(['"])${esc}\\1`, 'g');
  const hits = src.match(re);
  return hits?.length === 1 ? src.replace(re, (_m, q) => `${q}${to}${q}`) : null;
}

/** the module (of `fx`, relative to the project) that defines block `type`; each is loaded alone, so a broken one does not hide the others */
export async function findFxFile(projectDir: string, fx: string[] | undefined, type: string): Promise<string | null> {
  for (const path of fx ?? []) {
    const r = await loadProjectFx(projectDir, [path]);
    if (r.plugin.items?.some((t) => t.type === type) || r.plugin.sfx?.some((s) => s.type === type)) return path;
  }
  return null;
}

/** the file a project's copy of an entry loads (useBlock writes it): it only re-exports the entry's own module, so meta.fx keeps naming
 *  the same file whatever the entry's module is called after an update (final review C1) */
export const COPY_ENTRY = '_entry.js';
const COPY_DIR = /^fx\/lib\/[a-z0-9][a-z0-9-]*\//;
/** `version`: the entry's, stamped on the re-export as on every import of the copy (stampImports) */
export const copyEntryModule = (main: string, version = '') => {
  const at = `./${main}${version ? `?lib=${version}` : ''}`;
  return `export { default } from '${at}';\nexport * from '${at}';\n`;
};
/** the module a file really is: a copy's _entry.js is followed to the module it re-exports */
function realModule(projectDir: string, file: string): string {
  if (!COPY_DIR.test(file) || !file.endsWith(`/${COPY_ENTRY}`)) return file;
  const m = /from\s*'\.\/([^'?]+)/.exec(readFileSync(join(projectDir, file), 'utf8'));
  return m ? posix.join(posix.dirname(file), m[1]) : file;
}
/** where a project file goes in an entry: a copy's own files (fx/lib/<slug>/…) back at fx/…, so an entry never nests */
const entryPathOf = (main: string) => { const pre = COPY_DIR.exec(main)?.[0]; return (f: string) => (pre && f.startsWith(pre) ? `fx/${f.slice(pre.length)}` : f); };

const sameFrom = (a: LibraryFrom, b: LibraryFrom) => a.project === b.project && a.file === b.file;
/** the entry `main` (a project file) is a copy of: one in fx/lib/<slug>/ that the project's links.json records, of an entry still in
 *  the library that has a block of that copy (`ids`, or the ones recorded when it was copied); null for anything else */
function copiedEntry(lib: BlockEntry[], projectDir: string, main: string, ids: string[]): BlockEntry | null {
  const slug = COPY_DIR.exec(main)?.[0].slice('fx/lib/'.length, -1), link = slug ? readLinks(projectDir)[slug] : undefined;
  const e = link && lib.find((x) => x.slug === slug);
  return e && e.types.some((t) => ids.includes(t.type) || (link.types ?? []).includes(t.type)) ? e : null;
}
/** a project's copy of entry `slug` made current after it was saved over that entry: the stamps on its saved modules (and on its
 *  _entry.js re-export) moved to the new version and its link too, as a fresh copy of that version would have them, so the project
 *  that saved it does not see its own copy as one to update; the files are already the entry's */
function restampCopy(projectDir: string, slug: string, saved: string[], main: string, version: string, types: string[]) {
  const pre = `fx/lib/${slug}/`;
  for (const f of saved) if (f.startsWith(pre) && JS.test(f)) writeFileSync(join(projectDir, f), stampImports(readFileSync(join(projectDir, f), 'utf8'), version));
  writeFileSync(join(projectDir, pre, COPY_ENTRY), copyEntryModule(main.slice(pre.length), version));
  const links = readLinks(projectDir);
  writeJsonFile(linksFile(projectDir), { ...links, [slug]: { ...links[slug], file: `${pre}${COPY_ENTRY}`, version, types } });
}
const projectMeta = (dir: string): { theme?: unknown } => { try { return JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).meta ?? {}; } catch { return {}; } };
/** an id not in `taken`: x-2, x-3… */
const freeId = (id: string, taken: Set<string>) => { for (let i = 2; ; i++) if (!taken.has(`${id}-${i}`)) return `${id}-${i}`; };

export async function saveBlock(i: SaveBlockInput): Promise<SaveResult> {
  const loaded = await loadProjectFx(i.projectDir, [i.file]);
  if (loaded.errors.length) throw new LibraryError('library.loadFailed', `${i.file} 載入失敗：${loaded.errors[0].message}`, { file: i.file });
  const items = loaded.plugin.items ?? [];
  if (!items.length) throw new LibraryError('library.noBlocks', `${i.file} 裡沒有積木`, { file: i.file });
  const main = realModule(i.projectDir, i.file), { files: found, skipped } = collectFiles(i.projectDir, main), at = entryPathOf(main), copy = COPY_DIR.exec(main)?.[0];
  const files = found.map(at);
  const lib = listLibrary(i.root), ids = items.map((t) => t.type);
  // the same file saved again (edited since, even with its type ids renamed: matched by where it came from, not by its ids) is an
  // update, and so is a project's copy of an entry saved back (the entry it is a copy of, whichever project the entry came from);
  // anything else the user decides. An update keeps the entry's `from`: where it was first saved, which is how a later save from that
  // project is still known as its update (a copy's save once took it over, and the source project's next save was a conflict)
  const base = copiedEntry(lib.blocks, i.projectDir, main, ids);
  const mine = base ?? lib.blocks.find((e) => sameFrom(e.from, { project: i.projectId, file: i.file }));
  const from: LibraryFrom = mine?.from ?? { project: i.projectId, file: i.file };
  const others = lib.blocks.filter((e) => e !== mine && e.types.some((t) => ids.includes(t.type))), hit = mine ? [mine, ...others] : others;
  if (!others.length && !mine && i.onConflict !== 'keep-both') {
    const same = await equivalentPreset(i.root, lib.blocks, loaded.plugin);
    if (same) return { conflict: same };
  }
  const renames = new Map<string, string>();
  let slug = mine?.slug, drop = mine ? [mine] : [];
  if (others.length) {
    if (!i.onConflict) return { conflict: { slug: others[0].slug, name: others[0].types[0]?.name ?? others[0].slug, types: ids.filter((x) => others.some((e) => e.types.some((t) => t.type === x))) } };
    if (i.onConflict === 'replace') { slug ??= others[0].slug; drop = hit; }
    else {
      const taken = new Set([...lib.blocks.flatMap((e) => e.types.map((t) => t.type)), ...ids]);
      for (const x of ids) if (others.some((e) => e.types.some((t) => t.type === x))) { const to = freeId(x, taken); taken.add(to); renames.set(x, to); }
    }
  }
  // a card the entry it updates already has keeps the name, description and category the user gave it, unless new ones are given
  const types: LibraryType[] = items.map((t) => {
    const n = i.names?.[t.type] ?? {}, type = renames.get(t.type) ?? t.type, had = mine?.types.find((x) => x.type === type);
    const category = n.category ?? had?.category ?? t.category;
    return { type, name: n.name?.trim() || had?.name || t.label, desc: (n.desc ?? had?.desc ?? t.doc ?? '').trim(),
      ...(category ? { category } : {}), ...(t.presetOf ? { presetOf: t.presetOf } : {}) };
  });
  const taken = new Set(lib.blocks.filter((e) => !drop.includes(e)).map((e) => e.slug));
  slug ??= slugFor(types[0].name, types[0].type.replace(/^fx\./, ''), taken);

  // copied into a folder of its own first, then put in place: a failure leaves the library as it was
  const stage = join(blocksDir(i.root), `.${slug}.tmp-${process.pid}-${Date.now()}`);
  try {
    for (const f of found) {
      mkdirSync(dirname(join(stage, at(f))), { recursive: true });
      if (copy && f.startsWith(copy) && JS.test(f)) writeFileSync(join(stage, at(f)), unstampImports(readFileSync(join(i.projectDir, f), 'utf8')));
      else copyFileSync(join(i.projectDir, f), join(stage, at(f)));
    }
    for (const [x, to] of renames) {
      const fx = files.filter((f) => f.startsWith('fx/')), texts = fx.map((f) => readFileSync(join(stage, f), 'utf8'));
      const at = texts.map((s) => renameId(s, x, to)), one = at.filter((s) => s !== null).length === 1 && texts.filter((s) => s.includes(x)).length === 1;
      const k = at.findIndex((s) => s !== null);
      if (!one || k < 0) throw new LibraryError('library.renameFailed', `${x} 在程式裡出現不只一次，沒辦法自動改名`, { type: x });
      writeFileSync(join(stage, fx[k]), at[k]!);
    }
    // a copy's save keeps the theme its entry has (that of the project in `from`), as it keeps `from`
    const theme = base ? base.theme : projectMeta(i.projectDir).theme;
    const tags = (mine ?? drop[0])?.tags;
    const entry: BlockEntry = { slug, types, main: at(main), files, from, savedAt: new Date().toISOString(), version: versionOf(stage, files), ...(tags ? { tags } : {}),
      ...(theme ? { theme } : {}) };
    // the entry is complete in its folder before it goes in place; the one it replaces is removed only after (final review I3)
    const { slug: _s, ...rest } = entry;
    writeJsonFile(join(stage, 'entry.json'), rest);
    swapDir(stage, blockDir(i.root, slug));
    for (const e of drop) if (e.slug !== slug) dropBlockDir(i.root, e.slug);
    if (base && copy) restampCopy(i.projectDir, slug, found, main, entry.version, types.map((t) => t.type));
    return { entry: readBlock(i.root, slug)!, skipped };
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export async function saveStyle(i: { root: string; projectDir: string; projectId: string; id: string; name?: string; desc?: string; onConflict?: OnConflict }):
  Promise<{ entry: StyleEntry } | { conflict: { slug: string; name: string; equivalent?: string } }> {
  const own = await loadStyles([join(i.projectDir, 'score')]), s = own.styles[i.id];
  if (!s) throw new LibraryError('library.noStyle', `專案裡沒有配樂風格 ${i.id}`, { id: i.id });
  const file = posix.join('score', toPosix(relative(join(i.projectDir, 'score'), s.file)));
  const from: LibraryFrom = { project: i.projectId, file };
  // the same file saved again is an update, matched by where it came from as blocks are: a style renamed in the project since
  // (its id changed, its file not) once became a second entry beside its old one
  const lib = listLibrary(i.root), mine = lib.styles.find((e) => sameFrom(e.from, from)), hit = lib.styles.find((e) => e !== mine && e.id === i.id);
  if (!mine && !hit && i.onConflict !== 'keep-both') {
    const same = (await styleGroups(i.root, lib.styles)).get(arrangementKey(s))?.[0];
    if (same) return { conflict: { slug: same.entry?.slug ?? same.style.id, name: same.entry?.name ?? same.style.label, equivalent: same.style.id } };
  }
  let id = i.id, slug = mine?.slug, drop: StyleEntry[] = mine ? [mine] : [];
  if (hit) {
    if (!i.onConflict) return { conflict: { slug: hit.slug, name: hit.name } };
    if (i.onConflict === 'replace') { slug ??= hit.slug; drop = [...drop, hit]; }
    else {
      const shared = await loadStyles([SCORE_LIBRARY]);
      id = freeId(i.id, new Set([...lib.styles.map((e) => e.id), ...Object.keys(STYLES), ...Object.keys(shared.styles)]));
    }
  }
  let text = readFileSync(s.file, 'utf8');
  if (id !== i.id) {
    const renamed = renameId(text, i.id, id);
    if (renamed === null) throw new LibraryError('library.renameFailed', `${i.id} 在程式裡出現不只一次，沒辦法自動改名`, { type: i.id });
    text = renamed;
  }
  slug ??= slugFor(id, id, new Set(lib.styles.map((e) => e.slug)));
  mkdirSync(stylesDir(i.root), { recursive: true });
  // the new one complete before the one it replaces goes: a failure (a file another program holds) leaves the library as it was
  const tmp = join(stylesDir(i.root), `${slug}.js.${process.pid}.tmp`);
  try { writeFileSync(tmp, text); renameRetry(tmp, join(stylesDir(i.root), `${slug}.js`)); }
  catch (e) { rmSync(tmp, { force: true }); throw lockedError(e, slug); }
  const tags = (mine ?? drop[0])?.tags;
  const entry: StyleEntry = { slug, id, name: i.name?.trim() || s.label, desc: (i.desc ?? s.doc ?? '').trim(), from, savedAt: new Date().toISOString(), ...(tags ? { tags } : {}),
    version: versionOf(stylesDir(i.root), [`${slug}.js`]) };
  writeStyleEntry(i.root, entry);
  for (const d of drop) if (d.slug !== slug) removeStyleFiles(i.root, d.slug);
  return { entry };
}

/** an entry edited in place (the agent's "change it" from the gallery): its module loaded again, its cards matched to the
 *  blocks it defines now (a new one named by its label, a gone one dropped), its files gathered again and a new version. `check`
 *  (the files, relative to the entry) runs before anything is written: what it throws leaves the entry at its old version */
export async function refreshBlock(root: string, slug: string, check?: (files: string[]) => void | Promise<void>): Promise<BlockEntry> {
  const e = readBlock(root, slug), dir = blockDir(root, slug);
  if (!e) throw new LibraryError('library.noEntry', `我的積木裡沒有 ${slug}`, { slug });
  const loaded = await loadProjectFx(dir, [e.main]);
  if (loaded.errors.length) throw new LibraryError('library.loadFailed', `${e.main} 載入失敗：${loaded.errors[0].message}`, { file: e.main });
  const items = loaded.plugin.items ?? [];
  if (!items.length) throw new LibraryError('library.noBlocks', `${e.main} 裡沒有積木`, { file: e.main });
  const types = items.map((t): LibraryType => {
    const { presetOf: _old, ...old } = e.types.find((x) => x.type === t.type) ?? { type: t.type, name: t.label, desc: t.doc ?? '', category: t.category };
    return { ...old, ...(t.presetOf ? { presetOf: t.presetOf } : {}) };
  });
  const { files } = collectFiles(dir, e.main);
  await check?.(files);
  const next: BlockEntry = { ...e, types, files, version: versionOf(dir, files) };
  writeBlockEntry(root, next);
  return next;
}

/** what saveBlock would do, written nowhere (the save dialog's "saved along with it" lines): the files, what cannot be
 *  followed, the module's other blocks (`type` aside) and the entry it would run into */
export async function previewBlock(i: SaveBlockInput & { type?: string }): Promise<{ files: string[]; skipped: string[]; group: string[]; conflict: { slug: string; name: string; types: string[]; equivalent?: string } | null }> {
  const loaded = await loadProjectFx(i.projectDir, [i.file]);
  if (loaded.errors.length) throw new LibraryError('library.loadFailed', `${i.file} 載入失敗：${loaded.errors[0].message}`, { file: i.file });
  // the files as saveBlock gathers and names them: a copy's _entry.js followed to its module, its fx/lib/<slug>/ paths back at fx/
  const ids = (loaded.plugin.items ?? []).map((t) => t.type), main = realModule(i.projectDir, i.file), { files: found, skipped } = collectFiles(i.projectDir, main);
  const files = found.map(entryPathOf(main));
  const from: LibraryFrom = { project: i.projectId, file: i.file }, lib = listLibrary(i.root).blocks;
  const base = copiedEntry(lib, i.projectDir, main, ids);   // saveBlock's update of the entry it is a copy of
  const hit = lib.find((e) => e !== base && !sameFrom(e.from, from) && e.types.some((t) => ids.includes(t.type)));
  const same = !hit && !base && !lib.some(e => sameFrom(e.from, from)) ? await equivalentPreset(i.root, lib, loaded.plugin) : undefined;
  return { files, skipped, group: ids.filter((x) => x !== i.type),
    conflict: hit ? { slug: hit.slug, name: hit.types[0]?.name ?? hit.slug, types: ids.filter((x) => hit.types.some((t) => t.type === x)) } : same ?? null };
}
