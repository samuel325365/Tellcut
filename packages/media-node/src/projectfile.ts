// The one way project.json is written (the server, npm run cut / new, accepting a proposal without the editor, the tools that add
// to it): atomic, the previous version kept in .history/, only the newest PROJECT_HISTORY_KEEP of them.
// Its writers live in different processes (the server's PUT, npm run cut, assets get, …). Each used to check the version and then
// write with nothing keeping another process out in between, so a rename saved by one and a media entry added by another could
// both report success while the file kept only one of them. Every write now holds cache/project.lock across processes, and the
// version check (`base`) and a tool's read-change-write (updateProjectFile) happen under it.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseProject, type Project } from '@tellcut/engine';
import { renameRetry } from './fsutil.ts';
import { tryLock } from './locks.ts';
import { nap } from './proc.ts';

/** Versions kept in .history/. */
export const PROJECT_HISTORY_KEEP = 20;
export const projectHash = (text: string) => createHash('sha1').update(text).digest('hex');

/** The project's write lock: held by whichever process is writing project.json (like cache/export.lock for exports). */
export const projectLock = (dir: string) => join(dir, 'cache', 'project.lock');

/** A write from a version (`base`) that is no longer the one on disk: nothing written, no history copy. The server answers it
 *  with 409 project.conflict, npm run cut with "edited while cutting". */
export class ProjectConflict extends Error {
  readonly code = 'project.conflict';
  constructor() { super('project.json 在這次寫入開始之後被改過（編輯器或其他工具），沒有寫入'); }
}

/** how long a writer waits for another process's hold (ms) before giving up with project.busy, and how often it looks. A hold is
 *  a few synchronous file operations (milliseconds), so a long wait means a holder stuck or a disk that hangs. */
const LOCK_WAIT = 5000, LOCK_EVERY = 15;
/** lock files this process holds now: locks.ts counts this process's own lock as free, so taking it again on the same call path
 *  would take it over (remove it) and the inner release would leave the rest of the outer hold unguarded */
const holding = new Set<string>();

/** `work` with the project's lock held. It must be synchronous and quick (reading and writing project.json): nothing slow
 *  (analysis, downloads, rendering) may run under it, and the wait blocks the caller's event loop (nap). */
function withProjectLock<T>(dir: string, work: () => T, wait = LOCK_WAIT): T {
  const file = projectLock(dir), key = resolve(file);
  if (holding.has(key)) throw new Error(`project.json's lock is already held on this call path (${file}): a nested write would drop it`);
  mkdirSync(join(dir, 'cache'), { recursive: true });
  const until = Date.now() + wait;
  for (;;) {
    let release: (() => void) | null = null;
    // tryLock's own EBUSY (a lock file still being deleted, open in an indexer) is one more reason to try again
    try { release = tryLock(file); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EBUSY') throw e; }
    if (release) {
      holding.add(key);
      try { return work(); } finally { holding.delete(key); release(); }
    }
    if (Date.now() >= until) throw Object.assign(new Error(`project.json 正被另一個程式寫入，等了 ${Math.round(wait / 1000)} 秒還沒好，稍後再試`), { code: 'project.busy' });
    nap(LOCK_EVERY);
  }
}

/** sortable and filename-safe; the per-process sequence keeps names in write order within one millisecond */
let seq = 0;
const stamp = () => `${new Date().toISOString().replace(/[:.]/g, '-')}_${String(++seq).padStart(6, '0')}`;

/** the write itself, the lock already held by the caller */
function writeHeld(dir: string, project: unknown, tag: string): string {
  const file = join(dir, 'project.json'), hist = join(dir, '.history');
  if (existsSync(file)) {
    mkdirSync(hist, { recursive: true });
    copyFileSync(file, join(hist, `${stamp()}_${tag}.json`));
  }
  const tmp = join(dir, `project.json.${process.pid}.tmp`), text = JSON.stringify(project, null, 2) + '\n';
  writeFileSync(tmp, text);
  renameRetry(tmp, file);
  // pruning is housekeeping after the write: a version another writer pruned first (ENOENT) or one held open for a moment must
  // not turn a save that happened into a failed one (the next write prunes what is left)
  try {
    if (existsSync(hist)) {
      const all = readdirSync(hist).filter((f) => f.endsWith('.json')).sort();
      for (const f of all.slice(0, Math.max(0, all.length - PROJECT_HISTORY_KEEP))) try { rmSync(join(hist, f), { force: true }); } catch { /* next time */ }
    }
  } catch { /* .history unreadable: next time */ }
  return projectHash(text);
}

export interface WriteOptions {
  /** the version (projectHash) the write was made from: another one on disk now is a ProjectConflict, checked under the lock */
  base?: string;
  /** how long to wait for another process's hold, in ms (tests) */
  wait?: number;
}

/** Writes project.json (`tag` names who wrote the version it replaces: editor, cut, new…); returns the hash of the text written. */
export function writeProjectFile(dir: string, project: unknown, tag: string, o: WriteOptions = {}): string {
  mkdirSync(dir, { recursive: true });
  return withProjectLock(dir, () => {
    if (o.base !== undefined) {
      let now: string | undefined;
      try { now = projectHash(readFileSync(join(dir, 'project.json'), 'utf8')); } catch { now = undefined; }
      if (now !== o.base) throw new ProjectConflict();
    }
    return writeHeld(dir, project, tag);
  }, o.wait);
}

/** A validated write (spec 2026-10-15-proposals-magnetic §6: accepting a proposal without the editor). Returns the project and the
 *  hash of what was written. The body is checked before the lock is taken. */
export function saveProjectFile(dir: string, body: unknown, tag: string, o: WriteOptions = {}): { project: Project; hash: string } {
  const project = parseProject(body);
  return { project, hash: writeProjectFile(dir, body, tag, o) };
}

/** Read, change and write project.json for a tool that adds to it (assets get, a score, a preset, accepting a proposal), all under
 *  one hold of the lock, so a save landing meanwhile (the editor, another tool) waits and is never written over. `mutate` changes
 *  `raw` in place, or returns the project to write instead (built anew from it). The result is validated before it is written. */
export function updateProjectFile(dir: string, mutate: (raw: any) => object | void, tag: string, o: { wait?: number } = {}): { project: Project; hash: string } {
  const file = join(dir, 'project.json');
  statSync(file);   // no project there: fails as the read would, before the lock makes a cache/ folder (or the project's) for it
  return withProjectLock(dir, () => {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const body = mutate(raw) ?? raw;
    const project = parseProject(body);
    return { project, hash: writeHeld(dir, body, tag) };
  }, o.wait);
}
