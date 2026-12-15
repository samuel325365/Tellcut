// Parameter-only My blocks. Save the same tiny declarative module that travels with a project, so the usual
// library version, copy, conflict, thumbnail and update paths also apply to these presets.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ItemType } from '@tellcut/engine';
import type { FxPreset } from '@tellcut/plugins';
import { saveBlock, type SaveResult } from './save.ts';
import { blocksDir, LibraryError, listLibrary } from './store.ts';

/** Keep styling by default. Only opt into a project's sample words by naming their keys explicitly. */
export function presetParams(base: ItemType, params: Record<string, unknown>, keys?: string[]): Record<string, unknown> {
  const keep = keys && new Set(keys);
  if (keep) for (const k of keep) {
    if (!Object.hasOwn(params, k) || !base.params.some(p => p.key === k)) throw new Error(`${base.type} 沒有設定 ${k}`);
  }
  const values: Record<string, unknown> = {};
  for (const p of base.params) {
    if (!Object.hasOwn(params, p.key)) continue;
    if (keep ? !keep.has(p.key) : !['number', 'enum', 'color', 'bool'].includes(p.type) && !/font/i.test(p.key)) continue;
    values[p.key] = params[p.key];
  }
  return values;
}

export async function savePreset(o: { root: string; projectId: string; theme?: unknown; preset: FxPreset; replace?: boolean; category?: string;
  /** Preserve the original library source when converting a previously bundled custom module. */
  sourceFile?: string }): Promise<SaveResult> {
  // Validate before an id is used in a filename or a declaration is written to disk.
  // CLI tasks that only inspect media should never need to initialise the drawing plugins.
  const { presetTypes } = await import('@tellcut/plugins');
  try { presetTypes(o.preset); }
  catch (e) { throw new LibraryError('library.invalidPreset', (e as Error).message); }
  const type = o.preset.type, dir = blocksDir(o.root), file = o.sourceFile ?? `fx/presets/${type.slice(3)}.js`;
  if (!/^fx\/(?:presets\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*\.js$/.test(file)) throw new Error('預設的來源檔名不正確');
  const old = listLibrary(o.root).blocks.find(e => e.types.some(t => t.type === type));
  if (old && !o.replace) return { conflict: { slug: old.slug, name: old.types[0].name, types: [type] } };
  if (old && old.types.length !== 1) throw new Error('同一個模組還有其他積木，請另取名稱');
  mkdirSync(dir, { recursive: true });
  const temp = mkdtempSync(join(dir, '.preset-'));
  try {
    mkdirSync(dirname(join(temp, file)), { recursive: true });
    writeFileSync(join(temp, 'project.json'), JSON.stringify({ meta: { theme: o.theme } }));
    // Escape slashes to keep the ordinary module asset collector from treating text as file references.
    writeFileSync(join(temp, file), `export default ${JSON.stringify(o.preset, null, 2).replaceAll('/', '\\/')};\n`);
    return await saveBlock({ root: o.root, projectDir: temp, projectId: o.projectId, file, onConflict: o.replace ? 'replace' : undefined,
      names: { [type]: { name: o.preset.label, desc: o.preset.doc, category: o.category } } });
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
