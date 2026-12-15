import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRegistry, corePlugin, parseProject, type Plugin } from '@tellcut/engine';
import { cutSalt, makeOnce, prepareProject, runPool } from './prepare.ts';
import { ffprobe, run, probeSize } from './ffmpeg.ts';
import { analysisFiles } from './analysis.ts';

const stillPlugin: Plugin = { id: 't', items: [{ type: 't.still', label: 's', kind: 'overlay', params: [], build: () => null, draw: () => {},
  media: () => ({ videos: [], stills: [{ source: 's1', t: 1, w: 160 }] }) }] };

function project(sources: Record<string, string>) {
  return {
    version: 1,
    meta: { name: 't', width: 320, height: 180, fps: 30, duration: 3, plugins: [], cut: { crf: 23, preset: 'ultrafast' },
      mix: { master: 0.9, compressor: { threshold: -12, ratio: 3, attack: 0.01, release: 0.2 }, reverb: { seconds: 1, send: 0.3 } } },
    sources: Object.fromEntries(Object.entries(sources).map(([k, p]) => [k, { path: p, duration: 4, width: 320, height: 180 }])),
    media: {}, grids: [],
    tracks: [
      { id: 'v', kind: 'video', items: [{ id: 'c', source: 's1', in: 0.5, speed: 1, start: 0, end: 1,
        crop: { from: { x: 0.5, y: 0.5, zoom: 1 }, to: { x: 0.5, y: 0.5, zoom: 1 } } }] },
      { id: 'o', kind: 'overlay', items: [{ id: 'st', type: 't.still', start: 0, end: 1, params: {} }] },
      { id: 'a', kind: 'audio', items: [{ id: 'au', source: 's1', in: 1, start: 0, end: 1, rate: 1, gain: 0, fadeIn: 0, fadeOut: 0 }] },
    ],
  };
}

test('equal stamps: a relink and an in-place replacement invalidate video, still and audio, unchanged inputs hit cache', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relink-')), registry = createRegistry([corePlugin, stillPlugin]);
  const a = join(dir, 'a.mkv'), b = join(dir, 'b.mkv');
  for (const [file, color, hz] of [[a, 'red', '440'], [b, 'blue', '880']]) {
    await run(['-f', 'lavfi', '-i', `color=${color}:size=320x180:rate=30:duration=4`, '-f', 'lavfi', '-i', `sine=f=${hz}:duration=4`, '-c:v', 'ffv1', '-c:a', 'pcm_s16le', file]);
  }
  const size = Math.max(...[a,b].map(f => readFileSync(f).length));
  for (const file of [a, b]) {
    const raw = readFileSync(file);
    writeFileSync(file, Buffer.concat([raw, Buffer.alloc(size - raw.length)]));
    utimesSync(file, 1700000000, 1700000000);
  }
  const cut = async (file: string) => {
    const jobs: string[] = [];
    const index = await prepareProject(dir, registry, { project: parseProject(project({ s1: file })), log: x => jobs.push(x) });
    return { paths: [index.videos, index.stills, index.audio].map(group => Object.values(group)[0]), jobs };
  };
  const original = await cut('a.mkv');
  copyFileSync(a, join(dir, 'link.mkv'));
  utimesSync(join(dir, 'link.mkv'), 1700000000, 1700000000);
  const linked = await cut('link.mkv');
  expect(linked.paths.every((f,i) => f !== original.paths[i])).toBe(true);
  copyFileSync(b, join(dir, 'link.mkv'));
  utimesSync(join(dir, 'link.mkv'), 1700000000, 1700000000);
  const replaced = await cut('link.mkv');
  expect(replaced.paths.every((f,i) => f !== linked.paths[i])).toBe(true);
  expect(await cut('link.mkv')).toEqual({ paths: replaced.paths, jobs: [] });
}, 120000);

test('cuts every referenced clip, still and audio segment and writes the index', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=duration=4', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', join(dir, 'src.mp4')]);
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project({ s1: 'src.mp4' })));
  const index = await prepareProject(dir, createRegistry([corePlugin, stillPlugin]));
  const all = [...Object.values(index.videos), ...Object.values(index.stills), ...Object.values(index.audio)];
  expect(all.length).toBe(3);
  for (const rel of all) expect(existsSync(join(dir, rel))).toBe(true);
  expect(JSON.parse(readFileSync(join(dir, 'cache/index.json'), 'utf8'))).toEqual(index);
});

test('clips keep the source aspect even when the project frame is portrait', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-c:v', 'libx264', join(dir, 'src.mp4')]);
  const p = project({ s1: 'src.mp4' });
  p.meta.width = 180; p.meta.height = 320;
  p.tracks = [p.tracks[0]];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  const index = await prepareProject(dir, createRegistry([corePlugin]));
  const clip = join(dir, Object.values(index.videos)[0]);
  expect(await probeSize(clip)).toEqual({ width: 320, height: 180 });
});

test('a failed cut leaves no file behind, so the next run retries it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-c:v', 'libx264', join(dir, 'src.mp4')]);
  const p = project({ s1: 'src.mp4' });
  p.tracks = [p.tracks[0]];
  p.meta.cut.preset = 'no-such-preset';   // libx264 rejects it → ffmpeg fails
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  await expect(prepareProject(dir, createRegistry([corePlugin]))).rejects.toThrow(/ffmpeg exit/);
  const cuts = join(dir, 'cache/cuts');
  expect(existsSync(cuts) ? readdirSync(cuts) : []).toEqual([]);
});

test('changing encode settings or frame size re-cuts instead of reusing old clips', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-c:v', 'libx264', join(dir, 'src.mp4')]);
  const p = project({ s1: 'src.mp4' });
  p.tracks = [p.tracks[0]];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  const a = await prepareProject(dir, createRegistry([corePlugin]));
  p.meta.cut.crf = 30;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  const b = await prepareProject(dir, createRegistry([corePlugin]));
  expect(Object.values(b.videos)[0]).not.toBe(Object.values(a.videos)[0]);
});

test('declared source size or duration that does not match the file is rejected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-c:v', 'libx264', join(dir, 'src.mp4')]);
  const p = project({ s1: 'src.mp4' });
  (p.sources.s1 as any).width = 1920; (p.sources.s1 as any).height = 1080;
  p.tracks = [p.tracks[0]];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  await expect(prepareProject(dir, createRegistry([corePlugin]))).rejects.toThrow(/s1: declared 1920×1080, 4\.00 s; file is 320×180, 4\.\d\d s/);
});

test('missing music files are listed with the missing sources', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  const p: any = project({ s1: 'nope1.mp4' });
  p.media = { bgm: { path: 'media/gone.mp3' } };
  p.tracks.push({ id: 'mus', kind: 'music', items: [{ id: 'm', media: 'bgm', in: 0, start: 0, end: 1, gain: 0, fadeIn: 0, fadeOut: 0 }] });
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  await expect(prepareProject(dir, createRegistry([corePlugin, stillPlugin]))).rejects.toThrow(/Missing files:\n  s1: nope1\.mp4\n  bgm: media\/gone\.mp3/);
});

test('lists every missing source before cutting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  const p = project({ s1: 'nope1.mp4', s2: 'nope2.mp4' });
  (p.tracks[2].items[0] as any).source = 's2';
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  await expect(prepareProject(dir, createRegistry([corePlugin, stillPlugin]))).rejects.toThrow(/Missing files:\n  s1: nope1\.mp4\n  s2: nope2\.mp4/);
  expect(existsSync(join(dir, 'cache'))).toBe(false);
});

test('refuses a project whose plugin params name an unknown source, naming the item', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  const bad: Plugin = { id: 't', items: [{ type: 't.still', label: 's', kind: 'overlay', params: [], build: () => null, draw: () => {},
    media: () => ({ videos: [], stills: [{ source: 'nope', t: 1 }] }) }] };
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project({ s1: 'src.mp4' })));
  await expect(prepareProject(dir, createRegistry([corePlugin, bad]))).rejects.toThrow('Item "st" (t.still): unknown source "nope"');
});

test('media() gets the registry: a block hosting another (common.card) asks for its still, and that still is cut', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-c:v', 'libx264', join(dir, 'src.mp4')]);
  const host: Plugin = { id: 'h', items: [{ type: 'h.host', label: 'h', kind: 'overlay', params: [], build: () => null, draw: () => {},
    media: (item, p, types) => types?.('t.still')?.media?.(item, p, types) ?? { videos: [], stills: [] } }] };
  const p = project({ s1: 'src.mp4' });
  p.tracks = [{ id: 'o', kind: 'overlay', items: [{ id: 'hh', type: 'h.host', start: 0, end: 1, params: {} }] }] as any;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  const index = await prepareProject(dir, createRegistry([corePlugin, stillPlugin, host]));
  expect(Object.keys(index.stills)).toHaveLength(1);
  expect(existsSync(join(dir, Object.values(index.stills)[0]))).toBe(true);
}, 120000);

test('prepares an in-memory snapshot into a named index, leaving cache/index.json alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=duration=4', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', join(dir, 'src.mp4')]);
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project({ s1: 'src.mp4' })));
  const snap = parseProject(project({ s1: 'src.mp4' }));
  (snap.tracks[0].items[0] as any).in = 1;
  const seen: Array<[number, number]> = [];
  const index = await prepareProject(dir, createRegistry([corePlugin, stillPlugin]), { project: snap, indexFile: 'cache/index-job1.json', onProgress: (d, n) => seen.push([d, n]) });
  expect(existsSync(join(dir, 'cache/index.json'))).toBe(false);
  expect(JSON.parse(readFileSync(join(dir, 'cache/index-job1.json'), 'utf8'))).toEqual(index);
  expect(Object.keys(index.videos)[0]).toContain('|1.0000|');
  expect(seen[0]).toEqual([0, 3]);
  expect(seen.at(-1)).toEqual([3, 3]);
}, 120000);

test('after one cut fails, no new cuts start, the running ones are stopped and awaited, then the first error is thrown', async () => {
  const started: string[] = [];
  let slowSettled = false, slowAborted = false;
  const ac = new AbortController();
  const jobs = [
    async () => { started.push('fail'); throw new Error('cut failed'); },
    async () => {
      started.push('slow');
      await new Promise<void>((r) => { const t = setTimeout(r, 2000); ac.signal.addEventListener('abort', () => { slowAborted = true; clearTimeout(t); r(); }); });
      slowSettled = true;
    },
    async () => { started.push('later'); },
  ];
  await expect(runPool(jobs, 2, ac)).rejects.toThrow('cut failed');
  expect(started).toEqual(['fail', 'slow']);
  expect(slowAborted).toBe(true);
  expect(slowSettled).toBe(true);
});

test('stabilised cuts carry a salt of their own, so cuts made before the vidstab copy fix are re-cut', () => {
  const ref = { source: 's', in: 0, out: 1, speed: 1, interp: 'none' as const };
  expect(cutSalt(ref, '|18|medium|30')).toBe('|18|medium|30');
  expect(cutSalt({ ...ref, stab: { smoothing: 20, zoom: 3 } }, '|18|medium|30')).toBe('|18|medium|30|vs2');
});

test('peaks (common.audiogram): the analysis copy when there is one, computed with ffmpeg when not; listed in the index', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  // 2 s of a tone that is loud for the first second and silent for the second
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-af', "volume='if(lt(t,1),0.8,0)':eval=frame", '-c:v', 'libx264', '-c:a', 'aac', '-shortest', join(dir, 'a.mp4')]);
  copyFileSync(join(dir, 'a.mp4'), join(dir, 'b.mp4'));
  // b has an analysis already: its peaks.json is copied as it is (made up here, so the copy can be told from a computed one)
  const made = { rate: 100, peaks: [0.25, 0.5, 0.75] };
  mkdirSync(dirname(analysisFiles(dir, join(dir, 'b.mp4')).peaks), { recursive: true });
  writeFileSync(analysisFiles(dir, join(dir, 'b.mp4')).peaks, JSON.stringify(made));
  const level: Plugin = { id: 'l', items: [{ type: 'l.level', label: 'l', kind: 'overlay', params: [], build: () => null, draw: () => {},
    media: () => ({ videos: [], stills: [], peaks: ['s1', 's2', 's1'] }) }] };
  const p = project({ s1: 'a.mp4', s2: 'b.mp4' });
  p.tracks = [{ id: 'o', kind: 'overlay', items: [{ id: 'lv', type: 'l.level', start: 0, end: 1, params: {} }] }] as any;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  const index = await prepareProject(dir, createRegistry([corePlugin, level]));
  expect(Object.keys(index.peaks!).sort()).toEqual(['s1', 's2']);
  expect(index.peaks!.s1).toMatch(/^cache\/peaks\/\w+\.json$/);
  const a = JSON.parse(readFileSync(join(dir, index.peaks!.s1), 'utf8'));
  expect(a.rate).toBe(100);
  expect(a.peaks.length).toBeGreaterThan(390);
  expect(Math.max(...a.peaks.slice(10, 90))).toBeGreaterThan(0.05);   // lavfi's sine is at 1/8 of full scale
  expect(Math.max(...a.peaks.slice(120, 390))).toBeLessThan(0.01);
  expect(JSON.parse(readFileSync(join(dir, index.peaks!.s2), 'utf8'))).toEqual(made);
  expect(readdirSync(join(dir, 'cache/peaks')).filter((f) => f.includes('.tmp.'))).toEqual([]);
  // a second run finds them made
  expect((await prepareProject(dir, createRegistry([corePlugin, level]))).peaks).toEqual(index.peaks);
}, 120000);

test('peaks of an unknown source are refused like any other media reference', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  const bad: Plugin = { id: 'l', items: [{ type: 'l.level', label: 'l', kind: 'overlay', params: [], build: () => null, draw: () => {},
    media: () => ({ videos: [], stills: [], peaks: ['nope'] }) }] };
  const p = project({ s1: 'src.mp4' });
  p.tracks = [{ id: 'o', kind: 'overlay', items: [{ id: 'lv', type: 'l.level', start: 0, end: 1, params: {} }] }] as any;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  await expect(prepareProject(dir, createRegistry([corePlugin, bad]))).rejects.toThrow('Item "lv" (l.level): unknown source "nope"');
});

test('two prepareProject runs of one folder at once both resolve, and every cut is whole (one cuts, the other waits for it)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-'));
  await run(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=4', '-c:v', 'libx264', join(dir, 'src.mp4')]);
  const p = project({ s1: 'src.mp4' });
  (p.sources.s1 as any).width = 640; (p.sources.s1 as any).height = 360;
  p.meta.duration = 4; p.meta.cut.preset = 'medium';
  const clip = (i: number) => ({ id: `c${i}`, source: 's1', in: i * 0.7, speed: 1, start: i, end: i + 1,
    crop: { from: { x: 0.5, y: 0.5, zoom: 1 }, to: { x: 0.5, y: 0.5, zoom: 1 } } });
  p.tracks = [{ id: 'v', kind: 'video', items: [0, 1, 2, 3].map(clip) }] as any;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  const reg = createRegistry([corePlugin]);
  const [a, b] = await Promise.all([prepareProject(dir, reg), prepareProject(dir, reg)]);
  expect(b.videos).toEqual(a.videos);
  expect(Object.keys(a.videos)).toHaveLength(4);
  // the same cuts made by one run alone, in a folder of their own (a cut carries handles, so its length is not just the clip's)
  const solo = mkdtempSync(join(tmpdir(), 'prep-'));
  copyFileSync(join(dir, 'src.mp4'), join(solo, 'src.mp4'));
  writeFileSync(join(solo, 'project.json'), JSON.stringify(p));
  const ref = await prepareProject(solo, reg);
  const frames = (f: string) => ffprobe(['-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f]).then(Number);
  for (const [key, rel] of Object.entries(a.videos)) expect([key, await frames(join(dir, rel))]).toEqual([key, await frames(join(solo, ref.videos[key]))]);
  expect(readdirSync(join(dir, 'cache/cuts')).filter((f) => f.includes('.tmp'))).toEqual([]);
}, 120000);

test('makeOnce: a second request for a file being made waits for it; after a failed one it makes the file itself', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-')), final = join(dir, 'x.mp4'), signal = new AbortController().signal;
  const temps: string[] = [];
  let release!: () => void;
  const first = makeOnce(final, { signal }, async (tmp) => { temps.push(tmp); await new Promise<void>((r) => { release = r; }); writeFileSync(tmp, 'a'); });
  let secondMade = false;
  const second = makeOnce(final, { signal }, async (tmp) => { secondMade = true; writeFileSync(tmp, 'b'); });
  await new Promise((r) => setTimeout(r, 20));
  release();
  await Promise.all([first, second]);
  expect([secondMade, readFileSync(final, 'utf8')]).toEqual([false, 'a']);
  expect(temps[0]).toMatch(new RegExp(`x\\.${process.pid}-[0-9a-f]{8}\\.tmp\\.mp4$`));   // the cleanup's .tmp.<ext> ending
  const other = join(dir, 'y.mp4');
  const failing = makeOnce(other, { signal }, async () => { throw new Error('cut failed'); });
  const after = makeOnce(other, { signal }, async (tmp) => { writeFileSync(tmp, 'c'); });
  await expect(failing).rejects.toThrow('cut failed');
  await after;
  expect(readFileSync(other, 'utf8')).toBe('c');
  expect(readdirSync(dir).sort()).toEqual(['x.mp4', 'y.mp4']);
});

test('music outside the project folder (or named with # and %) is copied into the cache for the export to serve', async () => {
  const root = mkdtempSync(join(tmpdir(), 'prep-')), dir = join(root, 'proj'), music = join(root, 'Music');
  mkdirSync(dir); mkdirSync(music);
  await run(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=4', '-c:v', 'libx264', join(dir, 'src.mp4')]);
  await run(['-f', 'lavfi', '-i', 'sine=duration=2', join(music, 'song #1 100%.mp3')]);
  const p: any = project({ s1: 'src.mp4' });
  p.tracks = [p.tracks[0], { id: 'mus', kind: 'music', items: [{ id: 'm', media: 'bgm', in: 0, start: 0, end: 1, gain: 0, fadeIn: 0, fadeOut: 0 }] }];
  p.media = { bgm: { path: '../Music/song #1 100%.mp3' } };
  writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
  const index = await prepareProject(dir, createRegistry([corePlugin]));
  expect(index.music!.bgm).toMatch(/^cache\/music\/[0-9a-f]{16}\.mp3$/);
  expect(readFileSync(join(dir, index.music!.bgm))).toEqual(readFileSync(join(music, 'song #1 100%.mp3')));
  expect(readdirSync(join(dir, 'cache/music'))).toEqual([index.music!.bgm.slice('cache/music/'.length)]);   // no temp left
});
