import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from './ingest.ts';
import { PROJECT_HISTORY_KEEP, ProjectConflict, projectHash, saveProjectFile, updateProjectFile, writeProjectFile } from './projectfile.ts';
import { holdProjectLock } from './test-media.ts';

// another writer pruning at the same time: readdirSync names a version already gone, or one held open (EPERM on Windows)
const race = vi.hoisted(() => ({ gone: [] as string[], held: [] as string[] }));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    readdirSync: ((p: any, o?: any) => { const r = real.readdirSync(p, o) as any[]; return race.gone.length && !o ? [...race.gone, ...r] : r; }) as typeof real.readdirSync,
    rmSync: ((p: any, o?: any) => { if (race.held.some((n) => String(p).endsWith(n))) throw Object.assign(new Error(`EPERM: ${p}`), { code: 'EPERM' }); return real.rmSync(p, o); }) as typeof real.rmSync,
  };
});
afterEach(() => { race.gone.length = 0; race.held.length = 0; });

test('a version another writer pruned first, or one held open, does not fail a save that happened', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-'));
  for (let i = 0; i < PROJECT_HISTORY_KEEP + 1; i++) writeProjectFile(dir, { v: i }, 'cut');
  race.gone.push('0000-already-pruned_cut.json');
  expect(() => writeProjectFile(dir, { v: 'gone' }, 'cut')).not.toThrow();
  race.gone.length = 0;
  race.held.push(readdirSync(join(dir, '.history')).sort()[0]);
  expect(() => writeProjectFile(dir, { v: 'held' }, 'cut')).not.toThrow();
  expect(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).v).toBe('held');
});

test('every write keeps the old version in .history (in write order, even within a millisecond) and only the newest 20 stay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-'));
  for (let i = 0; i < 25; i++) writeProjectFile(dir, { v: i }, 'cut');
  const hist = readdirSync(join(dir, '.history')).sort();
  expect(hist).toHaveLength(PROJECT_HISTORY_KEEP);
  expect(hist.map((f) => JSON.parse(readFileSync(join(dir, '.history', f), 'utf8')).v)).toEqual(Array.from({ length: 20 }, (_, i) => i + 4));
  expect(hist.every((f) => f.endsWith('_cut.json'))).toBe(true);
});

test('it hands back the hash of what it wrote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-'));
  expect(writeProjectFile(dir, { v: 1 }, 'new')).toBe(projectHash(readFileSync(join(dir, 'project.json'), 'utf8')));
});

const blank = async () => {
  const projectsDir = mkdtempSync(join(tmpdir(), 'pf-')), dir = join(projectsDir, 'p');
  await createProject({ id: 'p', inputs: [], projectsDir, blank: true });
  return dir;
};
const file = (dir: string) => join(dir, 'project.json');
const read = (dir: string) => JSON.parse(readFileSync(file(dir), 'utf8'));
const versions = (dir: string) => (existsSync(join(dir, '.history')) ? readdirSync(join(dir, '.history')).length : 0);
const lockLeft = (dir: string) => existsSync(join(dir, 'cache', 'project.lock'));
const codeOf = (f: () => unknown) => { try { f(); } catch (e) { return (e as { code?: unknown }).code ?? (e as Error).constructor.name; } return 'no error'; };

test('a write from an older version waits for another process holding the lock, then is refused: its version stays', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-')), old = writeProjectFile(dir, { v: 'old' }, 'new');
  const other = JSON.stringify({ v: 'other' });
  const h = await holdProjectLock(dir, { ms: 500, text: other });
  const t0 = Date.now();
  expect(() => writeProjectFile(dir, { v: 'mine' }, 'editor', { base: old })).toThrow(ProjectConflict);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
  await h.done;
  expect(readFileSync(file(dir), 'utf8')).toBe(other);
  expect(versions(dir)).toBe(0);                                 // a refused write keeps no copy
  expect(lockLeft(dir)).toBe(false);
  // from the version on disk it writes
  expect(() => writeProjectFile(dir, { v: 'mine' }, 'editor', { base: projectHash(other) })).not.toThrow();
  expect(read(dir).v).toBe('mine');
}, 30000);

test('updateProjectFile waits for another process holding the lock, then makes its change on top of that one', async () => {
  const dir = await blank();
  const h = await holdProjectLock(dir, { ms: 500, text: JSON.stringify({ ...read(dir), meta: { ...read(dir).meta, name: 'by-editor' } }) });
  updateProjectFile(dir, (p) => { p.media.x = { path: 'media/x.wav', duration: 1 }; }, 'assets');
  await h.done;
  const now = read(dir);
  expect([now.meta.name, now.media.x?.path]).toEqual(['by-editor', 'media/x.wav']);
}, 30000);

test('a lock whose process is gone does not hold a write up', async () => {
  const dir = await blank();
  mkdirSync(join(dir, 'cache'), { recursive: true });
  writeFileSync(join(dir, 'cache', 'project.lock'), JSON.stringify({ pid: 999999, started: 1 }));
  const t0 = Date.now();
  updateProjectFile(dir, (p) => { p.meta.name = 'written'; }, 'assets');
  expect(Date.now() - t0).toBeLessThan(2000);
  expect([read(dir).meta.name, lockLeft(dir)]).toEqual(['written', false]);
});

test('a lock held past the wait is project.busy, and nothing is written', async () => {
  const dir = await blank(), before = readFileSync(file(dir), 'utf8');
  const h = await holdProjectLock(dir, { ms: 20000 });
  try {
    expect(codeOf(() => writeProjectFile(dir, { v: 1 }, 'editor', { wait: 200 }))).toBe('project.busy');
    expect(codeOf(() => updateProjectFile(dir, (p) => { p.meta.name = 'x'; }, 'assets', { wait: 200 }))).toBe('project.busy');
    expect(readFileSync(file(dir), 'utf8')).toBe(before);
  } finally { h.kill(); }
  await h.done;
}, 30000);

test('a write that throws (invalid, from an older version, a mutate that throws) leaves no lock and no copy; the next one writes', async () => {
  const dir = await blank(), before = readFileSync(file(dir), 'utf8'), n = versions(dir);
  expect(codeOf(() => updateProjectFile(dir, (p) => { p.meta.width = -1; }, 'assets'))).toBe('ProjectError');
  expect(codeOf(() => updateProjectFile(dir, () => { throw new Error('mine'); }, 'assets'))).toBe('Error');
  expect(codeOf(() => writeProjectFile(dir, { v: 1 }, 'editor', { base: 'not-this-one' }))).toBe('project.conflict');
  expect(codeOf(() => saveProjectFile(dir, { v: 1 }, 'claude'))).toBe('ProjectError');
  expect([readFileSync(file(dir), 'utf8'), versions(dir), lockLeft(dir)]).toEqual([before, n, false]);
  updateProjectFile(dir, (p) => { p.meta.name = 'after'; }, 'assets');
  expect([read(dir).meta.name, versions(dir), lockLeft(dir)]).toEqual(['after', n + 1, false]);
});

test('updateProjectFile writes the project mutate returns, when it returns one', async () => {
  const dir = await blank();
  const r = updateProjectFile(dir, (p) => ({ ...p, meta: { ...p.meta, name: 'returned' } }), 'claude');
  expect([read(dir).meta.name, r.project.meta.name, r.hash]).toEqual(['returned', 'returned', projectHash(readFileSync(file(dir), 'utf8'))]);
});

test('a write nested inside another on one call path is refused: this process taking the lock again would drop the outer hold', async () => {
  const dir = await blank();
  expect(() => updateProjectFile(dir, () => { writeProjectFile(dir, { v: 1 }, 'cut'); }, 'assets')).toThrow(/already/);
  expect(lockLeft(dir)).toBe(false);
});
