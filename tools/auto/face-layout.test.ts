import { writeFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { parseProject } from '@tellcut/engine';
import { labelRisk, protectFaces } from './face-layout.ts';

const detect = vi.hoisted(() => vi.fn());
vi.mock('@tellcut/media-node', async () => ({
  makeScratchDir: (await import('../../packages/media-node/src/paths.ts')).makeScratchDir,
  facesProvider: () => ({ online: false, check: async () => ({ ok: true }), detect }),
  ffmpeg: async (args: string[]) => writeFileSync(args.at(-1)!, 'fixture'),
  inFile: (path: string) => ['-i', path],
  oneImage: (path: string) => [path],
}));
afterEach(() => { detect.mockReset(); });

function fixture() {
  const crop = { from: { x: .5, y: .5, zoom: 1 }, to: { x: .6, y: .5, zoom: 1.05 } };
  const shot = (id: string, start: number) => ({ id, start, end: start + 3, source: 'a', in: 1, speed: 1, crop });
  const label = (id: string, start: number, top: boolean, type = 'fx.autoStory') =>
    ({ id, start, end: start + 3, type, params: { look: 'film', top } });
  return parseProject({
    version: 1, meta: { name: 'test', width: 1080, height: 1920, fps: 30, duration: 6, plugins: [],
      mix: { master: .9, compressor: { threshold: -14, ratio: 3, attack: .01, release: .2 }, reverb: { seconds: 1.6, send: .35 } } },
    sources: { a: { path: 'a.mp4', width: 1280, height: 720, kind: 'video', duration: 18 } },
    media: {}, grids: [], tracks: [
      { id: 'v1', kind: 'video', magnetic: true, items: [shot('a1', 0), shot('a2', 3)] },
      { id: 'text', kind: 'overlay', items: [label('t', 0, true), label('u', 3, false), label('leave', 0, true, 'other')] },
    ],
  });
}

test('one batched pass selects safer positions and keeps other overlays untouched', async () => {
  const p = fixture();
  detect.mockImplementation((images: string[]) => images.map((_, i) =>
    [{ box: i < images.length / 2 ? [.2, .1, .36, .2] : [.4, .59, .24, .22] }]));
  expect(await protectFaces('.', p)).toBe(2);
  expect(detect).toHaveBeenCalledTimes(1);
  const labels = p.tracks.find(t => t.kind === 'overlay')!.items;
  expect(labels.map(s => s.params.top)).toEqual([false, true, true]);
  expect(await protectFaces('.', p)).toBe(0);
});

test('an unavailable detector leaves the project intact and cancellation still throws', async () => {
  const p = fixture();
  detect.mockRejectedValue(new Error('optional model unavailable'));
  expect(await protectFaces('.', p)).toBe(0);
  expect(p).toEqual(fixture());
  await expect(protectFaces('.', p, AbortSignal.abort())).rejects.toThrow();
});

test('faces in the middle or outside the visible frame do not move the title', () => {
  expect(labelRisk('diary', true, [[0, .43, .32, .13], [-.4, .1, .2, .2]])).toBe(0);
  expect(labelRisk('film', true, [[.3, .08, .3, .25]])).toBeGreaterThan(0);
  expect(labelRisk('film', false, [[.3, .08, .3, .25]])).toBe(0);
});
