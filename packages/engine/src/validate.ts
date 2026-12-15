// Cross-checks plugin params against the project: media refs inside params must name a declared source.
import { allItems, type Project, type SceneItem } from './schema.ts';
import type { ItemType } from './plugin.ts';
import { withDefaults, type Registry } from './registry.ts';
import { audibleTracks, soundFilePath } from './audio/plan.ts';

/** Problems with the media an item's params point at (empty = fine). */
export function itemMediaIssues(type: ItemType, item: SceneItem, project: Project, types?: (type: string) => ItemType | undefined): string[] {
  if (!type.media) return [];
  let m: { videos: Array<{ source: string }>; stills: Array<{ source: string }>; peaks?: string[] };
  try { m = type.media({ ...item, params: withDefaults(type.params, item.params) }, project, types); }
  catch (e) { return [`media(): ${(e as Error)?.message ?? e}`]; }
  const bad = new Set([...[...m.videos, ...m.stills].map((r) => r.source), ...(m.peaks ?? [])].filter((s) => !Object.hasOwn(project.sources, s)));
  return [...bad].map((s) => `unknown source "${s}"`);
}

/** File effects go through the media resolver. Only synthesised effects need a registered sound. */
export function unknownSounds(project: Project, registry: Pick<Registry, 'sfx'>) {
  return audibleTracks(project).flatMap(t => t.kind === 'sfx'
    ? t.items.filter(it => !it.muted && !soundFilePath(it) && !registry.sfx(it.type)) : []);
}

/** Check visual references and reject unmapped sound effects before export silently loses them. */
export function mediaIssues(project: Project, registry: Registry): string[] {
  const issues = allItems(project).flatMap(({ track, item }) => {
    if (track.kind !== 'scene' && track.kind !== 'overlay') return [];
    const it = item as SceneItem, type = registry.item(it.type);
    return type ? itemMediaIssues(type, it, project, (t) => registry.item(t)).map((m) => `Item "${it.id}" (${it.type}): ${m}`) : [];
  });
  return issues.concat(unknownSounds(project, registry).map(it => `Item "${it.id}": unknown sound effect "${it.type}"`));
}
