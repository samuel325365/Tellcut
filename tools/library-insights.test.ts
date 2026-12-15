import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { libraryHistory, libraryRoot, listLibrary, previewBlock, readBlock, readStyle, SCORE_LIBRARY } from '@tellcut/media-node';
import { fxModule, makeProject, tempProjects } from '@tellcut/media-node/library/fixture';
import { libraryCommand } from './library.ts';

const run = (projects: string, ...args: string[]) => libraryCommand(args, { projects, thumb: false });
const item = (type: string) => ({ type, start: 0, end: 2 });
const withMusic = { kind: 'music', items: [{ media: 'score-intro', start: 0, end: 12 }] };
function timeline(dir: string, tracks: unknown[], fx = ['fx/chalk.js'], seconds = 2000) {
  const meta = { fx, preset: { id: 'custom', fields: { genre: 'travel', look: 'mobile' } } };
  const file = join(dir, 'project.json');
  writeFileSync(file, JSON.stringify({ meta, tracks }));
  utimesSync(file, seconds, seconds);
}

test('usage follows the current timeline and its sidecars, even after a cached query', () => {
  const projects = tempProjects(), p = makeProject(projects, 'p1'), cache = join(projects, 'cache.json');
  const history = () => libraryHistory(projects, cache);
  const t = item('fx.chalk-title');
  const sidecar = join(p, 'media', 'score-intro.json');
  timeline(p, [{ kind: 'overlay', items: [t, t, { ...t, end: 0 }, { ...t, hidden: true }] },
    { kind: 'sfx', muted: true, items: [item('common.tap')] }, withMusic]);
  timeline(makeProject(projects, '_example'), [withMusic]);
  writeFileSync(join(makeProject(projects, 'broken'), 'project.json'), '{bad');
  expect(history().map(f => f.id)).toEqual(['p1']);
  expect(history()[0].counts).toEqual({ 'fx.chalk-title': 2 });
  writeFileSync(sidecar, JSON.stringify({ style: 'street-jazz' }));
  expect(history()[0].counts).toEqual({ 'fx.chalk-title': 2, 'music:street-jazz': 1 });
  writeFileSync(sidecar, JSON.stringify({ style: 'other' }));
  expect(history()[0].counts['music:other']).toBe(1);
  timeline(p, []);
  expect(history()).toEqual([]);
  timeline(p, [{ kind: 'video', items: [{ media: 'camera', start: 0, end: 10 }] }]);
  expect(history().map(f => f.id)).toEqual(['p1']);
  writeFileSync(cache, 'bad cache');
  expect(history()[0].counts).toEqual({});
});

test('pick reports real copies, filters by look, ranks genre and excludes recent looks', async () => {
  const projects = tempProjects(), p1 = makeProject(projects, 'p1');
  const p2 = makeProject(projects, 'p2', { fx: fxModule(['fx.other']) });
  const p3 = makeProject(projects, 'p3');
  const root = libraryRoot(projects);
  await run(projects, 'save', 'p1', 'fx/chalk.js');
  const version = readBlock(root, 'chalk-title')!.version;
  await run(projects, 'tag', 'chalk-title', '--genres', '旅遊,旅遊, vlog', '--looks', 'mint');
  expect(readBlock(root, 'chalk-title')).toMatchObject({ version, tags: { genres: ['旅遊', 'vlog'], looks: ['mint'] } });
  await run(projects, 'use', 'p2', 'chalk-title');
  const t = item('fx.chalk-title');
  timeline(p1, [{ kind: 'overlay', items: [t] }]);
  timeline(p2, [{ kind: 'overlay', items: [t, t] }], ['fx/lib/chalk-title/_entry.js'], 3000);
  timeline(p3, [{ kind: 'overlay', items: [t, t, t] }]);
  const list = await run(projects, 'list');
  expect(list).toContain('3次/2片 最近 p2,p1');
  expect(list).toContain('旅遊,vlog,travel');
  expect(list).not.toContain('p3');
  const pick = await run(projects, 'pick', '--genre', 'travel', '--look', 'mint', '--limit', '1');
  expect(pick.split('\n')).toHaveLength(1);
  expect(pick).toContain('fx.chalk-title');
  expect(pick).toContain('use chalk-title');
  expect(pick).not.toMatch(/最近|題材|風格/);
  expect(await run(projects, 'pick', '--look', 'mint', '--avoid', '1')).not.toContain('fx.chalk-');
  await run(projects, 'refresh', 'chalk-title');
  await run(projects, 'save', 'p1', 'fx/chalk.js');
  expect(readBlock(root, 'chalk-title')!.tags?.looks).toEqual(['mint']);
  await run(projects, 'tag', 'chalk-title', '--looks', '-');
  expect(readBlock(root, 'chalk-title')!.tags).toEqual({ genres: ['旅遊', 'vlog'] });
});

test('music aliases are grouped across the shared and personal libraries, counted and kept available', async () => {
  const projects = tempProjects(), dir = makeProject(projects, 'p1'), root = libraryRoot(projects);
  const source = readFileSync(join(SCORE_LIBRARY, 'steelpan-bossa.js'), 'utf8');
  writeFileSync(join(dir, 'score', 'summer.js'), source.replace('steelpan-bossa', 'summer'));
  await expect(run(projects, 'save', 'p1', 'score/summer.js')).rejects.toThrow(/steelpan-bossa.*--keep-both/);
  await expect(run(projects, 'save', 'p1', 'score/summer.js', '--replace')).rejects.toThrow(/steelpan-bossa/);
  expect(listLibrary(root).styles).toHaveLength(0);
  await run(projects, 'save', 'p1', 'score/summer.js', '--keep-both');
  await run(projects, 'tag', 'summer', '--style', '--genres', 'travel', '--looks', 'beach');
  await run(projects, 'save', 'p1', 'score/summer.js');
  timeline(dir, [withMusic]);
  writeFileSync(join(dir, 'media', 'score-intro.json'), JSON.stringify({ style: 'summer' }));
  expect(await run(projects, 'list')).toMatch(/summer.*1次\/1片.*beach.*steelpan-bossa/);
  const pick = await run(projects, 'pick', '--kind', 'music', '--look', 'beach');
  expect(pick.split('\n')).toHaveLength(1);
  expect(pick).toMatch(/steelpan-bossa.*1次\/1片.*≈summer/);
  expect(await run(projects, 'pick', '--kind', 'music', 'steelpan-bossa', '--avoid', '1')).not.toContain('steelpan-bossa');
  expect(readStyle(root, 'summer')?.tags?.looks).toEqual(['beach']);
});

test('preset matching ignores key order and aliases while preserving parameter and sound variants', async () => {
  const projects = tempProjects(), root = libraryRoot(projects), projectDir = makeProject(projects, 'p1');
  function write(name: string, defaults: Record<string, unknown>, sound?: string) {
    const p = { preset: 1, type: 'fx.' + name, label: name, doc: '', base: 'common.heading', defaults,
      sounds: sound ? { ['fx.' + name + 'sound']: { base: sound } } : undefined };
    const file = 'fx/' + name + '.js';
    writeFileSync(join(projectDir, file), 'export default ' + JSON.stringify(p) + ';');
    return file;
  }
  const save = (file: string, ...flags: string[]) => run(projects, 'save', 'p1', file, ...flags);
  await expect(save(write('empty', {}))).rejects.toThrow(/common.heading/);
  const look = { size: 6.1, hl: '#68ffcf' };
  await save(write('first', look, 'common.buzz'));
  const copy = write('second', { hl: look.hl, size: look.size }, 'common.buzz');
  const preview = await previewBlock({ root, projectDir, projectId: 'p1', file: copy });
  expect(preview.conflict?.equivalent).toBe('fx.first');
  await expect(save(copy)).rejects.toThrow(/first.*--keep-both/);
  await save(copy, '--keep-both');
  await save(write('different', { ...look, size: 6.2 }, 'common.buzz'));
  await save(write('silent', look));
  expect(listLibrary(root).blocks).toHaveLength(4);
  expect(await run(projects, 'pick', 'fx.second')).toMatch(/fx.second.*≈fx.first/);
  expect(await run(projects, 'pick', 'fx.secondsound', '--kind', 'sfx')).toContain('common.buzz');
  timeline(projectDir, [{ kind: 'sfx', items: [item('fx.firstsound')] }], ['fx/first.js']);
  expect(await run(projects, 'pick', 'common.buzz', '--kind', 'sfx', '--avoid', '1')).not.toContain('common.buzz');
});

test('invalid flags fail before modifying the library', async () => {
  const projects = tempProjects();
  for (const args of [['pick', '--limit', '0'], ['pick', '--avoid', '-1'], ['pick', '--kind', 'other'], ['tag', 'abc']]) {
    await expect(run(projects, ...args)).rejects.toThrow(/用法/);
  }
});
