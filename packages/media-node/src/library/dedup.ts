// Identity for suggesting reuse. Old entries stay available by slug, including intentional forks.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ItemType, Plugin, SfxType } from '@tellcut/engine';
import { TELLCUT_ROOT } from '../paths.ts';
import { loadStyles, SCORE_LIBRARY } from '../score/local.ts';
import { STYLES, composeEvents, type Style } from '../score/styles.ts';
import * as synth from '../score/synth.ts';
import { loadEntry } from './plugin.ts';
import { stylesDir, writeJsonFile, type BlockEntry, type StyleEntry } from './store.ts';

function fingerprint(value: unknown): string {
  const text = JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]])) : v);
  return createHash('sha256').update(text).digest('hex');
}

/** A new name or a change in key order alone makes no new look. Include the attached sounds, which may be a reason to save it. */
export function blockKey(item: ItemType, sounds: SfxType[] = []): string {
  if (!item.presetOf && !item.type.startsWith('common.')) return item.type;
  // Setting even the nominal default can override a theme. Omitted parameters must stay distinguishable.
  return fingerprint([item.presetOf ?? item.type, item.presetDefaults ?? {}, sounds.map((s) => s.presetOf ?? s.type).sort()]);
}

export async function equivalentPreset(root: string, entries: BlockEntry[], fx: Plugin) {
  const item = fx.items?.[0];
  if (!item?.presetOf || fx.items?.length !== 1) return;
  if (!Object.keys(item.presetDefaults ?? {}).length && !fx.sfx?.length) {
    const base = item.presetOf;
    return { slug: base, name: base, types: [base], equivalent: base };
  }
  const key = blockKey(item, fx.sfx);
  for (const e of entries) {
    if (e.types.length !== 1 || e.types[0].presetOf !== item.presetOf) continue;
    const other = await loadEntry(root, e);
    const block = other.plugin.items?.[0];
    if (block && !other.errors.length && blockKey(block, other.plugin.sfx) === key)
      return { slug: e.slug, name: e.types[0].name, types: [block.type], equivalent: block.type };
  }
}

/** Two cheap note probes instead of full renders. Equal probes suggest the same arrangement; they never authorize removal. */
export function arrangementKey(style: Style): string {
  try {
    const probes = [[8, 11], [17, 337]].map(([bars, seed]) =>
      composeEvents(style, { ...style.defaults, bars, rng: synth.rng(seed) }));
    // Sample each instrument once. Function source varies across TS loaders and misses changes in captured helpers.
    const voices = Object.entries(style.voices ?? {}).map(([name, fn]) => {
      const note = probes[1].find(e => e.inst === name) ?? probes[0].find(e => e.inst === name);
      if (!note) return [name, 'unused'];
      const wave = fn(24000, synth.rng(13), { ...note }, synth);
      return [name, createHash('sha256').update(new Uint8Array(wave.buffer, wave.byteOffset, wave.byteLength)).digest('hex')];
    }).sort();
    return fingerprint([style.defaults, style.swing, style.scale, voices, probes]);
  } catch {
    // A style tuned for specific cues or song lengths still works on its own terms.
    return 'uncompared:' + style.id;
  }
}

interface StyleSummary { id: string; label: string; doc: string; defaults: Style['defaults'] }
const describe = ({ id, label, doc, defaults }: Style): StyleSummary => ({ id, label, doc: doc ?? '', defaults });

/** Cache only the shared styles' discovery data. Loading a style for a film still validates the actual module. */
async function sharedArrangements(): Promise<{ key: string; style: StyleSummary }[]> {
  const cache = join(TELLCUT_ROOT, '.cache', 'shared-arrangements-v1.json');
  let stamp = '';
  try {
    const sources = readdirSync(SCORE_LIBRARY).filter(f => f.endsWith('.js')).sort().map(f => join(SCORE_LIBRARY, f));
    const engine = ['styles', 'theory', 'synth', 'local'].map(f => new URL('../score/' + f + '.ts', import.meta.url));
    stamp = fingerprint([...sources, ...engine, new URL(import.meta.url)].map(file => {
      const s = statSync(file);
      return [String(file), s.size, s.mtimeMs, s.ctimeMs];
    }));
    const previous = JSON.parse(readFileSync(cache, 'utf8'));
    if (previous?.stamp === stamp && Array.isArray(previous.rows) &&
        previous.rows.every((r: any) => typeof r?.key === 'string' && r.style?.id && r.style?.defaults)) return previous.rows;
  } catch { /* Rebuild a missing or unreadable cache. */ }
  const shared = await loadStyles([SCORE_LIBRARY]);
  const rows = [...Object.values(STYLES), ...Object.values(shared.styles)].map(s => ({ key: arrangementKey(s), style: describe(s) }));
  if (stamp && !shared.errors.length) {
    try { mkdirSync(dirname(cache), { recursive: true }); writeJsonFile(cache, { stamp, rows }); } catch { /* optional cache */ }
  }
  return rows;
}

/** The first member of each group is the shared version where one exists. */
export async function styleGroups(root: string, entries: StyleEntry[]) {
  const shared = await sharedArrangements();
  const own = entries.length ? await loadStyles([stylesDir(root)]) : undefined;
  const groups = new Map<string, { style: StyleSummary; entry?: StyleEntry }[]>();
  function add(key: string, style: StyleSummary, entry?: StyleEntry) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push({ style, entry });
  }
  for (const { key, style } of shared) add(key, style);
  for (const entry of entries) {
    const style = own?.styles[entry.id];
    if (style) add(arrangementKey(style), describe(style), entry);
  }
  return groups;
}
