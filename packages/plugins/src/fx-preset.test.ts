import { withDefaults } from '@tellcut/engine';
import { commonPlugin } from '@tellcut/plugin-common';
import { presetTypes, resolvePreset, type FxPreset } from './fx-preset.ts';

const preset: FxPreset = {
  preset: 1, type: 'fx.mintNotice', base: 'common.notify', label: 'Mint', doc: 'Notification',
  defaults: { w: 0.81, x: 0.47, paper: '#c5f8ee', grow: 'up' },
  sounds: Object.fromEntries(['buzz', 'recv', 'send', 'hush'].map(name => [`fx.mint_${name}`, { base: `common.${name}` }])),
};

test('the declaration references built-in blocks and sound implementations and keeps timeline parameters editable', () => {
  const { default: [type], sfx } = presetTypes(preset);
  expect(type.presetOf).toBe('common.notify');
  expect(type.presetDefaults).toEqual(preset.defaults);
  expect(withDefaults(type.params)).toMatchObject(preset.defaults);
  expect(withDefaults(type.params, { grow: 'down', x: 0.5 })).toMatchObject({ x: 0.5, w: 0.81, paper: '#c5f8ee', grow: 'down' });
  const original = commonPlugin.items!.find(t => t.type === preset.base)!;
  expect(withDefaults(original.params).x).toBe(0.5);
  expect(sfx?.length).toBe(4);
  for (const sound of sfx!) {
    const shared = commonPlugin.sfx!.find(s => s.type === sound.presetOf)!;
    expect(shared.type).toBe(preset.sounds![sound.type].base);
    expect(sound).toEqual({ ...shared, type: sound.type, presetOf: shared.type });
  }
  const ordinary = { default: [original] };
  expect(resolvePreset(ordinary as any)).toBe(ordinary);
});

test('unknown formats, block IDs, parameters, ranges and unsupported sound aliases fail before registration', () => {
  for (const change of [{ preset: 2 }, { type: 'fx../bad' }, { type: 'common.copy' }, { base: 'fx.something' },
    { defaults: { unknown: true } }, { defaults: { w: '0.9' } }, { defaults: { w: 1.1 } }, { defaults: { grow: 'left' } },
    { sounds: { 'fx.mintNotice': { base: 'common.recv' } } }, { sounds: { 'fx.sound': { base: 'fx.anything' } } }]) {
    expect(() => presetTypes({ ...preset, ...change } as FxPreset)).toThrow();
  }
});
