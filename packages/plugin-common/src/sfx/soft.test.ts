import { withDefaults, type SfxType } from '@tellcut/engine';
import { presetTypes } from '@tellcut/plugins';
import { commonSfx, renderCash, renderDing, renderPage, renderRecv, renderShutter, renderTyping } from './index.ts';

const by = (name: string) => commonSfx.find(s => s.type === `common.${name}`)!;
const same = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const soft = { texture: 'soft' };

// Capture the array passed to AudioBuffer.set to check cache identity across contexts.
function played(sound: SfxType, sampleRate: number, params: Record<string, unknown> = {}) {
  let samples!: Float32Array;
  const node = () => ({ connect() {}, start() {}, gain: { value: 0 } });
  const ctx = {
    sampleRate, currentTime: 0, createGain: node, createBufferSource: node,
    createBuffer: () => ({ getChannelData: () => ({ set: (x: Float32Array) => { samples = x; } }) }),
  };
  sound.synth(ctx as any, { out: node(), verb: node(), noise: null } as any, 0, withDefaults(sound.params, params));
  return samples;
}

test.each([44100, 48000])('classic audio stays sample-exact when soft playback is interleaved at %i Hz', sr => {
  const cases: [string, Record<string, unknown>, Float32Array][] = [
    ['shutter', {}, renderShutter(sr)], ['page', {}, renderPage(sr)], ['recv', { pitch: 633 }, renderRecv(sr, 633)],
    ['ding', { pitch: 880, step: 4 }, renderDing(sr, 880 * 2 ** (7 / 12))],
    ['typing', { dur: 0.65 }, renderTyping(sr, 0.65)], ['cash', { coins: true }, renderCash(sr, true)],
  ];
  for (const [name, p, reference] of cases) {
    const s = by(name), classic = played(s, sr, p), first = played(s, sr, { ...soft, ...p });
    expect(same(first, reference), name).toBe(false);
    expect(played(s, sr, { ...p, texture: 'soft', take: 1 }) === first, name).toBe(true);
    expect(same(classic, reference), name).toBe(true);
    expect(same(played(s, sr, { ...p, texture: 'classic', take: 16 }), reference), name).toBe(true);
  }
});

test.each([44100, 48000])('all common sounds offer distinct, bounded soft takes at %i Hz', sr => {
  expect(commonSfx).toHaveLength(51);
  for (const s of commonSfx) {
    const p = withDefaults(s.params);
    expect(p, s.type).toMatchObject({ texture: 'classic', take: 1 });
    const a = played(s, sr, soft), b = played(s, sr, { ...soft, take: 16 });
    expect(same(a, b), s.type).toBe(false);
    for (const x of [a, b]) {
      expect(Math.abs(x.length - sr * s.duration(p)), s.type).toBeLessThan(2);
      expect(Math.abs(x[0]) + Math.abs(x[x.length - 1]), s.type).toBeLessThan(0.001);
      const peak = x.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
      expect(peak, s.type).toBeGreaterThan(0.03);
      expect(peak, s.type).toBeLessThanOrEqual(0.621);
      expect(Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length), s.type).toBeLessThan(0.21);
    }
  }
});

test('soft options drive the original controls and aliases share the corresponding cached sound', () => {
  const { sfx } = presetTypes({
    preset: 1, type: 'fx.mintNotice', base: 'common.notify', label: 'Mint', doc: 'Notification', defaults: {},
    sounds: { 'fx.mint_recv': { base: 'common.recv' } },
  });
  const alias = sfx![0];
  expect(alias.type).toBe('fx.mint_recv');
  expect(withDefaults(alias.params)).toMatchObject({ texture: 'classic', take: 1 });
  for (const sr of [44100, 48000]) {
    const params = { ...soft, take: 4, pitch: 660 };
    const recv = played(by('recv'), sr, params);
    expect(played(alias, sr, params) === recv).toBe(true);
    expect(same(recv, played(by('recv'), sr, { ...params, pitch: 880 }))).toBe(false);
    const ding = (step: number) => played(by('ding'), sr, { ...soft, pitch: 960, step, scale: 'pentatonic' });
    expect(same(ding(3), played(by('ding'), sr, { ...soft, pitch: 960 * 2 ** (7 / 12) }))).toBe(true);
    expect(same(ding(3), ding(0))).toBe(false);
    expect(played(by('clink'), sr, { ...soft, glass: true }).length).toBe(Math.ceil(0.9 * sr));
    expect(Math.abs(played(by('buzz'), sr, { ...soft, pulses: 4 }).length - 1.28 * sr)).toBeLessThan(2);
  }
});
