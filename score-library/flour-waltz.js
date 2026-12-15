// A chamber miniature in swung 4/4. Cello, viola and upper string, in scale degrees.
// The first four bars walk up the scale under a nearly stationary upper voice.
const trio = {
  1: [1, 5, 10], 2: [2, 6, 11], 3: [3, 5, 8],
  4: [4, 6, 8], 5: [5, 7, 9], 6: [6, 3, 8],
};
const main = [1, 2, 3, 4, 6, 2, 5, 5];
const middle = [4, 3, 2, 6, 4, 3, 2, 5];

// Breath marks are real rests. The clarinet hands the tune back to the strings
// for the second half of each phrase. Fields are beat, degree, length and accent.
const theme = [
  [[0.5, 6, 0.29, 0.39], [1, 8, 0.88, 0.5], [2, 10, 0.56, 0.54], [2.5, 9, 0.28, 0.4]],
  [[0, 8, 1.36, 0.5], [1.5, 6, 0.3, 0.4], [2, 4, 1.18, 0.44]],
  [], [],
  [[1, 8, 0.51, 0.46], [1.5, 9, 0.29, 0.35], [2, 10, 1.28, 0.51], [3.5, 5, 0.3, 0.36]],
  [[0, 4, 1.14, 0.43], [1.5, 6, 0.27, 0.36], [2, 9, 1.12, 0.49]],
  [], [],
];
const variation = [
  [[0, 11, 1.36, 0.46], [1.5, 10, 0.31, 0.39], [2, 8, 0.86, 0.44]],
  [[0.5, 5, 0.27, 0.35], [1, 8, 1.18, 0.44], [2.5, 5, 0.33, 0.38]],
  [], [], [],
  [[1.5, 3, 0.28, 0.37], [2, 5, 0.49, 0.43], [2.5, 8, 0.9, 0.46]],
  [[0, 6, 1.34, 0.42], [2, 4, 0.5, 0.41], [2.5, 2, 0.92, 0.34]],
  [],
];
const replies = {
  3: [[1.5, 5], [2, 8], [3, 10]],
  4: [[0.5, 8], [1, 6], [2.5, 4]],
  5: [[0.5, 9], [1, 7], [2.5, 5]],
  6: [[0, 8], [1.5, 6], [2, 3]],
  2: [[1, 6], [1.5, 8], [2, 9]],
};

const tau = 2 * Math.PI;
const hz = (n) => 440 * 2 ** ((n - 69) / 12);

// The pluck point sets the string harmonics. The same two body resonances colour
// all the pitches of one instrument, and the upper partials die away first.
function pizz(sr, r, e) {
  const cello = e.inst === 'cello';
  const f = hz(e.midi + 0.045 * (r() - 0.5));
  const len = e.dur + (cello ? 0.21 : 0.12);
  const out = new Float32Array(Math.ceil(len * sr));
  const body = cello ? 162 : 307, point = Math.PI * ((cello ? 0.18 : 0.14) + 0.1 * r());
  const resonance = (freq, center) => 1 / (1 + ((freq - center) / (center * 0.26)) ** 2);
  for (let h = 1; h <= 12 && h * f < Math.min(3100, sr * 0.44); h++) {
    const partial = f * h * (1 + 0.000065 * (h * h - 1));
    const surface = 0.7 + 0.54 * resonance(partial, body) + 0.33 * resonance(partial, 1.77 * body)
      + 0.27 * resonance(partial, 1820);
    let gain = surface * Math.sin(h * point) / (Math.sin(point) * h ** 1.46);
    const decay = Math.exp(-((cello ? 2.96 : 4.53) + 0.42 * h ** 1.67) / sr);
    const speed = tau * partial / sr;
    for (let i = 0; i < out.length; i++, gain *= decay) out[i] += gain * Math.sin(speed * i);
  }
  let rub = 0, wood = 0;
  const k = 1 - Math.exp(-tau * (cello ? 1850 : 2530) / sr);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    if (t < 0.075) {
      rub += k * (r() * 2 - 1 - rub);
      wood += k * (rub - wood);
      out[i] += (0.72 * wood + 0.17 * Math.sin(tau * body * t)) * (1 - t / 0.075) ** 3;
    }
    const env = Math.min(1, t / (cello ? 0.009 : 0.0045), (len - t) / (len - e.dur));
    out[i] *= env * (cello ? 0.5 : 0.41);
  }
  return out;
}

// Low clarinet register. Air before tone, then the odd harmonics open with
// the player's breath. The short notes barely have time to develop vibrato.
function reed(sr, r, e) {
  const f = hz(e.midi + (r() - 0.5) * 0.035), len = e.dur + 0.11;
  const out = new Float32Array(Math.ceil(len * sr));
  const attack = Math.min(e.dur * 0.35, 0.055 + r() * 0.037);
  const speed = 4.4 + 0.8 * r(), offset = r() * tau;
  const k = 1 - Math.exp(-tau * 2450 / sr), q = 1 - Math.exp(-tau * 550 / sr);
  let ph = 0, noise = 0, air = 0, low = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    noise += k * (2 * r() - 1 - noise);
    air += k * (noise - air);
    low += q * (air - low);
    const swell = Math.sin(Math.PI * t / len);
    const start = Math.min(1, t / attack), end = Math.min(1, (len - t) / 0.16);
    const pressure = start * end * (0.77 + 0.23 * swell + 0.024 * Math.sin(17 * t + offset));
    const vib = Math.sin(tau * speed * t + offset) * Math.min(1, t * 1.8);
    ph += tau * f / sr * (1 - 0.01 * (1 - start) ** 2 + 0.0019 * vib + 0.002 * low);
    const tone = Math.sin(ph) + 0.088 * Math.sin(2 * ph + 0.6)
      + pressure * (0.36 * Math.sin(3 * ph - 0.3) + 0.1 * Math.sin(5 * ph + 0.7) + 0.033 * Math.sin(7 * ph));
    const breath = (air - low) * (0.12 + 0.29 * (1 - start)) * Math.min(1, t / 0.013) * end;
    out[i] = 0.335 * (pressure * tone + breath);
  }
  return out;
}

// A palm and a fingertip excite different modes of the same wooden tabletop.
function table(sr, r, e) {
  const palm = e.inst === 'palm', len = palm ? 0.21 : 0.125;
  const out = new Float32Array(Math.ceil(len * sr));
  const f = 142 + r() * 9, k = 1 - Math.exp(-tau * (palm ? 760 : 1860) / sr);
  let noise = 0, tap = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr, ph = tau * f * t;
    noise += k * (2 * r() - 1 - noise);
    tap += k * (noise - tap);
    const low = (palm ? 0.57 : 0.14) * Math.sin(ph) * Math.exp(-24 * t);
    const top = (palm ? 0.09 : 0.29) * (Math.sin(ph * 2.19) + 0.61 * Math.sin(ph * 3.47)) * Math.exp(-54 * t);
    out[i] = Math.min(1, t / 0.003, (len - t) / 0.02) * (low + top + tap * 1.14 * Math.exp(-68 * t));
  }
  return out;
}

/** @type {import('@tellcut/media-node').Style} */
export default {
  id: 'flour-waltz',
  label: '麵粉小步舞',
  doc: '100 BPM 的四拍搖擺。大提琴和中提琴撥弦，低音域的單簧管隔幾拍接話，指尖在木桌上輕敲。適合料理、烘焙和小店日常。',
  defaults: { bpm: 100, key: 'D' },
  swing: 0.18,
  voices: { cello: pizz, viola: pizz, reed, palm: table, tap: table },
  build(c) {
    const out = [], last = c.bars - 1;
    const intro = c.bars >= 20 ? 4 : c.bars >= 8 ? 2 : 0;
    const drop = c.bars >= 16 ? 4 * Math.round(c.bars / 8) : -4;
    const pause = c.bars >= 28 ? 4 : 2;
    const bassNote = (d) => 36 + c.scaleNote(d, 3) % 12;
    for (let b = 0; b < c.bars; b++) {
      const opening = b < intro, sparse = b >= drop && b < drop + pause;
      const back = drop >= 0 && b >= drop + pause;
      const p = opening ? b : b - (back ? drop + pause : intro);
      const alt = p % 16 >= 8, slot = p % 8;
      const ending = b >= last - 3 && c.bars >= 8;
      const d = ending ? [4, 2, 5, 1][b - last + 3] : b === last ? 1 : b === last - 1 ? 5
        : sparse ? [6, 4, 2, 5][b - drop] : (alt ? middle : main)[slot];
      const [root, inner, top] = trio[d];
      const rest = sparse || opening || ending;
      const dynamics = sparse ? 0.84 : ending ? 0.91 : opening ? 0.93 : back ? 1.04 : 1;
      const vel = (v) => v * dynamics * (0.94 + c.rng() * 0.12);
      const at = (beat) => c.at(b, beat) + (beat ? c.rng() * 0.013 : 0);
      const bass = (beat, n, len, v) => out.push({
        t: at(beat), inst: 'cello', midi: bassNote(n), dur: len * c.beat, vel: vel(v), pan: -0.07,
      });
      const pluck = (beat, n, v, len = 0.55, delay = 0) => out.push({
        t: at(beat) + delay, inst: 'viola', midi: c.scaleNote(n, 3), dur: len * c.beat, vel: vel(v), pan: n > 7 ? 0.27 : -0.24,
      });
      const knock = (beat, v, inst = 'tap') => out.push({
        t: at(beat) + 0.014, inst, vel: vel(v), pan: inst === 'palm' ? 0.03 : 0.21,
      });
      if (b === last) {
        bass(0, 1, 2.7, 0.79);
        pluck(0, 5, 0.5, 2.5, 0.024);
        pluck(0, 8, 0.49, 2.4, 0.06);
        pluck(0, 10, 0.46, 2.2, 0.097);
        break;
      }
      bass(0, root, rest ? 1.56 : 1.12, 0.71);
      if (b === last - 1) {
        pluck(0.5, 9, 0.51);
        pluck(1, 7, 0.55);
        pluck(2, 4, 0.47, 0.96);
        bass(2, 5, 0.88, 0.5);
        knock(2, 0.35, 'palm');
        continue;
      }
      if (sparse) {
        pluck(0, inner, 0.47, 0.91, 0.038);
        if (b % 2) {
          knock(1, 0.4);
          knock(1.5, 0.27);
          pluck(2, top, 0.54, 1.4);
        } else {
          bass(2.5, root + 4, 0.64, 0.49);
          pluck(3, top, 0.48);
        }
        continue;
      }
      const line = !rest ? (alt ? variation : theme)[slot] : [];
      const response = !line.length && replies[d] && (ending || opening || slot !== 7);
      bass(slot % 2 ? 2.5 : 2, root + 4, 0.78, 0.53);
      if (opening && !b) {
        pluck(0, 5, 0.48, 0.9, 0.03);
        for (const [beat, n, len, v] of theme[0]) pluck(beat, n, v * 1.15, len);
      } else if (response) {
        pluck(0, inner, 0.41, 1.1, 0.022);
        for (const [beat, n] of replies[d]) pluck(beat, n, beat % 1 ? 0.47 : 0.6, beat % 1 ? 0.39 : 0.84);
      } else {
        pluck(slot % 2 ? 0.5 : 1, inner, 0.42);
        pluck(1, top, 0.41, 0.64, 0.023);
        pluck(3, inner, 0.39, 0.54);
        if (back || !line.length) pluck(3, top, 0.37, 0.62, 0.028);
      }
      for (const [beat, n, len, v] of line) out.push({
        t: at(beat) + 0.008, inst: 'reed', midi: c.scaleNote(n, 3), dur: c.beat * len, vel: vel(v), pan: 0.09,
      });
      if (!opening && !ending) {
        knock(1, 0.43, 'palm');
        knock(3, 0.45);
        if (slot === 3 || slot === 7) knock(3.5, 0.33);
        else if (back && c.rng() < 0.55) knock(1.5, 0.22);
      } else if (b % 2) knock(3, 0.34);
    }
    return out;
  },
};
