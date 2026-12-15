// 雨停的車窗 · F major. A left hand in tenths, a short right hand phrase,
// and a low answering line. The last reprise goes back to a single piano.
const tau = 2 * Math.PI;
function felt(sr, r, e) {
  const f = 440 * 2 ** ((e.midi - 69) / 12), x = new Float32Array(Math.ceil(sr * e.dur));
  const detune = 0.0008 + r() * 0.0008, stretch = 0.00012 + f / 5400000;
  // Coupled piano strings settle at slightly different rates under the felt.
  const partials = [1, 0.49, 0.28, 0.12, 0.074, 0.034, 0.02, 0.014];
  for (let j = 0; j < partials.length; j++) {
    const h = j + 1, freq = f * h * Math.sqrt(1 + stretch * h * h);
    if (freq > 0.43 * sr) break;
    const w = tau * freq / sr, w2 = w * (1 + detune);
    const k = 2 * Math.cos(w), k2 = 2 * Math.cos(w2);
    let a = Math.sin(w), a0 = 0, b = Math.sin(w2), b0 = 0;
    const d = Math.exp(-(0.64 + f / 1010 + j * 0.43 + j * j * 0.094) / sr);
    let g = partials[j] * (0.94 + r() * 0.12);
    for (let i = 0; i < x.length; i++) {
      x[i] += g * (a * 0.69 + b * 0.31);
      const t = k * a - a0, u = k2 * b - b0;
      a0 = a; b0 = b; a = t; b = u; g *= d;
    }
  }
  const attack = 0.006 + r() * 0.004;
  let thump = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr, left = (x.length - 1 - i) / sr;
    if (t < 0.09 || left < 0.09) {
      thump += (1 - Math.exp(-tau * 820 / sr)) * (r() * 2 - 1 - thump);
      x[i] += thump * (0.42 * Math.exp(-t * 42) + 0.095 * Math.exp(-left * 40));
    }
    x[i] *= 0.46 * Math.min(1, t / attack) * Math.min(1, left / 0.17);
  }
  return x;
}
function cello(sr, r, e) {
  const x = new Float32Array(Math.ceil(sr * e.dur)), f = 440 * 2 ** ((e.midi - 69) / 12);
  const rate = 4.5 + r(), depth = 0.0016 + 0.0017 * r(), bow = 0.15 + 0.16 * r();
  let v = 0, noise = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr, p = i / x.length;
    const gain = Math.min(1, t / bow, (x.length - 1 - i) / (sr * 0.34));
    const change = depth * Math.min(1, t * 2.1) * Math.sin(tau * (rate * t + 0.16 * p * p)) - 0.004 * Math.exp(-t * 18);
    v += tau * f * (1 + change) / sr;
    noise += 0.16 * (r() * 2 - 1 - noise);
    const body = Math.sin(v) + 0.53 * Math.sin(2 * v) + 0.31 * Math.sin(3 * v) + 0.15 * Math.sin(4 * v) + 0.081 * Math.sin(5 * v);
    x[i] = gain * (0.28 + 0.12 * Math.sin(Math.PI * p)) * (body + 0.045 * noise);
  }
  return x;
}

const verse = [
  [1, [[0.5, 3, 1.5], [2, 5, 0.65], [2.75, 6, 1.3]]],
  [5, [[0.25, 5, 2.8], [3.5, 2, 0.65]]],
  [6, [[0, 3, 1.5], [1.5, 2, 0.75], [2.25, 1, 1.9]]],
  [4, [[1, 3, 0.78], [1.75, 1, 2.3]]],
  [2, [[0.5, 2, 1], [1.5, 4, 1.5], [3, 6, 1.3]]],
  [3, [[0.5, 5, 1.3], [2, 3, 2.2]]],
  [4, [[1, 1, 1.3], [2.5, 3, 0.65], [3.25, 2, 1.3]]],
  [5, [[0.75, 0, 2.2]]],
];
const chorus = [
  [6, [[0, 8, 2.3], [2.5, 7, 0.65], [3.25, 6, 1.3]]],
  [3, [[0.75, 5, 2.8]]],
  [4, [[0.25, 6, 1.3], [1.75, 5, 0.78], [2.5, 3, 1.5]]],
  [1, [[0.5, 3, 1.3], [2, 1, 2.2]]],
  [2, [[0, 4, 1.3], [1.5, 6, 1.5], [3, 8, 1.3]]],
  [6, [[0.5, 6, 1.5], [2.25, 5, 1.9]]],
  [4, [[0, 4, 1.5], [1.75, 3, 1], [3, 1, 1.3]]],
  [5, [[0.5, 2, 2.8]]],
];
export default {
  id: 'window-keys', label: '雨停的車窗', defaults: { bpm: 80, key: 'F' }, swing: 0,
  doc: '一段有呼吸的毛氈鋼琴，低音弦樂接過旋律，再回到獨奏。適合城市散步、火車上的風景、旅行手札與回望。',
  voices: { felt, cello },
  build(c) {
    const out = [], r = c.rng;
    for (let b = 0; b < c.bars; b++) {
      const j = b % 8, end = b === c.bars - 1, pre = b === c.bars - 2;
      const lift = b % 24 >= 8 && b % 24 < 16, answer = b % 24 >= 16;
      const [root, line] = end ? verse[0] : pre ? verse[7] : (lift ? chorus : verse)[j];
      const weight = (lift ? 1.11 : answer ? 0.92 : 1) * (0.92 + 0.09 * Math.sin(Math.PI * j / 7));
      function play(p, deg, oct, dur, vel, bow = false) {
        const t = c.at(b, p) + (p === 0 ? 0 : 0.012 * Math.sin(p * 2 + b) + 0.019 * r());
        out.push({ t, inst: bow ? 'cello' : 'felt', midi: c.scaleNote(deg, oct), dur: dur * c.beat,
          vel: vel * weight * (0.94 + r() * 0.12), pan: bow ? 0.27 : oct < 4 ? -0.24 : 0.055 });
      }
      play(0, root, 2, end ? 4.8 : 3.75, 0.55);
      if (end) {
        [5, 10, 12, 16].forEach((d, k) => play(0.08 + k * 0.078, d, 2, 4.3, 0.39));
        play(0.75, 1, 4, 4.2, 0.68);
        continue;
      }
      play(j % 2 ? 0.75 : 0.5, root + 4, 2, 2.8, 0.36);
      play(lift ? 1 : 1.5, root + 9, 2, 2.2, 0.29);
      if (lift && j % 2 === 0) play(2.5, root + 7, 2, 1.5, 0.31);
      if (pre || j === 7) {
        play(1, 2, 4, 2.3, 0.55);
        if (!pre) play(3.5, 0, 4, 0.65, 0.37);
        continue;
      }
      if (answer && j < 4) {
        for (const [p, degree, d] of line) play(p, degree, 3, d + 0.23, 0.68, true);
        if (j === 1 || j === 3) play(2.5, root + 2, 4, 1.9, 0.37);
      } else {
        if (lift) play(0, [6, 5, 4, 3, 2, 3, 4][j], 3, 4.2, 0.36, true);
        for (const [p, degree, d] of line) play(p, degree, 4, d, d > 1.3 ? 0.77 : 0.6);
        if (b >= 24 && j === 1) play(2.5, 4, 4, 0.78, 0.44);
      }
    }
    return out;
  },
};
