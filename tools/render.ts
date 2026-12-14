// CLI around the shared renderer in @tellcut/media-node.
//   npx tsx tools/render.ts --project <id> [--stills 1.5,3] [--from s --to s]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseProject } from '@tellcut/engine';
import { exportBusy, exportFilm, openPage, playerUrl, prepareProject, projectRegistry, tryExportLock, withSnapshot } from '@tellcut/media-node';
import { plugins } from '@tellcut/plugins';
import { projectArgOrExit } from './project-arg.ts';
import { secs, secsList } from '@tellcut/plugin-common/speech';
import { parseArgsOrExit, type FlagSpec } from './args.ts';
export { TELLCUT_ROOT, openPage, playerPath, playerUrl, projectTarget, renderVideo, type PageSession } from '@tellcut/media-node';

const USAGE = '用法：npx tsx tools/render.ts --project <專案> [--stills 1.5,3] [--from 秒 --to 秒]';
/** what render takes (batch/render.ts passes on all but --project) */
export const RENDER_FLAGS: FlagSpec = { '--project': 'value', '--stills': 'value', '--from': 'value', '--to': 'value' };

export interface RenderArgs { stills?: number[]; from?: number; to?: number }
/** --stills, --from and --to as times (seconds or m:ss), checked before the lock and the clips: --stills a drew a frame at NaN,
 *  --from abc rendered from NaN */
export function renderArgs(get: (k: string) => string | undefined): RenderArgs {
  const stills = get('--stills'), from = get('--from'), to = get('--to');
  return { stills: stills === undefined ? undefined : secsList(stills, '--stills'), from: from === undefined ? undefined : secs(from, '--from 的時間'), to: to === undefined ? undefined : secs(to, '--to 的時間') };
}

async function main() {
  const a = parseArgsOrExit(process.argv.slice(2), RENDER_FLAGS, USAGE, { maxWords: 0 });
  const projectId = a.get('--project')!, pdir = projectArgOrExit(projectId, USAGE);
  let times: RenderArgs;
  try { times = renderArgs(a.get); } catch (e) { console.error((e as Error).message); process.exit(2); }
  // the project's export lock, as the server's export takes it (it cuts the same clips into cache/): a server exporting this
  // project, or another render of it, makes this one stop at once (stills too: their prepare step writes the same cache/)
  const release = tryExportLock(pdir);
  if (!release) { console.error(exportBusy(pdir) ?? '這個專案正在別處輸出：等它結束再輸出'); process.exit(2); }
  try { await renderLocked(projectId, pdir, times); } finally { release(); }
}

/** The render once the project's export lock is held (exported for tools/render.test.ts). project.json is read once, here, and
 *  everything after works on that copy, as the editor's export does: it used to be read again for the name, by the prepare step,
 *  by the player and for the credits, so an edit made while it ran (npm run cut, the editor, an agent) reached the film. */
export async function renderLocked(projectId: string, pdir: string, { stills, from, to }: RenderArgs) {
  const project = parseProject(JSON.parse(readFileSync(join(pdir, 'project.json'), 'utf8')));
  const { registry, fx } = await projectRegistry(pdir, plugins, project);
  // an effect that does not load would be left out of the film without a word (the editor's export refuses it the same way)
  if (fx.errors.length) {
    console.error(`專案的效果載入失敗，沒有輸出：\n${fx.errors.map((e) => `  ${e.path}：${e.message}`).join('\n')}`);
    process.exitCode = 1;
    return;
  }
  const log = (l: string) => console.log(l);
  if (stills) {
    // the clips the stills show are cut into cache/ first (incremental: only what changed), for a snapshot of the project
    const outDir = join(pdir, 'output', 'stills');
    await withSnapshot(pdir, project, async (snap) => {
      await prepareProject(pdir, registry, { project, indexFile: snap.indexFile, log });
      const s = await openPage(playerUrl(snap.target()), '__tellcut', { size: { w: project.meta.width, h: project.meta.height } });
      try {
        mkdirSync(outDir, { recursive: true });
        for (const v of stills) {
          await s.frame(Math.round(v * s.fps));
          writeFileSync(join(outDir, `t${v.toFixed(2)}.png`), await s.png());
          console.log('still', v);
        }
      } finally { await s.close(); }
    });
    return;
  }
  // the film goes where the editor's go (review3 R3-H2): exports/<name>-<time>.mp4 and its .log, listed on the page; the same
  // export as the editor's (media-node exportFilm), which cuts the clips it uses into cache/ first
  const r = await exportFilm({ dir: pdir, id: projectId, project, registry, from, to, log });
  console.log('done →', r.file);   // the credits, when written, are already a line of the log above
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch((e) => { console.error(e); process.exit(1); });
