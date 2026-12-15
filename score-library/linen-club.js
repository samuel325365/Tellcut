// A small rhythm section in G. Degrees are relative to the tonic, 1 = G3 here.
// The bass plays the roots, leaving the guitarist free to move the top voice by step.
const verse = [1, 3, 4, 5, 1, 6, 2, 5];
const bridge = [4, 3, 2, 6, 4, 3, 2, 5];
const shapes = {
  1: [3, 5, 6, 9], 2: [4, 6, 8, 10], 3: [3, 5, 7, 9],
  4: [4, 6, 8, 10], 5: [2, 4, 7, 9], 6: [3, 5, 6, 8],
};

// The second guitar answers the bass. Each tuple gives sixteenth, degree, length in beats, accent.
const call = [[6, 5, 0.2, 0.46], [7, 6, 0.58, 0.59], [10, 8, 0.78, 0.62]];
const answer = [[3, 7, 0.44, 0.52], [5, 5, 0.23, 0.42], [8, 3, 0.92, 0.58]];
const reply = [[2, 9, 0.19, 0.45], [3, 7, 0.74, 0.58], [9, 5, 0.21, 0.42], [10, 3, 0.58, 0.52]];
const turn = [[8, 8, 0.32, 0.53], [10, 6, 0.54, 0.46], [13, 5, 0.52, 0.42]];
const climb = [[2, 6, 0.93, 0.55], [7, 8, 0.2, 0.4], [8, 9, 0.71, 0.5], [12, 10, 0.77, 0.55]];
const fall = [[0, 9, 1.28, 0.5], [7, 7, 0.32, 0.42], [10, 5, 0.83, 0.45]];

const tau = 2 * Math.PI;

// Model the string's velocity at a magnetic pickup. A triangular displacement at the
// pick and a second sampling point under the neck give each stroke its own spectral notches.
function string(sr, r, e) {
  const bass = e.inst === 'bass', solo = e.inst === 'neck';
  const f = 440 * 2 ** ((e.midi - 69 + 0.04 * r() - 0.02) / 12);
  const pick = (bass ? 0.21 : solo ? 0.16 : 0.105) + 0.055 * r();
  const pickup = (bass ? 0.235 : 0.26) + 0.022 * r();
  const scale = Math.sin(Math.PI * pick) * Math.sin(Math.PI * pickup);
  const dur = e.dur, release = bass ? 0.046 : solo ? 0.14 : 0.072;
  const out = new Float32Array(Math.ceil(sr * (dur + release)));
  const cutoff = bass ? 700 : solo ? 1730 : 2200;
  const damp = bass ? 1.8 : solo || dur > 0.4 ? 1.35 : 4.4;
  const bend = (solo ? 0.016 : 0.009) * (0.65 + r() * 0.7);
  const phase = new Float32Array(out.length);
  for (let i = 0; i < phase.length; i++) {
    const t = i / sr;
    const vibrato = solo ? 0.00008 * Math.sin(31 * t) * Math.min(1, t * 3) : 0;
    phase[i] = tau * f * (t + bend * (1 - Math.exp(-32 * t)) / 32 + vibrato);
  }
  for (let h = 1; h <= 14 && f * h < Math.min(sr * 0.43, cutoff * 1.9); h++) {
    const coupling = Math.sin(Math.PI * h * pick) * Math.sin(Math.PI * h * pickup) / scale;
    let amp = coupling / (h ** 1.55 * (1 + (f * h / cutoff) ** 3));
    const decay = Math.exp(-(damp + 0.12 * h * h) / sr);
    const ratio = h * (1 + (h * h - 1) * 0.000049);
    for (let i = 0; i < out.length; i++, amp *= decay) out[i] += amp * Math.sin(phase[i] * ratio);
  }
  let fingertip = 0;
  const filter = 1 - Math.exp(-tau * cutoff / sr);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    if (t < 0.026) {
      fingertip += filter * (2 * r() - 1 - fingertip);
      out[i] += 0.43 * fingertip * (1 - t / 0.026) ** 2;
    }
    const env = Math.min(1, t / (bass ? 0.007 : 0.0035)) * Math.min(1, (dur + release - t) / release) ** 2;
    out[i] = (bass ? 0.53 : 0.39) * env * Math.tanh(out[i] * 0.92);
  }
  return out;
}

// Short felt beater, cloth-damped snare, and a sweep across stopped guitar strings.
// Two stages of filtering take the brittle edge off the wires and pick.
function hit(sr, r, e) {
  const kick = e.inst === 'kick', rake = e.inst === 'rake';
  const len = kick ? 0.32 : rake ? 0.08 : 0.23;
  const out = new Float32Array(Math.ceil(sr * len));
  const f = (kick ? 58 : rake ? 430 : 176) * (0.968 + 0.064 * r());
  const a = 1 - Math.exp(-tau * (kick ? 880 : rake ? 2450 : 2750) / sr);
  const b = 1 - Math.exp(-tau * (kick ? 140 : 700) / sr);
  let fast = 0, smooth = 0, slow = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    fast += a * (2 * r() - 1 - fast);
    smooth += a * (fast - smooth);
    slow += b * (smooth - slow);
    const ph = tau * f * (t + (kick ? 0.017 : 0.002) * (1 - Math.exp(-72 * t)));
    const skin = Math.sin(ph) + 0.36 * Math.sin(1.63 * ph) * Math.exp(-t * 40);
    const ring = (kick ? 0.69 : rake ? 0.06 : 0.32) * skin * Math.exp(-(kick ? 15 : rake ? 75 : 30) * t);
    const swipe = rake ? 0.8 + 0.27 * Math.sin(t * 810) : 1;
    const noise = (smooth - slow) * (kick ? 0.53 : 1.34) * swipe * Math.exp(-(kick ? 90 : rake ? 49 : 21) * t);
    out[i] = (ring + noise) * Math.min(1, t / 0.0025, (len - t) / 0.02);
  }
  return out;
}

/** @type {import('@tellcut/media-node').Style} */
export default {
  id: 'linen-club',
  label: '南風放克',
  doc: '120 BPM。電吉他悶音刷弦，指彈貝斯跟著短鼓點切分，第二把吉他偶爾接句。適合旅行快剪、街景和市集。',
  defaults: { bpm: 120, key: 'G' },
  swing: 0.036,
  voices: { strum: string, neck: string, bass: string, kick: hit, snare: hit, rake: hit },
  build(c) {
    const out = [], oct = c.key.root < 2 ? 4 : 3;
    const note = (d) => c.scaleNote(d, oct);
    const low = (d) => 29 + (note(d) - 29) % 12;
    const intro = c.bars >= 20 ? 4 : c.bars >= 8 ? 2 : 0;
    const drop = c.bars >= 16 ? 4 * Math.round(c.bars * 0.15) : -4;
    const quiet = c.bars >= 28 ? 4 : 2;
    const last = c.bars - 1;
    const harmony = (b) => {
      if (b === last) return 1;
      if (b === last - 1) return 5;
      if (b === last - 2 && c.bars >= 8) return 2;
      if (b < intro) return verse[b];
      if (b >= drop && b < drop + quiet) return [6, 3, 4, 5][b - drop];
      const pos = b - (drop >= 0 && b >= drop + quiet ? drop + quiet : intro);
      return (pos % 24 >= 8 && pos % 24 < 16 ? bridge : verse)[pos % 8];
    };
    for (let b = 0; b < c.bars; b++) {
      const opening = b < intro, sparse = b >= drop && b < drop + quiet;
      const back = drop >= 0 && b >= drop + quiet;
      const p = opening ? b : b - (back ? drop + quiet : intro);
      const middle = p % 24 >= 8 && p % 24 < 16;
      const full = (back || p >= 16) && !sparse && b < last - 2;
      const d = harmony(b), root = low(d), fifth = root + note(d + 4) - note(d), next = low(harmony(b + 1));
      const pickup = low(harmony(b + 1) + (next <= root ? 1 : -1));
      const amount = sparse ? 0.86 : full ? 1.06 : opening ? 0.9 : 1;
      const vel = (v) => v * amount * (0.94 + 0.12 * c.rng());
      // Nudge only the inner sixteenths. The engine already swings the offbeat eighths.
      const at = (s) => c.at(b, s / 4) + (s % 2 ? c.beat * 0.026 : 0);
      const finger = (s, midi, len, v) => out.push({
        t: at(s) + (s ? 0.002 + c.rng() * 0.006 : 0), inst: 'bass', midi, dur: len * c.beat, vel: vel(v), pan: 0,
      });
      const stroke = (s, len, v, notes = shapes[d]) => {
        const up = s % 4 !== 0, strings = up ? notes.slice(1).reverse() : notes;
        const t = at(s) + 0.004 + c.rng() * 0.006;
        const roll = len >= 1 ? 0.014 : 0.004 + c.rng() * 0.003;
        strings.forEach((n, i) => out.push({
          t: t + i * roll, inst: 'strum', midi: note(n), dur: c.beat * len, vel: vel(v * (1 - i * 0.065)), pan: -0.29 + 0.035 * i,
        }));
      };
      const drum = (s, inst, v) => out.push({
        t: at(s) + (inst === 'kick' ? 0 : inst === 'snare' ? 0.009 + c.rng() * 0.009 : c.rng() * 0.008),
        inst, vel: vel(v), pan: inst === 'kick' ? 0 : inst === 'snare' ? 0.08 : -0.22,
      });
      if (b === last) {
        finger(0, root, 2.9, 0.73);
        stroke(0, 3.8, 0.52, [1, 3, 5, 8]);
        break;
      }
      if (b === last - 1) {
        finger(0, root, 1.25, 0.74);
        stroke(0, 0.8, 0.46, [2, 4, 6, 8]);
        stroke(6, 0.4, 0.49);
        finger(6, root + 12, 0.42, 0.49);
        drum(0, 'kick', 0.74);
        drum(6, 'snare', 0.52);
        continue;
      }

      const fill = p % 4 === 3, early = opening && b < 2;
      finger(0, root, early || sparse ? 1.47 : p % 2 ? 0.97 : 0.58, 0.72);
      if (!early && !sparse && p % 2 === 0) finger(3, root, 0.29, 0.41);
      if (p % 2 || sparse) {
        finger(7, fifth, 0.67, 0.53);
        if (!early) finger(10, root, 0.54, 0.63);
      } else {
        finger(6, root + 12, 0.29, 0.48);
        finger(9, fifth, 0.76, 0.57);
      }
      if (!fill || full) finger(14, pickup, 0.33, 0.43);
      if (fill && full) finger(12, low(d + 2), 0.34, 0.48);

      if (!sparse) {
        if (early || p % 4 === 0 || middle) stroke(0, early || middle ? 0.66 : 0.23, 0.43);
        if (!early && !middle) stroke(p % 2 ? 3 : 2, 0.14, 0.36);
        if (p % 2 === 0 || full) drum(5, 'rake', 0.34);
        stroke(6, p % 2 ? 0.37 : 0.19, 0.47);
        if (middle || p % 2) stroke(10, 0.18, 0.32);
        if (!fill) stroke(p % 2 ? 15 : 13, 0.17, 0.39);
      } else if (b === drop || b === drop + quiet - 1) {
        stroke(0, 1.46, 0.43);
      } else {
        drum(6, 'rake', 0.4);
        stroke(10, 0.22, 0.42);
      }
      if (!early && !sparse) {
        drum(0, 'kick', 0.72);
        drum(p % 2 ? 7 : 9, 'kick', 0.58);
        if (full && p % 2 === 0) drum(3, 'kick', 0.39);
        drum(4, 'snare', 0.59);
        drum(12, 'snare', fill ? 0.48 : 0.65);
        if (fill) drum(11, 'snare', 0.24);
        else if (c.rng() < 0.43) drum(14, 'rake', 0.26);
      } else if (b % 2) {
        drum(12, 'snare', 0.44);
      }
      if (sparse || b === last - 2 || (opening && b > 0)) continue;
      const phrase = middle ? [climb, fall, null, null, null, answer] : [call, full ? reply : answer, null, null, null, turn];
      const line = phrase[p % 8];
      for (const [s, degree, len, v] of line ?? []) {
        const t = at(s) + 0.009 + c.rng() * 0.007;
        out.push({ t, inst: 'neck', midi: note(degree), dur: len * c.beat, vel: vel(v), pan: 0.22 });
        if (full && len > 0.55) out.push({ t: t + 0.008, inst: 'neck', midi: note(degree - 2), dur: len * c.beat, vel: vel(0.26), pan: 0.25 });
      }
    }
    return out;
  },
};
