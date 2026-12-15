// 港灣午後 · two nylon guitars, thumb bass and a brush against the side of the box.
const tau = 2 * Math.PI;
function string(sr, r, e, bass, thumb) {
  const x = new Float32Array(Math.ceil(e.dur * sr));
  const f = 440 * 2 ** ((e.midi - 69) / 12);
  const point = (thumb ? 0.27 : 0.17) + 0.048 * r();
  // Different picking points cancel different harmonics. Let the trebles die first.
  for (let h = 1; h <= (bass ? 6 : 10); h++) {
    const freq = f * h * Math.sqrt(1 + h * h * 0.000038);
    if (freq > sr * 0.44) break;
    const w = tau * freq / sr, k = 2 * Math.cos(w);
    const decay = Math.exp(-(1.35 + f / 1100 + h * (bass ? 1.25 : 0.55) + 0.084 * h * h) / sr);
    let prev = 0, v = Math.sin(w);
    let level = Math.sin(Math.PI * point * h) / (Math.sin(Math.PI * point) * h ** (thumb ? 1.68 : 1.47));
    for (let i = 0; i < x.length; i++) {
      x[i] += v * level;
      const next = k * v - prev;
      prev = v; v = next; level *= decay;
    }
  }
  let noise = 0;
  const attack = bass ? 0.009 : 0.0035 + r() * 0.002;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    if (t < 0.09) {
      noise += 0.23 * (r() * 2 - 1 - noise);
      x[i] += (0.33 * noise + 0.19 * Math.sin(tau * (bass ? 92 : 198) * t)) * Math.exp(-65 * t);
    }
    x[i] *= 0.46 * Math.min(1, t / attack, (x.length - 1 - i) / (sr * 0.065));
  }
  return x;
}
function palm(sr, r, e) {
  const x = new Float32Array(Math.floor(sr * 0.19));
  let a = 0, b = 0;
  const f = 160 + 24 * r();
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    a += (1 - Math.exp(-tau * 2400 / sr)) * (r() * 2 - 1 - a);
    b += (1 - Math.exp(-tau * 470 / sr)) * (a - b);
    x[i] = Math.min(1, t / 0.002) * Math.exp(-46 * t) * (1.6 * (a - b) + 0.46 * Math.sin(tau * f * t));
  }
  return x;
}

// Root, close upper voicing, melodic answer as [beat, degree, sustain].
const A = [
  [1, [3, 5, 7], [[0.5, 5, 1], [1.5, 6, 0.5], [2, 5, 0.5], [2.5, 3, 1.6]]],
  [6, [1, 3, 5], [[1.5, 2, 0.5], [2, 3, 1.4]]],
  [2, [4, 6, 8], [[0, 4, 0.75], [1, 3, 0.5], [1.5, 2, 1.6], [3.5, 4, 0.5]]],
  [5, [2, 4, 7], [[0, 2, 1.4], [2.5, 7, 0.5], [3, 6, 0.5], [3.5, 5, 1]]],
  [3, [3, 5, 7], [[1, 3, 0.5], [1.5, 5, 0.75], [2.5, 7, 1.4]]],
  [6, [1, 3, 5], [[0, 8, 1.6], [2.5, 6, 0.5], [3, 5, 0.75]]],
  [4, [1, 3, 6], [[0.5, 4, 0.5], [1, 3, 1.4], [2.5, 2, 1.4]]],
  [5, [2, 4, 7], [[0.5, 2, 1], [1.5, 0, 1.6]]],
];
const B = [
  [4, [3, 6, 8], [[0, 8, 1.6], [2.5, 7, 0.5], [3, 6, 1]]],
  [3, [2, 5, 7], [[0.5, 7, 0.75], [1.5, 5, 1.6]]],
  [2, [1, 4, 6], [[0, 6, 0.75], [1, 4, 1.4], [3.5, 3, 0.5]]],
  [1, [3, 5, 7], [[0, 5, 1.6]]],
];
export default {
  id: 'coast-nylon', label: '港灣午後', defaults: { bpm: 100, key: 'D' }, swing: 0.025,
  doc: '兩把尼龍弦吉他一問一答，拇指低音與掌心輕拍，間奏抽掉節奏。適合海岸旅行、老城散步與慢生活。',
  voices: {
    finger: (s, r, e) => string(s, r, e, false, false),
    thumb: (s, r, e) => string(s, r, e, false, true),
    upright: (s, r, e) => string(s, r, e, true, true),
    palm,
  },
  build(c) {
    const out = [], r = c.rng, beat = c.beat;
    for (let b = 0; b < c.bars; b++) {
      const last = b === c.bars - 1, cadence = b === c.bars - 2, bridge = b % 24 >= 16;
      const [root, chord, line] = last ? A[0] : cadence ? A[7] : bridge ? B[b % 4] : A[b % 8];
      const sparse = b < 2 || (bridge && b % 8 < 4) || cadence;
      const vol = (sparse ? 0.88 : 1) * (0.97 + 0.06 * Math.sin(b * Math.PI / 4));
      function note(p, inst, degree, oct, dur, vel, pan, late = 0) {
        const t = c.at(b, p) + (p === 0 && late === 0 ? 0 : (r() - 0.5) * 0.012 + late);
        out.push({ t, inst, midi: c.scaleNote(degree, oct), dur: dur * beat, vel: vol * vel * (0.95 + 0.1 * r()), pan });
      }
      const oct = c.scaleNote(root, 2) > 61 ? 1 : 2;
      note(0, 'upright', root, oct, last ? 3.8 : 1.6, 0.64, -0.02);
      if (last) {
        [3, 5, 8, 9, 10].forEach((d, j) => note(0.036 * j, 'thumb', d, 3, 3.8, 0.34, -0.22));
        note(0.5, 'finger', 1, 4, 3.4, 0.61, 0.14);
        continue;
      }
      if (!sparse) {
        note(2, 'upright', root > 3 ? root - 3 : root + 4, oct, 1.35, 0.46, 0, 0.008);
        for (const p of b % 4 === 3 ? [1, 2.5, 3.5] : b % 3 ? [1, 3] : [1.5, 3]) {
          out.push({ t: c.at(b, p) + 0.006 + r() * 0.011, inst: 'palm', vel: 0.12 + r() * 0.06, pan: -0.27 });
        }
      }
      const strums = sparse ? [0.5, 2.5] : [[0, 1.5, 3], [0.5, 2, 3.5], [0, 1, 2.5], [0.5, 2]][b % 4];
      strums.forEach((p, k) => {
        const up = p % 1 !== 0;
        chord.forEach((d, j) => {
          if (k && j === 1 && r() < 0.38) return;
          note(p, 'thumb', d, 3, sparse ? 1.6 : k ? 0.69 : 1, (k ? 0.24 : 0.32) * (j === 2 ? 0.85 : 1), -0.34, 0.008 + (up ? 2 - j : j) * (sparse ? 0.044 : 0.011));
        });
      });
      for (const [p, d, sustain] of line) {
        if (b % 24 === 11 && p >= 2.5) continue;
        note(p, 'finger', d, 4, sustain, p % 1 ? 0.59 : 0.7, 0.21, 0.012);
      }
      if (!cadence && b % 24 === 9) note(3.5, 'finger', 5, 4, 0.5, 0.43, 0.21);
    }
    return out;
  },
};
