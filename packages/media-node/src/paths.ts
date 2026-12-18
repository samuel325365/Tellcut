// Where Tellcut lives (spec 2026-10-17-studio-handover): tellcut/ is handed over on its own, so every path is inside it.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { sweepScratch } from './scratch.ts';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** the tellcut/ folder itself */
export const TELLCUT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export const TEST_TEMP_ROOT = join(TELLCUT_ROOT, '.cache', 'tests');

let lastSweep = 0;

/** Each caller owns one directory. In tests keep it inside the current run for teardown. */
export function makeScratchDir(prefix: string): string {
  if (!/^[a-z0-9-]+$/i.test(prefix)) throw new Error('Expected a scratch directory prefix');
  const temp = resolve(tmpdir());
  if (temp.startsWith(TEST_TEMP_ROOT + sep)) return mkdtempSync(join(temp, prefix));
  const root = join(TELLCUT_ROOT, '.cache', 'tmp');
  mkdirSync(root, { recursive: true });
  if (Date.now() - lastSweep > 3600_000) {
    lastSweep = Date.now();
    try { sweepScratch(root, true); } catch { /* cleanup is best effort */ }
  }
  return mkdtempSync(join(root, 'tc-' + process.pid + '-' + prefix.replace(/-$/, '') + '-'));
}

/** a project id (= its folder name): letters, digits, _ and -, not starting with _ or - (`_home`, `_gallery`… are not projects) */
export const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
