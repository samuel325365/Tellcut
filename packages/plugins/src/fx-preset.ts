// A library copy carries a small, versioned description, never an import of another project's implementation.
// Both Node and the browser resolve it against the copy of plugin-common shipped with the running Tellcut.
import type { ItemCtx, ItemType, ParamDef, SfxType } from '@tellcut/engine';
import { commonPlugin } from '@tellcut/plugin-common';

export interface FxPreset {
  preset: 1;
  type: string;
  base: string;
  label: string;
  doc: string;
  defaults: Record<string, unknown>;
  /** Project-local sound ids that earlier edits use can keep pointing at the same shared sounds. */
  sounds?: Record<string, { base: string; label?: string }>;
}

function accepts(def: ParamDef, value: unknown) {
  switch (def.type) {
    case 'number': return typeof value === 'number' && Number.isFinite(value) &&
      (def.min === undefined || value >= def.min) && (def.max === undefined || value <= def.max);
    case 'bool': return typeof value === 'boolean';
    case 'enum': return typeof value === 'string' && def.options.includes(value);
    case 'source-ref': case 'media-ref': return false; // media ids belong to a particular project
    case 'json': return true;
    default: return typeof value === 'string';
  }
}

const object = (x: unknown) => typeof x === 'object' && x !== null && !Array.isArray(x);
const aliasId = (x: string) => typeof x === 'string' && /^fx\.[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(x);

/** Validate and expand the declaration before loadFx applies the usual module rules, including collisions. */
export function presetTypes(p: FxPreset): { default: ItemType[]; sfx?: SfxType[] } {
  if (p.preset !== 1 || !aliasId(p.type) || typeof p.label !== 'string' || !p.label.trim() || typeof p.doc !== 'string' ||
      !object(p.defaults) || (p.sounds !== undefined && !object(p.sounds))) throw new Error('個人積木的預設格式不正確');
  const base = commonPlugin.items?.find(it => it.type === p.base);
  if (!base) throw new Error(`沒有共用積木 ${p.base}`);
  const defaults = p.defaults;
  for (const [key, value] of Object.entries(defaults)) {
    const d = base.params.find(it => it.key === key);
    if (!d || !accepts(d, value)) throw new Error(`${p.base} 的預設參數 ${key} 不適用`);
  }
  const sfx = Object.entries(p.sounds ?? {}).map(([type, alias]) => {
    const sound = commonPlugin.sfx?.find(it => it.type === alias?.base);
    if (!aliasId(type) || type === p.type || !sound || (alias.label !== undefined && typeof alias.label !== 'string'))
      throw new Error(`${type} 的共用音效設定不正確`);
    return { ...sound, type, label: alias.label || sound.label, presetOf: sound.type };
  });
  // A saved value is explicit even when a theme, a template or a sibling setting would choose another default.
  // A timeline override always wins. Some blocks consult item.params to distinguish authored and implicit values.
  const apply = (set: Record<string, unknown>) => ({ ...defaults, ...set });
  const item = (it: ItemCtx['item']) => ({ ...it, params: apply(it.params) });
  const ctx = (c: ItemCtx): ItemCtx => ({ ...c, item: item(c.item) });
  const type: ItemType = {
    ...base, type: p.type, label: p.label, doc: p.doc, presetOf: base.type, presetDefaults: defaults,
    params: base.params.map((d): ParamDef => Object.hasOwn(defaults, d.key)
      ? { ...d, default: defaults[d.key], theme: undefined, themeIfSet: undefined } as ParamDef : d),
    ...(base.defaultsFor && { defaultsFor: (set: Record<string, unknown>) => ({ ...base.defaultsFor!(apply(set)), ...defaults }) }),
    build: c => base.build(ctx(c)), draw: (c, state) => base.draw(ctx(c), state),
    ...(base.late && { late: (c: ItemCtx, state: unknown) => base.late!(ctx(c), state) }),
    ...(base.media && { media: (it, project, types) => base.media!(item(it), project, types) }),
  };
  return { default: [type], ...(sfx.length ? { sfx } : {}) };
}

export function resolvePreset(mod: { default?: FxPreset }) {
  return mod.default?.preset === undefined ? mod : presetTypes(mod.default);
}
