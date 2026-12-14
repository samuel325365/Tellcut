// exportFilm without Chrome: an export that stops in its prepare step leaves its .log and nothing else (the snapshot of the
// project and its cache index are removed whatever happens). The whole export, edits made meanwhile included, is tested where a
// film is really made: tools/render.test.ts (the command line) and apps/server/src/export.test.ts (the editor's).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { corePlugin, createRegistry, parseProject } from '@tellcut/engine';
import { exportFilm } from './export-film.ts';

const project = (path: string) => parseProject({
  version: 1,
  meta: { name: 'Gone', width: 320, height: 180, fps: 30, duration: 1, plugins: [], cut: { crf: 23, preset: 'ultrafast' },
    mix: { master: 0.9, compressor: { threshold: -12, ratio: 3, attack: 0.01, release: 0.2 }, reverb: { seconds: 0.5, send: 0 } } },
  sources: { s1: { path, duration: 4, width: 320, height: 180 } }, media: {}, grids: [],
  tracks: [{ id: 'v', kind: 'video', items: [{ id: 'c', source: 's1', in: 0, speed: 1, start: 0, end: 1, crop: { from: { x: 0.5, y: 0.5, zoom: 1 }, to: { x: 0.5, y: 0.5, zoom: 1 } } }] }],
});

test('an export whose source file is missing fails in the prepare step and leaves only its .log: no film, snapshot or index', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'export-film-'));
  try {
    const lines: string[] = [], steps: string[] = [];
    await expect(exportFilm({ dir, id: 'p', project: project('missing.mp4'), registry: createRegistry([corePlugin]), log: (l) => lines.push(l),
      onProgress: (_f, m) => steps.push(m) })).rejects.toThrow(/Missing files:\n {2}s1: missing\.mp4/);
    const left = readdirSync(join(dir, 'exports'));
    expect(left).toEqual([expect.stringMatching(/^Gone-\d{8}-\d{4}\.log$/)]);
    expect(readFileSync(join(dir, 'exports', left[0]), 'utf8')).toMatch(/^export p 0–1 s\nfailed: Missing files:\n {2}s1: missing\.mp4\n$/);
    expect(lines[0]).toBe('export p 0–1 s');
    expect(steps).toEqual(['prepare']);
    expect(readdirSync(dir).filter((f) => f.startsWith('.export-'))).toEqual([]);
    expect(existsSync(join(dir, 'cache')) ? readdirSync(join(dir, 'cache')).filter((f) => f.startsWith('index')) : []).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
