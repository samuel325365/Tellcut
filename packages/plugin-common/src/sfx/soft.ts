import { mulberry32 } from '@tellcut/engine';
import { organic } from './organic.ts';
import { bell, fade, normalize, scaleStep, TAU } from './synth.ts';

const treble = new Set(['riser', 'sizzle', 'tape', 'print', 'tear', 'scribble', 'rewind']);
const alerts = new Set(['beep', 'error', 'alarm', 'ringbell', 'chime', 'cash', 'clink', 'cry']);

// Key down, wood beneath the switch, and a much quieter key return. The gaps between
// clusters vary, even when two clips have the same duration.
function keyboard(x: Float32Array, sr: number, r: () => number) {
  x.fill(0);
  function touch(at: number, gain: number) {
    const f = 350 + 170 * r(), n = Math.round(sr * at);
    let body = 0;
    for (let j = 0; j < sr * 0.05 && n + j < x.length; j++) {
      const t = j / sr;
      body += (1 - Math.exp(-TAU * 1700 / sr)) * (2 * r() - 1 - body);
      x[n + j] += gain * Math.min(1, t * 1200) * (Math.sin(TAU * f * t) * Math.exp(-118 * t)
        + Math.sin(TAU * f * 2.73 * t) * 0.56 * Math.exp(-195 * t) + 2.3 * body * Math.exp(-270 * t));
    }
  }
  for (let t = 0; t < x.length / sr - 0.027; t += 0.064 + r() * 0.084 + (r() < 0.18 ? 0.14 : 0)) {
    const g = 0.23 + 0.14 * r();
    touch(t, g);
    touch(t + 0.035 + 0.026 * r(), g * 0.38);
  }
}

// A soft, travelling brush followed by a short glass resonance. Avoid the
// original high descending oscillator that stands out even after filtering.
function glint(x: Float32Array, sr: number, r: () => number) {
  const len = x.length / sr, d = Math.min(len, 0.65);
  let low = 0, slow = 0;
  for (let i = 0; i < x.length; i++) {
    const p = i / (d * sr), f = 700 + 1950 * Math.exp(-((p - 0.23) ** 2) * 12);
    low += (1 - Math.exp(-TAU * f / sr)) * (r() * 2 - 1 - low);
    slow += (1 - Math.exp(-TAU * 380 / sr)) * (low - slow);
    x[i] = (low - slow) * Math.min(1, p * 12) * Math.exp(-p * 5);
  }
  const hz = 692 + 19 * r();
  bell(x, sr, d * 0.14, hz, 0.095, [[1, 1, 6], [2.012, 0.35, 12]]);
  bell(x, sr, d * 0.22, hz * 1.5, 0.072, [[1, 1, 7], [1.998, 0.23, 12]]);
  return normalize(fade(x, sr, 5), 0.42);
}

/** Apply only to fresh buffers, before insertion into the preview/export cache. */
export function soften(name: string, sr: number, x: Float32Array, p: Record<string, any>): Float32Array {
  const take = Math.min(16, Math.max(1, Math.round(p.take || 1)));
  const seed = 7919 * take + 173, r = mulberry32(seed);
  const pitch = name === 'ding' ? scaleStep(p.pitch ?? 1568, p.step, p.scale) : p.pitch;
  const performed = organic(name, sr, x, seed, pitch);
  if (performed) return performed;
  if (name === 'shing') return glint(x, sr, r);
  if (name === 'typing') keyboard(x, sr, r);
  if (name === 'clink' || name === 'cash') {
    // Keep all original contacts and drawer/ice options. Give the little metal
    // parts a lower, short-lived resonant body at the instant of contact.
    for (let i = 0; i < x.length; i++) x[i] *= 0.49;
    const taps = name === 'cash' ? [[0.06, 1046.5, 0.26], [0.17, 1318.5, 0.25]]
      : p.glass ? [[0, 1030, 0.3], [0.075, 1038, 0.15], [0.16, 1045, 0.07]] : [[0, 796, 0.37]];
    for (const [at, hz, level] of taps)
      bell(x, sr, at, hz * (0.998 + r() * 0.004), level, [[1, 1, 8], [1.49, 0.31, 19], [0.52, 0.46, 37]]);
  }
  const cutoff = (treble.has(name) ? 2850 : alerts.has(name) ? 2300 : 5100) * (0.93 + 0.14 * r());
  const a = 1 - Math.exp(-TAU * cutoff / sr);
  let low = 0, body = 0, peak = 0, power = 0;
  for (let i = 0; i < x.length; i++) {
    low += a * (x[i] - low);
    body += a * (low - body);
    x[i] = body * 0.78 + low * 0.22;
    peak = Math.max(peak, Math.abs(x[i]));
    power += x[i] * x[i];
  }
  // Restore a little of the brushed noise on otherwise very thin, high sounds.
  const rms = Math.sqrt(power / x.length);
  const trim = name === 'sizzle' ? 2.65 : 0.91;
  const gain = Math.min(trim + 0.07 * r(), 0.62 / peak, (alerts.has(name) ? 0.094 : 0.14) / rms);
  for (let i = 0; i < x.length; i++) x[i] *= gain;
  return fade(x, sr, alerts.has(name) ? 4 : 1.2);
}
