import { organic } from './organic.ts';

const sr = 48000;
const lengths: Record<string, number> = {
  shutter: 0.18, page: 0.42, slide: 1.1, pop: 0.12, buzz: 0.6, send: 0.2, recv: 0.6, hush: 0.45, tick: 0.04, ding: 1.2, whoosh: 0.5,
};
const render = (name: string, pitch?: number, duration = lengths[name]) =>
  organic(name, sr, new Float32Array(Math.round(duration * sr)), 94, pitch)!;
const power = (x: Float32Array) => x.reduce((s, v) => s + v * v, 0) / x.length;
const rms = (x: Float32Array, from: number, to: number) =>
  Math.sqrt(power(x.subarray(Math.round(sr * from), Math.round(sr * to))));

// A second-order Butterworth high-pass, applied twice for a steeper slope.
function treble(x: Float32Array, rate: number) {
  const w = 2 * Math.PI * 4000 / rate, a = Math.sin(w) / Math.SQRT2, c = Math.cos(w);
  const high = (audio: Float32Array) => {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return audio.map(v => {
      const y = ((1 + c) / 2 * (v - 2 * x1 + x2) + 2 * c * y1 - (1 - a) * y2) / (1 + a);
      x2 = x1; x1 = v; y2 = y1; y1 = y;
      return y;
    });
  };
  return power(high(high(x))) / power(x);
}

test.each(Object.keys(lengths))('%s keeps the source window, has headroom and varies only with the seed at fixed settings', name => {
  for (const rate of [44100, 48000]) {
    const original = new Float32Array(Math.round(lengths[name] * rate) + 1).fill(0.25);
    const sound = (seed: number) => organic(name, rate, original, seed)!;
    const a = sound(0), b = sound(0), c = sound(1);
    expect(a.length).toBe(original.length);
    expect(original.every(v => v === 0.25)).toBe(true);
    expect(a.every((v, i) => Number.isFinite(v) && v === b[i])).toBe(true);
    expect(a.some((v, i) => v !== c[i])).toBe(true);
    const peak = a.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
    if (name === 'shutter') expect(20 * Math.log10(peak / 0.56)).toBeCloseTo(-7.5, 5);
    else expect(peak).toBeGreaterThan(0.39);
    expect(peak).toBeLessThan(0.62);
    expect(Math.abs(a[0]) + Math.abs(a[a.length - 1])).toBe(0);
    expect(Math.abs(a.reduce((s, v) => s + v, 0) / a.length)).toBeLessThan(0.001);
    expect(treble(a, rate)).toBeLessThan(0.06);
  }
});

test('leaves other effects to the shared renderer', () => {
  expect(organic('typing', sr, new Float32Array(200), 1)).toBeUndefined();
});

test('the shutter opens and closes, the sheet turns and the card settles', () => {
  const shutter = render('shutter'), page = render('page'), slide = render('slide');
  const gap = rms(shutter, 0.038, 0.055);
  expect(rms(shutter, 0, 0.022)).toBeGreaterThan(3 * gap);
  expect(rms(shutter, 0.072, 0.094)).toBeGreaterThan(3 * gap);
  expect(rms(page, 0.15, 0.23)).toBeGreaterThan(2 * rms(page, 0.04, 0.1));
  expect(rms(page, 0.33, 0.36)).toBeGreaterThan(2 * rms(page, 0.295, 0.315));
  expect(rms(slide, 0.3, 0.45)).toBeGreaterThan(3 * rms(slide, 0, 0.05));
  expect(rms(slide, 0.82, 0.84)).toBeGreaterThan(3 * rms(slide, 0.78, 0.8));
});

test('motor pulses leave quiet gaps and the air sweep follows the requested duration', () => {
  const buzz = render('buzz', undefined, 3 * 0.34 - 0.08);
  for (const at of [0, 0.34, 0.68]) {
    expect(rms(buzz, at + 0.05, at + 0.2)).toBeGreaterThan(0.08);
    if (at < 0.68) expect(rms(buzz, at + 0.27, at + 0.33)).toBeLessThan(0.002);
  }
  for (const d of [0.1, 1.7]) {
    const whoosh = render('whoosh', undefined, d);
    expect(rms(whoosh, d * 0.4, d * 0.6)).toBeGreaterThan(3 * rms(whoosh, 0, d * 0.12));
  }
});

test('the outgoing sweep rises and the bubble pitch controls its falling tail', () => {
  function rate(x: Float32Array, from: number, to: number) {
    let cycles = 0;
    for (let i = Math.round(from * sr); i < Math.round(to * sr); i++) {
      if (x[i - 1] < 0 && x[i] >= 0) cycles++;
    }
    return cycles / (to - from);
  }
  const early = (x: Float32Array) => rate(x, 0.005, 0.03);
  const late = (x: Float32Array) => rate(x, 0.065, 0.10);
  const send = render('send'), pop = render('pop');
  expect(late(send)).toBeGreaterThan(1.3 * early(send));
  expect(late(pop)).toBeLessThan(0.85 * early(pop));
  expect(late(render('pop', 1200))).toBeGreaterThan(1.5 * late(render('pop', 600)));
});

test('the received notes rise a fifth, the muted notes fall and the bell follows scale steps', () => {
  // Compare the two notes at the same octave, isolating their sustained bodies.
  function level(x: Float32Array, at: number, hz: number) {
    let re = 0, im = 0;
    for (let i = Math.round(at * sr); i < (at + 0.055) * sr; i++) {
      const phase = 2 * Math.PI * hz * i / sr;
      re += x[i] * Math.cos(phase);
      im += x[i] * Math.sin(phase);
    }
    return Math.hypot(re, im);
  }
  for (const [pitch, f] of [[300, 300], [880, 440], [2500, 625]]) {
    const recv = render('recv', pitch);
    expect(level(recv, 0.02, f)).toBeGreaterThan(3 * level(recv, 0.02, f * 1.5));
    expect(level(recv, 0.16, f * 1.5)).toBeGreaterThan(3 * level(recv, 0.16, f));
  }
  const hush = render('hush');
  expect(level(hush, 0.02, 392)).toBeGreaterThan(3 * level(hush, 0.02, 261.5));
  expect(level(hush, 0.2, 261.5)).toBeGreaterThan(3 * level(hush, 0.2, 392));
  for (const f of [440, 440 * 2 ** (2 / 12)]) {
    const ding = render('ding', 2 * f);
    expect(level(ding, 0.09, f)).toBeGreaterThan(3 * level(ding, 0.09, 1.1 * f));
  }
});
