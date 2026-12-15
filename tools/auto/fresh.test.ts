import { test, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseProject } from '@tellcut/engine';
import { Cut } from '../cut/cut.ts';
import { base } from '../cut/cut-test-kit.ts';
import { arrange } from './fresh-cut.ts';
import { candidates, compileStory, FRESH_STYLES, prepareFresh, writeFresh, applyFresh } from './fresh.ts';
import { fxChecks } from '../check/rules.ts';

const story = (n: number, m: number) => ({
  title: '早起有什麼好處？', cta: '點開長片看日出的那一刻', focus: [{ id: 2, x: 81, y: 36 }],
  chapters: Array.from({ length: n }, (_, i) => ({
    top: i % 2 === 0, text: '第' + (i + 1) + '站有特別的風景', picks: Array.from({ length: m }, (_, j) => i * m + j + 1),
  })),
});

test('sheets spread candidates across sources, without repeating one photo or one time range', () => {
  const p = base();
  p.sources.v.duration = 426;
  const cells = candidates(p, 52);
  expect(cells).toHaveLength(52);
  expect(cells.filter(v => v.image)).toHaveLength(1);
  expect(cells[0].start).toBe(0);
  expect(cells[50].start + cells[50].span).toBeCloseTo(426);
  const pictures = Array.from({ length: 100 }, (_, k) => ['still' + k, p.sources.ph]);
  p.sources = Object.fromEntries(pictures);
  const sparse = candidates(p, 10);
  expect(sparse.map(x => x.id)).toEqual(Array.from({ length: 10 }, (_, i) => 'still' + (i * 10 + 5)));
});

for (const style of FRESH_STYLES) test(style + ' delivers 96 seconds in time with the score from unique cues', () => {
  const p = base();
  p.sources.v.duration = 115;
  p.meta.width = 1080; p.meta.height = 1920;
  const per = style === 'editorial' ? 5 : 4;
  const cells = candidates(p, 48);
  const value = story(8, per);
  value.chapters[0].picks[0] = cells.length; // include the still and exercise slow motion on the short video windows
  const cut = compileStory({ key: '1234567', chapters: 8, per, duration: 96, style, cells }, value);
  expect(cut.sections[0].shots[1].x).toBe(.81);
  expect(cut.sections[0].shots[1].y).toBe(.36);
  const shots = cut.sections.flatMap(s => s.shots);
  expect(shots.filter(v => v.image)).toHaveLength(1);
  for (const v of shots.filter(v => !v.image)) {
    const cell = cells[v.number - 1];
    expect(v.from).toBeGreaterThanOrEqual(cell.start);
    expect(v.from + v.speed * v.len).toBeLessThanOrEqual(cell.start + cell.span);
  }
  expect(cut.bpm * cut.duration / 60 % 4).toBe(0);
  const c = new Cut(p, { id: 'test', dir: '', project: p, music: [], chapters: [], overview: [], sources: [], photoSheets: [] }, '');
  arrange(c, cut);
  const tracks = c.p.tracks;
  const clips = tracks.find(t => t.kind === 'video')!.items;
  expect(clips).toHaveLength(8 * per);
  expect(clips.at(-1)?.end).toBeCloseTo(96, 5);
  const sounds = tracks.find(t => t.kind === 'sfx')!.items;
  expect(sounds).toHaveLength(6);
  expect(sounds.every(x => x.params.texture === 'soft')).toBe(true);
  expect(new Set(sounds.map(x => x.params.take)).size).toBe(sounds.length);
  expect(cut.music).toBe(({ editorial: 'linen-club', film: 'flour-waltz', diary: 'window-keys' })[cut.style]);
  expect(tracks.find(t => t.kind === 'overlay')?.items.at(-1)?.end).toBeCloseTo(96, 5);
});

test('reject bad plans with the offending field or cue, before writing any files', () => {
  const job = { key: '1', chapters: 1, per: 3, duration: 8, style: 'film' as const, cells: candidates(base(), 4) };
  const ok = story(1, 3);
  expect(() => compileStory(job, { ...ok, cta: '不應\n換行' })).toThrow('cta');
  expect(() => compileStory(job, { ...ok, title: '<script>' })).toThrow('title');
  expect(() => compileStory(job, { ...ok, focus: [{ id: 4, x: -1, y: 1 }] })).toThrow('focus.0.x');
  expect(() => compileStory(job, { ...ok, file: 'other.ts' })).toThrow('分鏡');
  const c = ok.chapters[0];
  c.picks = [1, 2, 1];
  expect(() => compileStory(job, ok)).toThrow('編號 1 重複');
  c.picks = [2, 3, 9];
  expect(() => compileStory(job, ok)).toThrow('chapters.0.picks.2');
});

test('a planned cut skips heavyweight analysis, retains edit guards, and never executes the local cut file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-auto-'));
  try {
    const p = base(), file = join(dir, 'project.json');
    p.meta.width = 1080; p.meta.height = 1920;
    p.media = {};
    writeFileSync(file, JSON.stringify(p));
    await expect(prepareFresh({ dir, duration: 96 })).rejects.toThrow('鏡頭不足');
    const job = { dir, key: '123', chapters: 1, per: 3, duration: 8, style: 'film' as const, cells: candidates(p, 4) };
    await writeFresh(job, story(1, 3));
    writeFileSync(join(dir, 'cut.ts'), 'throw Error("must not run")');
    await applyFresh(dir);
    expect(existsSync(join(dir, 'cache', 'analysis'))).toBe(false);
    const result = parseProject(JSON.parse(readFileSync(file, 'utf8')));
    expect(result.meta.duration).toBe(8);
    expect(result.tracks.find(t => t.kind === 'music')?.items.length).toBe(1);
    const plugin = readFileSync(join(dir, 'fx', 'autoStory.js'), 'utf8');
    expect(fxChecks({ 'autoStory.js': plugin }).filter(f => f.level === 'error')).toEqual([]);
    result.meta.name = '外部修改';
    writeFileSync(file, JSON.stringify(result));
    await expect(applyFresh(dir)).rejects.toThrow('保留原先變更');
    expect(JSON.parse(readFileSync(file, 'utf8')).meta.name).toEqual('外部修改');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
