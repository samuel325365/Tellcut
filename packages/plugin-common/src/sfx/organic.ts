import { dbToLin, eSmooth, mulberry32 } from '@tellcut/engine';
import { normalize, TAU } from './synth.ts';

// Times are in seconds. Give each noisy layer its own random stream so a change
// of sample rate doesn't move the next contact or change the tuning of a note.
function voice(sr: number, length: number, seed: number) {
  const x = new Float32Array(length), random = mulberry32(seed);
  const vary = (amount: number) => 1 + amount * (2 * random() - 1);

  // A vibrating mode of a struck surface. Higher modes can die out much
  // earlier than the body, even with the same hammer contact.
  function mode(at: number, hz: number, level: number, decay: number, attack = 0.001) {
    if (hz >= sr * 0.45 || level < 0.00001) return;
    const start = Math.round(at * sr), end = Math.min(length, start + Math.ceil(9 * decay * sr));
    // A damped oscillator recurrence keeps long bell tails cheap in preview.
    const w = TAU * hz / sr, r = Math.exp(-1 / (sr * decay)), c = 2 * r * Math.cos(w);
    let prev = 0, y = level * r * Math.sin(w);
    for (let i = start + 1; i < end; i++) {
      x[i] += y * eSmooth((i - start) / (sr * attack));
      const next = c * y - r * r * prev;
      prev = y; y = next;
    }
  }

  // A stroke of friction. Two bandpasses in series keep the edges soft.
  // Compensate for bandwidth so a rising stroke doesn't turn into a hiss.
  function brush(at: number, rise: number, fall: number, from: number, to: number, level: number, q = 1) {
    const noise = mulberry32(random() * 2 ** 32), duration = rise + fall;
    const start = Math.round(at * sr), end = Math.min(length, start + Math.ceil(duration * sr));
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
    for (let i = start; i < end; i++) {
      const t = (i - start) / sr, u = t / duration;
      const w = TAU * Math.min(0.38, (from + (to - from) * eSmooth(u)) / sr);
      const alpha = Math.sin(w) / (2 * q), b = alpha / (1 + alpha);
      const c = 2 * Math.cos(w) / (1 + alpha), d = 1 - 2 * b;
      const input = 2 * noise() - 1;
      const y = b * (input - x2) + c * y1 - d * y2;
      const z = b * (y - y2) + c * z1 - d * z2;
      x2 = x1; x1 = input; y2 = y1; y1 = y; z2 = z1; z1 = z;
      const env = eSmooth(Math.min(t / rise, (duration - t) / fall));
      x[i] += z * Math.sqrt(6 / b) * level * env;
    }
  }

  function tap(at: number, hz: number, level: number, decay: number) {
    mode(at, hz, level, decay);
    mode(at, hz * 1.63 * vary(0.035), level * 0.58, decay * 0.68);
    mode(at, hz * 2.72 * vary(0.05), level * 0.33, decay * 0.43);
    brush(at, 0.0008, decay * 1.3, hz * 3.8, hz * 1.8, level * 0.32, 1.25);
  }

  return { sr, x, vary, mode, brush, tap };
}

type Voice = ReturnType<typeof voice>;

function shutter({ vary, tap, brush, mode }: Voice) {
  // Release, opening stop, and the lighter rebound inside the same housing.
  const body = 364 * vary(0.04), open = 0.009 * vary(0.22), close = 0.075 * vary(0.05);
  tap(0, 775 * vary(0.08), 0.34, 0.004);
  tap(open, body, 0.79, 0.012);
  tap(open + 0.004, 862, 0.35, 0.003);
  mode(open, 1720 * vary(0.03), 0.19, 0.015);
  brush(0.001, 0.011, 0.042, 1940, 710, 0.24);
  // Curtain travel and a heavier return, followed by the catch seating.
  brush(close - 0.038, 0.034, 0.025, 540, 1730, 0.20);
  tap(close, body * 1.03, 0.95, 0.014);
  tap(close + 0.007 * vary(0.15), 625, 0.55, 0.006);
  mode(close, 207 * vary(0.035), 0.48, 0.018);
  tap(close + 0.023 * vary(0.16), body * 1.9, 0.21, 0.005);
}

function paper({ vary, brush, tap }: Voice, slide: boolean) {
  const land = slide ? 0.82 : 0.33;
  if (slide) {
    // A card accelerates against the stack, then gradually loses pressure.
    brush(0, 0.082, 0.11, 480, 730, 0.07);
    brush(0.04, 0.30, 0.42, 325, 560, 0.19);
    brush(0.11, 0.27, 0.28, 660, 1370, 0.17);
    brush(0.46, 0.16, 0.19, 940, 365, 0.13);
  } else {
    // Fingers lift the corner. The curved sheet flexes and releases as it
    // crosses the spine, leaving a short quiet gap before the flat landing.
    brush(0.006, 0.048, 0.068, 675, 1300, 0.09);
    brush(0.068, 0.068, 0.078, 290, 550, 0.15);
    brush(0.095, 0.084, 0.108, 640, 1380, 0.23);
    brush(0.148, 0.069, 0.090, 650, 240, 0.20);
    brush(0.195, 0.024, 0.065, 1610, 720, 0.11);
  }
  // Irregular creases and snags break up the friction at different scales.
  for (let at = 0.026; at < land - 0.045; at += (slide ? 0.025 : 0.015) * vary(0.72)) {
    const strength = Math.sin(Math.PI * at / land) * vary(0.48);
    brush(at, 0.004 * vary(0.55), 0.014 * vary(0.65), 1430 * vary(0.36), 680, strength * (slide ? 0.06 : 0.13));
  }
  const weight = slide ? 0.62 : 0.42;
  brush(land - 0.009, 0.014, 0.038, 920, 310, weight * 0.33);
  tap(land, 187 * vary(0.1), weight, 0.016);
  tap(land + 0.013 * vary(0.3), 413 * vary(0.1), weight * 0.38, 0.007);
  if (slide) brush(land + 0.015, 0.022, 0.10, 790, 450, 0.04);
}

function buzz({ sr, x, vary, tap }: Voice) {
  // The motor spins up under load. The case touches the desk for just a
  // fraction of each revolution, exciting a slightly different rattle.
  for (let at = 0; at < x.length / sr; at += 0.34) {
    const speed = 157 * vary(0.022), start = Math.round(at * sr);
    let phase = 0, contact = 0;
    for (let i = start; i < Math.min(x.length, start + 0.26 * sr); i++) {
      const t = (i - start) / sr;
      const load = eSmooth(t / 0.046) * eSmooth((0.26 - t) / 0.044);
      phase += TAU * (speed * (0.75 + 0.25 * load) + 2 * Math.sin(54 * t)) / sr;
      if (phase >= TAU) {
        phase -= TAU;
        contact = vary(0.45);
        tap(i / sr, 652 * vary(0.12), 0.29 * contact * load, 0.0023);
      }
      const motor = Math.sin(phase) + 0.37 * Math.sin(2 * phase + 0.8) + 0.16 * contact * Math.sin(3 * phase);
      x[i] += motor * eSmooth(t / 0.024) * eSmooth((0.251 - t) / 0.033);
    }
  }
}

function glide({ sr, x, vary, brush, tap }: Voice, send: boolean, pitch: number) {
  const bend = vary(0.08);
  if (send) {
    brush(0, 0.028, 0.092, 300, 1170, 0.14);
    brush(0.037, 0.037, 0.076, 610, 1480, 0.07);
  } else {
    tap(0, 296 * vary(0.1), 0.42, 0.011);
    brush(0, 0.002, 0.017, 1250, 430, 0.19);
  }
  let phase = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    const hz = send ? 318 + 368 * eSmooth(t / (0.117 * bend)) : pitch * (0.32 + 0.63 * Math.exp(-t * 79 * bend));
    phase += TAU * hz / sr;
    const env = eSmooth(t / (send ? 0.016 : 0.0025)) * Math.exp(-t * (send ? 23 : 41));
    x[i] += env * (Math.sin(phase) + 0.23 * Math.sin(2 * phase + 0.3) * Math.exp(-t * 38));
  }
}

function chime({ vary, mode, brush }: Voice, at: number, pitch: number, level: number, decay: number, interval = 1) {
  // Keep octave weights tied to the first note so an ascending fifth stays
  // ascending. Fade between octaves for high scale steps without a hard cut.
  const hit = 0.004 * vary(0.18);
  brush(at, hit, 0.019, 1180, 460, level * 0.11);
  for (let root = pitch; root >= Math.min(150, pitch); root *= 0.5) {
    const f = root * interval;
    const weight = Math.min(1, (root / Math.min(370, pitch)) ** 4, (630 / root) ** 3);
    const gain = level * weight / (1 + (f / 1700) ** 4);
    mode(at, f, gain, decay, hit);
    mode(at, f * 1.004 * vary(0.001), gain * 0.26, decay * 0.61, hit * 1.4);
    // A struck bell has a brief inharmonic shimmer. The felt keys are softer.
    const partial = f * (decay > 0.1 ? 2.736 : 2.023);
    if (partial < 2600) mode(at, partial, gain * 0.15, decay * 0.28, hit);
  }
}

type Effect = [peak: number, render: (v: Voice, pitch?: number) => void];
const effects = new Map<string, Effect>([
  // Seattle mix C: trim every soft take here so clip and track gains stay independent.
  ['shutter', [0.56 * dbToLin(-7.5), shutter]],
  ['page', [0.56, v => paper(v, false)]],
  ['slide', [0.56, v => paper(v, true)]],
  ['buzz', [0.43, buzz]],
  ['pop', [0.50, (v, pitch = 700) => glide(v, false, pitch)]],
  ['send', [0.46, v => glide(v, true, 0)]],
  ['recv', [0.43, (v, pitch = 880) => {
    chime(v, 0, pitch, 0.95, 0.054);
    chime(v, 0.09, pitch, 1, 0.078, 1.5);
  }]],
  ['hush', [0.42, v => {
    chime(v, 0, 784, 1, 0.046);
    chime(v, 0.15, 784, 0.84, 0.059, 523 / 784);
  }]],
  ['ding', [0.43, (v, pitch = 1568) => chime(v, 0, pitch, 1, 0.19)]],
  ['tick', [0.56, ({ tap, vary }) => {
    tap(0, 785 * vary(0.085), 0.86, 0.005);
    tap(0.004 * vary(0.12), 471, 0.34, 0.006);
  }]],
  ['whoosh', [0.56, ({ brush, x, sr }) => {
    const d = x.length / sr;
    brush(0, d * 0.46, d * 0.54, 270, 155, 0.22);
    brush(d * 0.1, d * 0.43, d * 0.32, 420, 1250, 0.19);
    brush(d * 0.37, d * 0.17, d * 0.35, 1510, 480, 0.10);
  }]],
]);

/** Render into the exact sample window of the original cue. */
export function organic(name: string, sr: number, original: Float32Array, seed: number, pitch?: number): Float32Array | undefined {
  const effect = effects.get(name);
  if (!effect || !Number.isFinite(sr) || sr <= 0) return undefined;
  const [peak, render] = effect;
  const v = voice(sr, original.length, seed), { x } = v;
  render(v, pitch && pitch > 0 && Number.isFinite(pitch) ? pitch : undefined);
  // Remove subsonic motion and taper the boundaries before setting headroom.
  const a = 1 - Math.exp(-TAU * 42 / sr);
  let dc = 0;
  for (let i = 0; i < x.length; i++) {
    dc += a * (x[i] - dc);
    x[i] = (x[i] - dc) * eSmooth(Math.min(i / (0.0008 * sr), (x.length - i - 1) / (0.012 * sr)));
  }
  return normalize(x, peak);
}
