import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProblems } from './test-builds.ts';
import config from '../vitest.config.ts';

test('the browser tests stop on a missing or stale build and name the command, without building', () => {
  const root = mkdtempSync(join(tmpdir(), 'builds-')), old = new Date(Date.now() - 60_000), now = new Date(), later = new Date(Date.now() + 60_000);
  try {
    for (const d of ['apps/player/src', 'apps/player/dist', 'apps/editor/src', 'apps/editor/dist']) mkdirSync(join(root, d), { recursive: true });
    for (const f of ['apps/player/src/main.ts', 'apps/editor/src/main.tsx']) { writeFileSync(join(root, f), 'x'); utimesSync(join(root, f), old, old); }
    expect(buildProblems(root)).toEqual(['apps/player/dist is missing: run npm run build:player', 'apps/editor/dist is missing: run npm run build:editor']);
    for (const f of ['apps/player/dist/index.html', 'apps/editor/dist/index.html']) { writeFileSync(join(root, f), 'x'); utimesSync(join(root, f), now, now); }
    expect(buildProblems(root)).toEqual([]);
    utimesSync(join(root, 'apps/editor/src/main.tsx'), later, later);
    expect(buildProblems(root)).toEqual(['apps/editor/dist is older than its source: run npm run build:editor']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('both groups that use a browser check the builds after the shared global setups', () => {
  const setups = (name: string) => {
    const p = (config.test?.projects as { test?: { name?: string; globalSetup?: string | string[] } }[]).find((w) => w.test?.name === name);
    return [p?.test?.globalSetup ?? []].flat();
  };
  expect(setups('fast')).not.toContain('tools/test-builds.ts');
  expect(setups('browser')).toEqual([...setups('fast'), 'tools/test-builds.ts']);
  expect(setups('browser')).toContain('tools/test-cleanup.ts');
  expect(setups('golden')).toEqual(setups('browser'));
});

test('the browser group keeps to two files at once, after the fast group, even in a bare `npx vitest run`', () => {
  const group = (name: string) => (config.test?.projects as { test?: { name?: string; maxWorkers?: number; sequence?: { groupOrder?: number } } }[])
    .find((w) => w.test?.name === name)?.test;
  expect(group('browser')?.maxWorkers).toBe(2);
  expect(group('golden')?.maxWorkers).toBe(1);
  expect(group('golden')?.sequence?.groupOrder).toBeGreaterThan(group('browser')?.sequence?.groupOrder ?? 0);
  // vitest 4 sizes a pool per groupOrder: the two groups sharing one would make it refuse the run or ignore the limit
  expect(group('browser')?.sequence?.groupOrder).toBeGreaterThan(group('fast')?.sequence?.groupOrder ?? 0);
});
