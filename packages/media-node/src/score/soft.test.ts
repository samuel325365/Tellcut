import { generateScore } from './index.ts';
import { phrasing, tameAttacks } from './soft.ts';

test('soft score keeps every bar and cue in time and plays simultaneous notes together', () => {
  const notes = [0, 0.5, 0.5, 1.17, 2, 3, 4].map(t => ({ t, inst: 'bell', vel: 0.55, pan: 0 }));
  const result = phrasing(notes, 3, 2, [1.17]);
  expect(result.map(e => e.t).filter(t => [0, 1.17, 2, 4].includes(t))).toEqual([0, 1.17, 2, 4]);
  expect(result[1].t).toBe(result[2].t);
  expect(result[1].t).not.toBe(0.5);
  expect(result.every((e, i) => Math.abs(e.t - notes[i].t) < 0.01)).toBe(true);
});

test('the presence filter reduces a bright note more than a low one and keeps stereo balance', () => {
  function gain(hz: number) {
    const x = Float32Array.from({ length: 24000 }, (_, i) => 0.2 * Math.sin(2 * Math.PI * i * hz / 48000));
    const y = x.map(v => 0.5 * v);
    tameAttacks(x, y, 48000);
    expect(y.every((v, i) => Math.abs(v - x[i] * 0.5) < 1e-6)).toBe(true);
    return Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length / 0.02);
  }
  expect(gain(160)).toBeGreaterThan(0.98);
  expect(gain(3600)).toBeLessThan(0.73);
});

test('soft rendering is reproducible and opt-in with unchanged legacy score metadata and samples', () => {
  const opts = { style: 'pluck', length: 6, seed: 11, sampleRate: 22050 };
  const normal = generateScore(opts), classic = generateScore({ ...opts, tone: 'classic' });
  const soft = generateScore({ ...opts, tone: 'soft' }), again = generateScore({ ...opts, tone: 'soft' });
  expect(normal.info).toEqual(classic.info);
  expect(soft.info).toEqual({ ...classic.info, tone: 'soft' });
  expect(normal.L.every((v, i) => v === classic.L[i])).toBe(true);
  expect(soft.L.every((v, i) => v === again.L[i])).toBe(true);
  expect(soft.L.some((v, i) => v !== normal.L[i])).toBe(true);
  expect(() => generateScore({ ...opts, tone: 'other' as any })).toThrow('classic');
});
