// "Export this project as it is now", shared by the server's export job (apps/server export.ts) and the command line
// (tools/render.ts, which batch:render queues): the project is read once by the caller and every step works on that copy. The
// command line used to read project.json again for the name, inside the prepare step, in the player and for the credits, so an
// edit made while it ran (the editor, npm run cut, an agent) reached the film: the clips of one version, the name and length of another.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Project, Registry } from '@tellcut/engine';
import { nextExportBase } from './exports.ts';
import { prepareProject } from './prepare.ts';
import { renderVideo, sitePath, type PlayerTarget } from './render.ts';
import { refreshCredits } from './sources/project.ts';
import { snapshotStamp } from './stills.ts';

/** What `withSnapshot` hands its callback. `indexFile`: where the prepare step writes the snapshot's cache index (relative to the
 *  project folder). `target()`: the player on the snapshot and that index; a function because the player can only be pointed at
 *  a folder inside the tellcut folder, and a project elsewhere (the server's tests) should fail in the prepare step for its own
 *  reason, as it did before, not here. */
export interface Snapshot { indexFile: string; target(): PlayerTarget }

/** `project` written next to project.json as `.export-<stamp>.json` (the player reads only that file, and the prepare step's
 *  index goes to `cache/index-<stamp>.json`, never the live cache/index.json), handed to `use`, and both removed afterwards
 *  whatever happens: done, failed or cancelled. A leftover of a process that died meanwhile is removed by the server's start-up
 *  cleanup (SNAPSHOT_FILE / SNAPSHOT_INDEX). */
export async function withSnapshot<T>(dir: string, project: Project, use: (s: Snapshot) => Promise<T>): Promise<T> {
  const tag = snapshotStamp(), file = `.export-${tag}.json`, indexFile = `cache/index-${tag}.json`;
  try {
    writeFileSync(join(dir, file), JSON.stringify(project));
    return await use({ indexFile, target: () => ({ project: `${sitePath(dir)}/${file}`, media: 'cache', index: indexFile }) });
  } finally {
    rmSync(join(dir, file), { force: true });
    rmSync(join(dir, indexFile), { force: true });
  }
}

export interface ExportFilmOpts {
  /** the project folder, and its id (the film's name when the project has none) */
  dir: string; id: string;
  /** the project as it is when the export starts: the film is made of this alone, whatever is written to project.json meanwhile */
  project: Project; registry: Registry;
  from?: number; to?: number; signal?: AbortSignal;
  /** every line of the export's .log, as it is written */
  log: (line: string) => void;
  /** how far the whole export is (0–0.95: the prepare step the first quarter, the frames the next 70 %, the mix the rest) and what
   *  it is doing: `prepare`, `prepare d/n`, `frame f/n` (the server's job progress) */
  onProgress?: (fraction: number, message: string) => void;
}
export interface ExportFilmResult {
  /** the film and its .log (absolute paths, in exports/) */
  file: string; log: string; seconds: number;
}

/** The film of `project` into exports/<name>-<YYYYMMDD-HHmm>.mp4, with its .log beside it (written whatever happens, so a failed
 *  or cancelled export says why). Cuts the clips it uses into cache/ first, then drives the player frame by frame, then writes
 *  the credits of what it uses. Rejects as the step that failed did (an AbortError when `signal` aborts). The caller holds the
 *  project's export lock (tryExportLock) and has refused effects that did not load. */
export async function exportFilm(o: ExportFilmOpts): Promise<ExportFilmResult> {
  const { dir, project } = o;
  mkdirSync(join(dir, 'exports'), { recursive: true });
  const base = nextExportBase(dir, project.meta.name, o.id);
  const lines: string[] = [];
  const log = (l: string) => { lines.push(l); o.log(l); };
  const progress = o.onProgress ?? (() => {});
  const t0 = Date.now();
  try {
    log(`export ${o.id} ${o.from ?? 0}–${o.to ?? project.meta.duration} s`);
    const file = await withSnapshot(dir, project, async (snap) => {
      progress(0, 'prepare');
      await prepareProject(dir, o.registry, { project, indexFile: snap.indexFile, signal: o.signal, log,
        onProgress: (d, n) => progress(0.25 * (n ? d / n : 1), `prepare ${d}/${n}`) });
      return renderVideo({ target: snap.target(), out: `${base}.mp4`, from: o.from, to: o.to, signal: o.signal, log,
        onProgress: (f, n) => progress(0.25 + 0.7 * (f / n), `frame ${f}/${n}`) });
    });
    const seconds = +((Date.now() - t0) / 1000).toFixed(1);
    log(`done in ${seconds} s`);
    // the credits of what this film uses; a credits file that cannot be written must not fail the export. The async one: waiting
    // for another process's assets lock must not stop the server answering
    try { if (await refreshCredits(dir, { project })) log('credits → media/CREDITS.md'); } catch (e) { log(`credits not written: ${(e as Error).message}`); }
    return { file, log: `${base}.log`, seconds };
  } catch (e) {
    log(o.signal?.aborted ? 'cancelled' : `failed: ${(e as Error)?.message ?? e}`);
    throw e;
  } finally {
    writeFileSync(`${base}.log`, lines.join('\n') + '\n');
  }
}
