import { rng } from './synth.ts';
import type { ScoreEvent } from './styles.ts';

const light = new Set(['hat', 'openHat', 'shaker', 'clap']);
const glass = new Set(['bell', 'marimba', 'pluck', 'pulse']);

/** Keep the edit grid, unisons and picture cues. Relax only the notes between anchors.
 * Independent random stream so choices in the style and the instruments are unchanged. */
export function phrasing(events: ScoreEvent[], seed: number, bar: number, cues: number[]) {
  const r = rng(seed * 2819 + 71);
  let last = -Infinity, shift = 0;
  return events.map(e => {
    if (e.t !== last) {
      last = e.t;
      const grid = Math.round(e.t / bar) * bar;
      const distance = cues.reduce((d, t) => Math.min(d, Math.abs(t - e.t)), Math.abs(grid - e.t));
      shift = distance < 0.01 ? 0 : (r() - 0.32) * Math.min(0.014, bar * 0.004);
    }
    const trim = light.has(e.inst) ? 0.71 : glass.has(e.inst) ? 0.88 : 1;
    const phrase = 1 + 0.044 * Math.sin(Math.PI * e.t / (bar * 2));
    return { ...e, t: e.t + shift, vel: e.vel * trim * phrase * (0.945 + 0.11 * r()) };
  }).sort((a, b) => a.t - b.t);
}

// A broad band centred on 3.6 kHz. The stereo-linked envelope reduces the
// resonant part of a strike, leaving more air in quieter gaps.
function band(sr: number) {
  const w = 2 * Math.PI * Math.min(3600 / sr, 0.32);
  const a = Math.sin(w) / 1.65, k = 1 / (1 + a), b = 2 * Math.cos(w);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x: number) => {
    const y = (a * (x - x2) + b * y1 - (1 - a) * y2) * k;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

export function tameAttacks(L: Float32Array, R: Float32Array, sr: number) {
  const left = band(sr), right = band(sr);
  const attack = 1 - Math.exp(-1 / (0.0015 * sr)), release = 1 - Math.exp(-1 / (0.075 * sr));
  const cutoff = 1 - Math.exp(-2 * Math.PI * 6500 / sr);
  let env = 0, l = 0, r = 0;
  for (let i = 0; i < L.length; i++) {
    const a = left(L[i]), b = right(R[i]), v = Math.max(Math.abs(a), Math.abs(b));
    env += (v - env) * (v > env ? attack : release);
    const depth = 0.11 + 0.35 * env / (env + 0.045);
    const x = L[i] - depth * a, y = R[i] - depth * b;
    l += cutoff * (x - l); r += cutoff * (y - r);
    L[i] = 0.46 * x + 0.54 * l;
    R[i] = 0.46 * y + 0.54 * r;
  }
}
