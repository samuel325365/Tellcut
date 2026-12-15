// Claude's command line for a Tellcut project (spec 2026-10-15-proposals-magnetic §6):
//   npm run tellcut -- show|selection|status|accept|reject <id>
//   npm run tellcut -- propose <id> <file.json | ->      (file: { "label": "…", "ops": [ … ] }; the page chat writes projects/<id>/proposal.json)
//   npm run tellcut -- frames <id> [--proposal] [--full] --at 1.5,3   (stills 960 on the long side unless --full)
//   npm run tellcut -- logo <id> <file>   (the brand logo into media/brand/: extrudable or not, its colours, how to use it)
//   npm run tellcut -- image <id> <file> [--id <name>]   (a picture the project made, or any picture, registered as a photo source for c.photo)
//   npm run tellcut -- font3d <sans|serif|round|ja>   (the Chinese TTF for 3D type, or ja the Japanese one, downloaded when first needed: word3d's cjk / ja)
//   npm run tellcut -- site <id> <url>   (a company's website into media/brand/: its first screen, colours and fonts)
//   npm run tellcut -- request <id> [--id <request id>] [--frames [--full]]   (the editor's "Ask Agent…")
//   npm run tellcut -- catalog [type | handle | --find <words>]   (every block that can go in a project; one type's params; a search)
//   npm run tellcut -- recipe [name] / cut-api            (a recipe's content format / the Cut API at a glance)
//   npm run tellcut -- assets sources|source|search|get|credits …   (outside media: sound effects, music…; see tools/assets.ts)
// With the Tellcut server running (TELLCUT_URL, else the one in .cache/server.json, else http://127.0.0.1:5174) proposals go through it and an open editor
// decides; without it everything works on the files, except `selection`.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyOps, magneticWarnings, OpError, parseProject, resolveTheme, resolveTimes, type FxResult, type Op, type Project } from '@tellcut/engine';
import { analysisFiles, closeProposal, extrasFiles, latestRequest, libraryPlugin, libraryRoot, loadProjectFx, makeProposal, projectHash, projectRegistry, readProposal, readRequest, readTranscript, TELLCUT_ROOT, renderStills, importLogo, logoContrastWarning, saveProposal, tellcutUrl, updateProjectFile, type AskRequest, type Proposal } from '@tellcut/media-node';
import { plugins } from '@tellcut/plugins';
import { formatCatalog, formatFind, formatLookup, formatTemplates } from './catalog.ts';
import { handleOf } from '@tellcut/protocol';
import { describeRecipe } from './cut/recipes/index.ts';
import { formatCutApi } from './cut/api-doc.ts';
import { assetsCommand } from './assets.ts';
import { libraryCommand } from './library.ts';
import { ensureFont3d, type Feel } from './font3d.ts';
import { readSite } from './site.ts';
import { Usage } from './usage.ts';
import { secsList } from '@tellcut/plugin-common/speech';
import { projectArg } from './project-arg.ts';
import { Help, parseArgs, printFailure, type Args, type FlagSpec } from './args.ts';
import { registerImage } from './image-source.ts';

const f2 = (v: number) => v.toFixed(2);
/** frames' long side for Claude (540×960 portrait, 960×540 landscape); --full keeps the film's own size */
const STILL_SIDE = 960;
const KIND: Record<string, string> = { video: '影片', audio: '音訊', music: '音樂', overlay: '特效', scene: '場景', sfx: '音效' };

/** The project as Claude reads it: every track and item with its timeline times, source range, text and what it hangs on. */
export function showProject(p: Project): string {
  const times = resolveTimes(p), out: string[] = [`${p.meta.name}  ${p.meta.width}×${p.meta.height}  ${p.meta.fps} fps  ${f2(p.meta.duration)} 秒`];
  for (const t of p.tracks as any[]) {
    out.push(`▸ ${t.id} ${KIND[t.kind] ?? t.kind}${t.magnetic ? '（磁吸）' : ''}${t.name ? `「${t.name}」` : ''}${t.muted ? ' 靜音' : ''}`);
    for (const it of t.items as any[]) {
      const r = times.get(it.id)!, len = r.end - r.start;
      let what = '';
      if (t.kind === 'video') what = `素材 ${it.source} ${f2(it.in)}–${f2(it.in + len * it.speed)}${it.speed !== 1 ? ` ×${it.speed}` : ''}`;
      else if (t.kind === 'audio') what = `素材 ${it.source} ${f2(it.in)}–${f2(it.in + len * it.rate)}${it.gain ? ` ${it.gain} dB` : ''}`;
      else if (t.kind === 'music') what = `音樂 ${it.media} 從 ${f2(it.in)}${it.toEnd ? '（結尾跟著影片）' : ''}`;
      else {
        const text = typeof it.params?.text === 'string' ? `「${it.params.text.replace(/\s+/g, ' ').slice(0, 30)}」` : '';
        const h = handleOf(it.type);
        what = `${it.type}${h ? `（${h}）` : ''}${text}`;
      }
      const head = it.parent !== undefined ? `  ↳ ${it.id}` : `  ${it.id}`;
      out.push(`${head}  ${f2(r.start)}–${f2(r.end)}  ${what}${it.parent !== undefined ? `（掛在 ${it.parent}）` : ''}`);
    }
  }
  for (const w of magneticWarnings(p)) out.push(`⚠ ${w}`);
  return out.join('\n');
}

const readProject = (dir: string) => parseProject(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')));

/** The `show` line of each item, by id. */
function itemLines(p: Project): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of showProject(p).split('\n')) { const m = /^\s+(?:↳ )?(\S+)  /.exec(l); if (m) out.set(m[1], l); }
  return out;
}

/** An "Ask Agent…" request as Claude reads it (spec 2026-10-16-right-click-claude §4): the instruction, the selection, and
 *  for each piece of footage involved how the film uses its source, its scenes, contact sheets and speech — from the
 *  analysis cache only (never re-analysed here). */
export function describeRequest(dir: string, p: Project, r: AskRequest, projectText: string): string {
  const out = [`指示：${r.text}`, `建立：${r.created}`];
  if (projectHash(projectText) !== r.base) out.push('⚠ 送出後專案有被改過');
  const lines = itemLines(p), times = resolveTimes(p), all = p.tracks.flatMap((t) => (t.items as any[]).map((i) => ({ t, i })));
  const here = r.selection.length ? r.selection : all.filter(({ i }) => { const s = times.get(i.id)!; return s.start <= r.playhead && r.playhead < s.end; }).map(({ i }) => i.id);
  out.push(r.selection.length ? '選取：' : `播放頭 ${f2(r.playhead)} 秒附近：`);
  for (const id of here) out.push(lines.get(id) ?? `  ${id}（已不在專案裡）`);
  const clips = all.filter(({ t, i }) => t.kind === 'video' && here.includes(i.id)).map(({ i }) => i);
  for (const sid of [...new Set(clips.map((c) => c.source as string))]) {
    const s = p.sources[sid];
    if (!s) continue;
    const ratio = s.width / s.height, orient = ratio < 0.95 ? '直式' : ratio > 1.05 ? '橫式' : '方形';
    out.push(`素材 ${sid}：${f2(s.duration)} 秒，${orient}${s.kind === 'image' ? '（照片）' : ''}`);
    if (s.kind === 'image') { out.push(`  照片檔：${resolve(dir, s.path)}`); continue; }
    // a frozen clip holds one frame: it uses its source only up to the freeze
    const used = all.filter(({ t, i }) => t.kind === 'video' && i.source === sid).map(({ i }) => { const r2 = times.get(i.id)!, len = r2.end - r2.start; return [i.in, i.in + Math.min(len, i.freezeAt ?? len) * i.speed] as [number, number]; })
      .sort((a, b) => a[0] - b[0]);
    out.push(`  片中已用：${used.map(([a, b]) => `${f2(a)}–${f2(b)}`).join('、')}`);
    const path = resolve(dir, s.path);
    if (!existsSync(path)) { out.push(`  素材檔不在：${path}（離線，看不到畫面）`); continue; }
    const af = analysisFiles(dir, path), xf = extrasFiles(dir, path);
    if (!existsSync(af.cuts)) { out.push(`  尚未分析（npm run inspect -- ${basename(dir)}）`); continue; }
    const cuts: number[] = JSON.parse(readFileSync(af.cuts, 'utf8')), pts = [0, ...cuts.filter((c) => c > 0 && c < s.duration), s.duration];
    out.push(`  分鏡段落：${pts.slice(0, -1).map((a, k) => `${f2(a)}–${f2(pts[k + 1])}`).join('、')}`);
    const pages = existsSync(xf.sheets) ? (JSON.parse(readFileSync(xf.sheets, 'utf8')).pages ?? 0) : 0;
    for (let n = 1; n <= pages; n++) out.push(`  縮圖總覽：${xf.sheet(n)}`);
    const tr = readTranscript(dir, path);
    if (tr) {
      for (const c of clips.filter((c) => c.source === sid)) {
        const r2 = times.get(c.id)!, a = c.in, b = c.in + (r2.end - r2.start) * c.speed;
        const said = (tr.segments ?? []).filter((x: any) => x.end > a && x.start < b).slice(0, 5).map((x: any) => `「${x.text}」`);
        if (said.length) out.push(`  語音（${c.id}）：${said.join(' ')}`);
      }
    }
  }
  return out.join('\n');
}

export function proposeOnDisk(dir: string, label: string, ops: Op[]): Proposal {
  const p = makeProposal(dir, label, ops, readProject(dir));
  saveProposal(dir, p);
  return p;
}

/** Accept or reject the pending proposal straight on the files (no editor open). A proposal that no longer fits is closed as stale. */
export function decideOnDisk(dir: string, what: 'accept' | 'reject'): { outcome: 'accepted' | 'rejected' | 'stale'; reason?: string } {
  const prop = readProposal(dir);
  if (!prop) throw new Error('沒有待處理的提議');
  if (what === 'reject') { closeProposal(dir, prop.id, 'rejected'); return { outcome: 'rejected' }; }
  // applied to the project as it is read under the project's lock, and written in the same hold: an editor save landing between
  // the read and the write is not lost. An op that no longer fits throws out of it with nothing written.
  try { updateProjectFile(dir, (raw) => applyOps(parseProject(raw), prop.ops).project, 'claude'); }
  catch (e) {
    if (!(e instanceof OpError)) throw e;
    closeProposal(dir, prop.id, 'stale', e.message);
    return { outcome: 'stale', reason: e.message };
  }
  closeProposal(dir, prop.id, 'accepted');
  return { outcome: 'accepted' };
}

const SERVER = tellcutUrl();
const api = (id: string, rest = '') => `${SERVER}/api/projects/${encodeURIComponent(id)}${rest}`;
async function server(id: string): Promise<{ connected: boolean; selection: string[]; playhead: number } | null> {
  try { const r = await fetch(api(id, '/editor-state'), { signal: AbortSignal.timeout(1000) }); return r.ok ? await r.json() : null; }
  catch { return null; }
}
/** how long a proposal call waits for the server: longer than the server's own wait for the editor (live.ts, 10 s, then a 504),
 *  so that answer arrives first; a server that hangs is given up on instead of holding the page chat's turn */
export const CALL_TIMEOUT_MS = 30_000;
export async function call(url: string, init: RequestInit = {}, timeoutMs = CALL_TIMEOUT_MS) {
  let r: Response;
  try { r = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) {
    if ((e as Error).name !== 'TimeoutError') throw e;
    throw new Error(`伺服器 ${timeoutMs / 1000} 秒沒有回應（${url}）：用 npm run tellcut -- status <專案> 看提議現在的狀態`);
  }
  const body: any = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

function printProposal(p: Proposal, live: boolean) {
  console.log(`提議 ${p.id}：${p.label}`);
  for (const s of p.summary ?? []) console.log(`  · ${s}`);
  for (const w of p.warnings ?? []) console.log(`  ⚠ ${w}`);
  console.log(live ? '編輯器開著的話已經顯示預覽；說「好」我就接受。' : '編輯器沒開：可以用 frames --proposal 看畫面。');
}

function reportFx(fx: FxResult) {
  for (const e of fx.errors) console.error(`fx 載入失敗 ${e.path}：${e.message}`);
  for (const w of fx.warnings) console.error(`fx 提醒 ${w.path}：${w.message}`);
}
/** the registry for one project: shared plugins plus its fx (problems are printed, not thrown) */
async function registryFor(dir: string, project: Project) { const r = await projectRegistry(dir, plugins, project); reportFx(r.fx); return r.registry; }

/** the flags each command on a project takes; one not here takes none. logo's --name named the old previews' wordmark: still
 *  read so an older command line works, and ignored */
const COMMAND_FLAGS: Record<string, FlagSpec> = {
  frames: { '--at': 'value', '--proposal': 'switch', '--full': 'switch', '--size': 'value' },
  logo: { '--name': 'value' },
  image: { '--id': 'value' },
  request: { '--id': 'value', '--frames': 'switch', '--full': 'switch' },
};
const COMMANDS = ['show', 'selection', 'propose', 'status', 'accept', 'reject', 'frames', 'logo', 'image', 'site', 'request'];
/** how many words each command takes, the project included: one more is refused, not dropped (`show demo extra` showed demo) */
const COMMAND_WORDS: Record<string, number> = { propose: 2, logo: 2, image: 2, site: 2 };

/** `frames --size 1080x1920`: the project drawn in another frame shape (its safe area follows the shape), so an fx made in a
 *  16:9 film is seen in 9:16 too before it goes into My blocks. Throws Usage for a size that is not 寬x高. */
export function inSize(p: Project, size: string): Project {
  const m = /^(\d+)x(\d+)$/i.exec(size.trim());
  if (!m || !(+m[1] >= 16 && +m[2] >= 16 && +m[1] <= 4096 && +m[2] <= 4096)) throw new Usage(`--size「${size}」要寫成 寬x高，例如 1080x1920、1920x1080`);
  return { ...p, meta: { ...p.meta, width: +m[1], height: +m[2] } };
}

/** a command on a project, after its name: the flags it takes wherever they stand (`logo --name Acme logo.svg` and `logo.svg
 *  --name Acme` read the same), the first word the project, the others after it. Usage for an unknown command or flag, or a
 *  word more than the command takes. */
export function commandArgs(cmd: string, argv: string[], usage: string): { id?: string; rest: string[]; flags: Args } {
  if (!COMMANDS.includes(cmd)) throw new Usage(`沒有「${cmd}」這個指令\n${usage}`);
  const flags = parseArgs(argv, COMMAND_FLAGS[cmd] ?? {}, usage, { maxWords: COMMAND_WORDS[cmd] ?? 1 }), [id, ...rest] = flags.words;
  return { id, rest, flags };
}

async function main(argv: string[]) {
  const [cmd] = argv;
  if (cmd === 'auto') { await (await import('./auto/index.ts')).autoCommand(argv.slice(1)); return; }
  if (cmd === 'assets') { console.log(await assetsCommand(argv.slice(1))); return; }
  if (cmd === 'library') { console.log(await libraryCommand(argv.slice(1))); return; }
  if (cmd === 'catalog') {
    // catalog [類型 | --find <關鍵字>…] [--project <專案>]: with a project, its own fx join the list
    const spec: FlagSpec = { '--find': 'switch', '--project': 'value' }, catalogUsage = '用法：npm run tellcut -- catalog [類型 | 代號 | --find <關鍵字>…] [--project <專案>]';
    const a = parseArgs(argv.slice(1), spec, catalogUsage);
    const pid = a.get('--project'), words = a.words, find = a.has('--find'), type = find ? undefined : words[0];
    const templates = words[0] === 'CAP' || words[0] === 'TTL' || (!find && /^(CAP|TTL)$/i.test(words[0] ?? ''));
    // one type or handle: a second word was dropped without a word (`catalog common.heading extra` showed common.heading);
    // --find and the CAP / TTL template searches take any number
    if (!find && !templates) parseArgs(argv.slice(1), spec, catalogUsage, { maxWords: 1 });
    if (find && !words.length) throw new Usage('用法：npm run tellcut -- catalog --find <關鍵字>（幾個字用空白分開，都要符合）');
    // the user's own blocks (spec 2026-10-29-my-library §4.3) are always listed, first
    const mine = await libraryPlugin(libraryRoot(join(TELLCUT_ROOT, 'projects')));
    for (const e of mine.errors) console.error(`我的積木載入失敗 ${e.path}：${e.message}`);
    let all = mine.plugin.items?.length ? [...plugins, mine.plugin] : plugins;
    if (pid) {
      const dir = projectArg(pid, '用法：npm run tellcut -- catalog [類型 | --find <關鍵字>] --project <專案>'), fx = await loadProjectFx(dir, readProject(dir).meta.fx);
      reportFx(fx);
      all = [...all, { ...fx.plugin, id: 'fx' }];
    }
    // catalog CAP [--find <關鍵字>]: the caption templates
    if (templates) { console.log(words[0].toUpperCase() === 'CAP' ? formatTemplates(words.slice(1).join(' ')) : formatTemplates(words.slice(1).join(' '), 'title')); return; }
    console.log(find ? formatFind(all, words.join(' ')) : type ? await formatLookup(all, type) : `${formatCatalog(all)}\n\n${describeRecipe()}`);
    return;
  }
  if (cmd === 'recipe') { console.log(describeRecipe(parseArgs(argv.slice(1), {}, '用法：npm run tellcut -- recipe [配方]', { maxWords: 1 }).words[0])); return; }
  if (cmd === 'cut-api') { parseArgs(argv.slice(1), {}, '用法：npm run tellcut -- cut-api', { maxWords: 0 }); console.log(formatCutApi()); return; }
  if (cmd === 'font3d') {
    const id = parseArgs(argv.slice(1), {}, '用法：npm run tellcut -- font3d <sans|serif|round|ja>', { maxWords: 1 }).words[0];
    if (!id) throw new Usage('用法：npm run tellcut -- font3d <sans|serif|round|ja>（黑體、明體、圓體，跟著品牌的字感；ja 是日文的黑體）');
    const pub = join(TELLCUT_ROOT, 'apps/player/public/fonts/files'), dist = join(TELLCUT_ROOT, 'apps/player/dist');
    const { file, downloaded } = await ensureFont3d(id as Feel, { dirs: existsSync(dist) ? [pub, join(dist, 'fonts/files')] : [pub], log: console.log });
    console.log(`${file}${downloaded ? '' : '（已經有了）'}`);
    // sans pairs with Inter's Latin letters; serif and round keep their own TTF's, so a name mixing scripts stays one face
    console.log(id === 'ja'
      ? `日文立體字：build() 裡 s.ja = ctx.three.japanese(名稱, ctx)（有假名，或專案的字是日文）；ready() 裡 kit.word3d(名稱, { glyphs, cjk, ja: s.ja ? await kit.japaneseGlyphs() : null })：假名、漢字、全形標點用日文字形`
      : id === 'sans'
      ? `中文立體字：ready() 裡 const cjk = await kit.loadFont('${file}')；kit.word3d(名稱, { glyphs: await kit.loadFont('Inter-700.ttf'), cjk })`
      : `中文立體字：ready() 裡 const cjk = await kit.loadFont('${file}')；kit.word3d(名稱, { cjk })（不給 glyphs：拉丁字也用這個字型自己的，和中文同一種字感）`);
    return;
  }
  const usage = '用法：npm run tellcut -- auto --help（自動剪輯）或 show|selection|propose|status|accept|reject|frames|logo|image|site|request <專案> …，或 catalog [類型]、recipe [配方]、cut-api、font3d <sans|serif|round|ja>、library …、assets …（assets --help 看子指令）';
  if (!cmd) throw new Usage(usage);
  // asking for the usage is not a mistake: stdout, exit 0 (printFailure)
  if (cmd === '--help' || cmd === '-h') throw new Help(usage);
  const given = commandArgs(cmd, argv.slice(1), usage), { rest, flags } = given;
  const dir = projectArg(given.id, usage), id = given.id!;   // projectArg refused a missing one
  switch (cmd) {
    case 'show': console.log(showProject(readProject(dir))); return;
    case 'status': {
      const p = readProposal(dir);
      if (!p) console.log('沒有待處理的提議'); else printProposal(p, !!(await server(id))?.connected);
      return;
    }
    case 'selection': {
      const s = await server(id);
      if (!s) throw new Error('伺服器沒開（npm run server）');
      if (!s.connected) throw new Error('編輯器沒開');
      const p = readProject(dir), lines = showProject(p).split('\n');
      console.log(`播放頭 ${f2(s.playhead)} 秒；選取 ${s.selection.length} 個：${s.selection.join('、') || '（無）'}`);
      for (const sel of s.selection) { const l = lines.find((x) => new RegExp(`^\\s+(↳ )?${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}  `).test(x)); if (l) console.log(l); }
      return;
    }
    case 'propose': {
      const src = rest[0];
      if (!src) throw new Usage('用法：npm run tellcut -- propose <專案> <file.json | ->');
      const body = JSON.parse(src === '-' ? readFileSync(0, 'utf8') : readFileSync(src, 'utf8'));
      if (typeof body?.label !== 'string' || !Array.isArray(body?.ops)) throw new Usage('提議檔格式：{ "label": "…", "ops": [ … ] }');
      const s = await server(id);
      if (s) {
        const r = await call(api(id, '/proposal'), { method: 'PUT', body: JSON.stringify(body) });
        if (r.status !== 200) throw new Error(r.body.error ?? `HTTP ${r.status}`);
        printProposal(r.body, s.connected);
      } else printProposal(proposeOnDisk(dir, body.label, body.ops), false);
      // the draft the chat wrote is sent: left there (a demo project kept one) it read like a proposal still waiting (R3-H8). The one
      // waiting is .history/proposals/current.json.
      if (src !== '-' && resolve(src) === join(dir, 'proposal.json')) rmSync(resolve(src), { force: true });
      return;
    }
    case 'accept': case 'reject': {
      const s = await server(id);
      if (s?.connected) {
        const r = await call(api(id, `/proposal/${cmd}`), { method: 'POST', body: '{}' });
        if (r.status === 504) throw new Error('編輯器沒有回應，專案沒有變動');
        if (r.status !== 200) throw new Error(r.body.error ?? `HTTP ${r.status}`);
        const o = r.body.outcome;
        console.log(o === 'stale' ? `提議已過期：${r.body.reason}` : o === 'superseded' ? `沒有${cmd === 'accept' ? '接受' : '撤回'}：${r.body.reason}` : `編輯器：${o === 'accepted' ? '已接受' : '已撤回'}`);
      } else {
        const r = decideOnDisk(dir, cmd);
        console.log(r.outcome === 'stale' ? `提議已過期：${r.reason}` : r.outcome === 'accepted' ? '已接受並寫進專案（舊版在 .history/）' : '已撤回');
      }
      return;
    }
    case 'frames': {
      const at = flags.get('--at');
      if (!at) throw new Usage('用法：npm run tellcut -- frames <專案> [--proposal] [--full] [--size 1080x1920] --at 1.5,3');
      const times = secsList(at, '--at');
      const proposal = flags.has('--proposal');
      let project = readProject(dir);
      if (proposal) {
        const prop = readProposal(dir);
        if (!prop) throw new Error('沒有待處理的提議');
        project = applyOps(project, prop.ops).project;
      }
      // another shape's frames get their own names: the film's own ones are not overwritten
      const size = flags.get('--size');
      if (size) project = inSize(project, size);
      const tag = `${proposal ? 'proposal' : 'current'}${size ? `-${project.meta.width}x${project.meta.height}` : ''}`;
      const files = await renderStills({ dir, project, times, registry: await registryFor(dir, project), outDir: join(dir, 'output', 'frames'), tag, maxSide: flags.has('--full') ? undefined : STILL_SIDE });
      for (const f of files) console.log(f);
      return;
    }
    case 'logo': {
      const [file] = rest;
      if (!file) throw new Usage('用法：npm run tellcut -- logo <專案> <商標檔（SVG、PNG、JPG、WebP）>');
      // a mistyped project id must not leave an empty projects/<typo>/media/brand/ behind (importLogo checks too)
      if (!existsSync(join(dir, 'project.json'))) throw new Error(`找不到專案 ${id}（projects/${id}/project.json 不存在）`);
      const { path, info } = await importLogo(dir, resolve(file));
      console.log(`已存到 ${path}（${info.kind.toUpperCase()}，${info.width}×${info.height}${info.transparent ? '，透明背景' : info.kind === 'svg' ? '' : '，不透明'}）`);
      if (info.kind === 'svg') console.log(info.extrudable ? '可以直接擠出成立體。' : `不能擠出（${info.why}），3D 裡會做成立體板。`);
      else console.log(info.transparent ? '3D 裡會做成照商標外形切的立體板。' : '3D 裡會做成圓角立體板，圖貼在正面。');
      console.log(`主色：${info.colors.join('、') || '（看不出來）'}`);
      if (info.colors[0]) console.log(`c.theme({ palette: { accent: '${info.colors[0]}' } })`);
      // no 3D preview: the agent opens the file itself, and sees the logo in 3D in the frames of its own fx
      console.log(`看商標：${join(dir, path)}`);
      console.log(`做成 3D（專案 fx，three: true）：build() 記下 ctx.three 和 ctx.media.fileUrl('${path}')，ready() 裡 const mark = await kit.loadMark(網址)，把 mark.group 加進場景；名稱用 kit.word3d`);
      const warn = logoContrastWarning(info, resolveTheme(readProject(dir).meta.theme).palette.ink);
      if (warn) console.log(warn);
      return;
    }
    case 'image': {
      const a = { file: rest[0], id: flags.get('--id') };
      if (!a.file) throw new Usage('用法：npm run tellcut -- image <專案> <圖檔（JPG、PNG、WebP、HEIC）> [--id <素材 id>]');
      const r = await registerImage(dir, a.file, { id: a.id });
      console.log(`${r.again ? '已更新' : '已登記'}圖片素材 ${r.id}：${r.path}（${r.width}×${r.height}${r.copied ? '，從專案外複製進來' : ''}）`);
      console.log(`c.photo('${r.id}', { len: 3 })`);
      console.log('圖重新產生後再跑一次：同一個檔案保留同一個 id、更新尺寸。');
      return;
    }
    case 'site': {
      const [url] = rest;
      if (!url) throw new Usage('用法：npm run tellcut -- site <專案> <官網網址>');
      if (!existsSync(join(dir, 'project.json'))) throw new Error(`找不到專案 ${id}（projects/${id}/project.json 不存在）`);
      const s = await readSite(/^https?:\/\//i.test(url) ? url : `https://${url}`, dir);
      console.log(`官網：${s.title || s.url}${s.description ? `——${s.description}` : ''}`);
      console.log(`看首頁截圖：${join(dir, s.screenshot)}`);
      console.log(`主要顏色（畫面上用得多的在前）：${s.colors.join('、') || '（看不出來）'}`);
      console.log(`字體：標題 ${s.fonts.heading ?? '（沒有標題）'}，內文 ${s.fonts.body ?? '（看不出來）'}`);
      if (s.image) console.log(`分享圖（og:image）：${s.image}`);
      console.log('字體不在 Tellcut 的字型裡時，從 workflow 的 Fonts 清單挑最接近的。');
      return;
    }
    case 'request': {
      const rid = flags.get('--id'), r = rid ? readRequest(dir, rid) : latestRequest(dir);
      if (!r) throw new Error(rid ? `沒有請求 ${rid}` : '還沒有請求（在編輯器的時間軸上按右鍵 →「Ask Agent…」）');
      const text = readFileSync(join(dir, 'project.json'), 'utf8'), p = parseProject(JSON.parse(text));
      console.log(describeRequest(dir, p, r, text));
      if (flags.has('--frames')) {
        const ts = r.range ? [r.range[0] + 0.05, (r.range[0] + r.range[1]) / 2, r.range[1] - 0.05] : [r.playhead];
        const files = await renderStills({ dir, project: p, times: ts, registry: await registryFor(dir, p), outDir: join(dir, 'output', 'frames'), tag: 'request', maxSide: flags.has('--full') ? undefined : STILL_SIDE });
        for (const f of files) console.log(`畫面：${f}`);
      }
      return;
    }
    default: throw new Usage(`沒有「${cmd}」這個指令`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // exitCode, not exit(): exiting while a handle was still closing crashed Node on Windows (a libuv assertion, exit 127 to the
  // page chat, after the real error had been printed)
  // --help prints its usage on stdout with 0, like every tool (printFailure)
  main(process.argv.slice(2)).catch((e) => { process.exitCode = printFailure(e); });
}
