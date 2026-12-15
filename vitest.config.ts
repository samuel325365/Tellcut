// Fast needs no browser. Browser runs two files at a time. Golden draws several cases in one
// Chrome and runs last, avoiding contention with the editor and export tests.
// Each project needs a separate groupOrder for Vitest 4 to honour its worker limit.
import { configDefaults, defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';

const GOLDEN_TESTS = ['packages/plugin-common/golden/golden.test.ts'];
export const BROWSER_TESTS = [
  'apps/editor/src/*.e2e.test.ts',
  'apps/server/src/export.test.ts',
  'packages/media-node/src/golden.test.ts',
  'packages/media-node/src/library/*.e2e.test.ts',
  'packages/media-node/src/shapes.test.ts',
  'packages/media-node/src/transitions.test.ts',
  ...GOLDEN_TESTS,
  'tools/check/page.test.ts',
  'tools/render.test.ts',
  'tools/site.test.ts',
];

const esbuild = { jsx: 'automatic', jsxImportSource: 'preact' } as const;
const shared = {
  include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'apps/*/src/**/*.test.tsx', 'tools/**/*.test.ts', 'packages/plugin-common/golden/*.test.ts'],
  exclude: [...configDefaults.exclude],
  environment: 'node',
  globals: true,
  testTimeout: 60000,
  // e2e setup hooks build sources, analyse them and start Chrome; under a full parallel run that can pass 60 s
  hookTimeout: 120000,
  // tools/test-workers.ts: a log of which file each worker ran and how it ended (a worker that dies mid-run)
  setupFiles: ['apps/editor/src/test-setup.ts', 'tools/test-workers.ts'],
  // the tests' scratch folders in the system temp folder are removed after the run (tools/test-cleanup.ts); the tests
  // transcribe with a small speech model (tools/test-env.ts)
  globalSetup: ['tools/test-cleanup.ts', 'tools/test-env.ts', 'tools/test-workers.ts'],
};

export default defineConfig({
  esbuild,
  test: {
    // each project spells out its options rather than `extends: true`, which would add the root's include to the browser group's
    projects: [
      { esbuild, test: { ...shared, name: 'fast', exclude: [...shared.exclude, ...BROWSER_TESTS],
        // Windows workers also launch media tools. Leave room for those children to start within Vitest's deadline.
        ...(process.platform === 'win32' && { maxWorkers: Math.min(4, availableParallelism()) }) } },
      // the browser group runs the built player and editor: tools/test-builds.ts stops it when either build is missing or stale
      { esbuild, test: { ...shared, name: 'browser', include: BROWSER_TESTS, exclude: [...shared.exclude, ...GOLDEN_TESTS], globalSetup: [...shared.globalSetup, 'tools/test-builds.ts'],
        maxWorkers: 2, sequence: { groupOrder: 1 } } },
      { esbuild, test: { ...shared, name: 'golden', include: GOLDEN_TESTS, globalSetup: [...shared.globalSetup, 'tools/test-builds.ts'],
        maxWorkers: 1, sequence: { groupOrder: 2 } } },
    ],
  },
});
