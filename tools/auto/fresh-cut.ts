// Copied into each new project as cut.ts. The adjacent file is data only.
import { readFileSync } from 'node:fs';
import type { Cut } from '../../tools/cut/cut.ts';

export type StoryCut = {
  style: 'editorial' | 'diary' | 'film'; title: string; cta: string; duration: number;
  music: string; seed: number; bpm: number;
  sections: Array<{ at: number; len: number; text: string; top: boolean; shots: Array<{
    id: string; number: number; image: boolean; start: number; from: number; len: number;
    speed: number; overlap: number; x: number; y: number;
  }> }>;
};

export default function cut(c: Cut) {
  const p: StoryCut = JSON.parse(readFileSync(new URL('./fresh-plan.json', import.meta.url), 'utf8'));
  arrange(c, p);
}

export function arrange(c: Cut, p: StoryCut) {
  const diary = p.style === 'diary', film = p.style === 'film';
  c.fx('fx/autoStory.js');
  const arranged = ['linen-club', 'window-keys', 'flour-waltz', 'coast-nylon'].includes(p.music);
  c.score(p.music, { tone: arranged ? 'classic' : 'soft', bpm: p.bpm, seed: p.seed, gain: -4, fadeIn: .06, fadeOut: Math.min(1.25, p.duration / 6) });
  c.duck(false);
  let take = 0;
  const soft = () => ({ texture: 'soft', take: 1 + (p.seed + take++ * 7) % 16 });
  for (const [i, s] of p.sections.entries()) {
    for (const [j, v] of s.shots.entries()) {
      // Center on the visual target, not the uncropped frame's origin. Photographs move on the beat.
      const view = (zoom: number) => c.view(v.id, { at: [v.x, v.y], zoom, burned: false });
      const wide = view(1.01), tight = view(v.image ? (diary ? 1.12 : 1.17) : 1.045);
      const crop = (i + j) % 2 ? { from: tight, to: wide } : { from: wide, to: tight };
      const move = v.overlap ? { transition: {
        type: diary ? 'dissolve' as const : film ? 'whip' as const : 'push' as const,
        ...(diary ? {} : { dir: 'l' as const }), dur: v.overlap,
      } } : {};
      const sound = diary && j === 1 && v.speed === 1;
      c.at(v.start).clip(v.id, { from: v.from, speed: v.speed, len: v.len, crop, sound, gain: -22, ...move });
      if (!film && v.image && j === 2 && i % 2 === 0) c.sfx('common.shutter', { at: v.start, len: .26, gain: -17, ...soft() });
    }
    const count = p.sections.length;
    const label = (at: number, len: number, text: string, role: string) => {
      c.effect('fx.autoStory', { at, len, text, role, top: s.top, look: p.style, part: i + 1, total: count });
    };
    const hold = Math.min(4.2, s.len * .43);
    if (!i) label(0, hold, p.title, 'title');
    const show = i ? 0 : hold + .1;
    if (count > 1 || s.len >= 9) {
      const len = count === 1 ? s.len - hold * 2 - .2 : Math.min(4.5, s.len * .44);
      if (len >= 1.5) label(s.at + show, len, s.text, 'line');
    }
    if (i === count - 1) {
      label(p.duration - hold, hold, p.cta, 'end');
      c.sfx('common.pop', { at: p.duration - hold, len: .25, gain: -13, ...soft() });
    }
    // Leave space for the music between chapter accents. The ending has its own sound.
    if (!i || (i < count - 1 && (i === 1 || i % 3 === 0 || i === Math.floor(count / 2)))) {
      const gain = (diary ? -12 : -15) - [0, 2, 1, 3][i % 4];
      c.sfx(diary ? 'common.page' : film ? 'common.shutter' : 'common.slide',
        { at: Math.max(0, s.at - (film ? .035 : .13)), len: diary ? .42 : film ? .18 : 1.1, gain, ...soft() });
    }
  }
}
