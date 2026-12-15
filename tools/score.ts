// Background music for a project (toolkit phase 3):
//   npm run score -- <專案> --style <風格> [--length 秒] [--bpm N] [--key Am] [--seed N] [--name 名稱] [--tone classic|soft]
//   npm run score -- --styles [<專案>]          the styles: built-in, the library (tellcut/score-library), and the project's own (projects/<id>/score)
// Writes media/score-<名稱>.wav (+ .json with the bars) and registers it as the music `score-<名稱>`; put it on the timeline with c.music('score-<名稱>').
// A style written for one project lives in projects/<id>/score/<名稱>.js; when it turns out good, `npm run promote-style` moves it into the library.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { libraryRoot, listLibrary, loadAllStyles, projectDirOf, SCORE_LIBRARY, TELLCUT_ROOT, STYLES, writeScore, type LoadedStyles, type StyleEntry } from '@tellcut/media-node';
import { handleOf } from '@tellcut/protocol';
import { fxChecks } from './check/rules.ts';
import { PROJECTS_DIR } from './project-arg.ts';
import { parseArgs, printFailure, type FlagSpec } from './args.ts';
import { Usage } from './usage.ts';

const projectDir = (id: string) => projectDirOf(PROJECTS_DIR, id, { internal: true });

/** mine: the user's own styles (spec 2026-10-29-my-library §3.3), copied into the project before use */
export function listStyles(loaded: LoadedStyles = { styles: {}, errors: [], warnings: [] }, mine: StyleEntry[] = []): string {
  const line = (s: { id: string; label: string; doc: string; defaults: { bpm: number; key: string } }, where: string) => `  ${(handleOf(`style:${s.id}`) ?? '').padEnd(6)}  ${s.id.padEnd(14)} ${s.label}（${where}，預設 ${s.defaults.bpm} BPM、${s.defaults.key}）— ${s.doc}`;
  const own = Object.values(loaded.styles);
  return [
    ...Object.values(STYLES).map((s) => line(s, '內建')),
    ...own.map((s) => line(s, resolve(s.file).startsWith(resolve(SCORE_LIBRARY)) ? '風格庫' : '本專案')),
    ...mine.filter((m) => !own.some((s) => s.id === m.id)).map((m) => `  ${''.padEnd(6)}  ${m.id.padEnd(14)} ${m.name}（我的：先 library use <專案> --style ${m.slug}）${m.desc ? `— ${m.desc}` : ''}`),
    ...loaded.errors.map((e) => `  ✗ ${e.file}：${e.message}`),
    ...loaded.warnings.map((w) => `  ⚠ ${w.file}：${w.message}`),
  ].join('\n');
}

const USAGE = '用法：npm run score -- <專案> --style <風格> [--length 秒] [--bpm N] [--key Am] [--seed N] [--name 名稱] [--tone classic|soft]';
const SCORE_FLAGS: FlagSpec = { '--styles': 'switch', '--style': 'value', '--length': 'value', '--bpm': 'value', '--key': 'value', '--seed': 'value', '--name': 'value', '--tone': 'value' };

export async function main(argv: string[]): Promise<string> {
  const flags = parseArgs(argv, SCORE_FLAGS, `${USAGE}\n   或：npm run score -- --styles [<專案>]`, { maxWords: 1 }), [id] = flags.words;
  const loaded = await loadAllStyles(id ? projectDir(id) : undefined);
  if (flags.has('--styles')) return `配樂風格：\n${listStyles(loaded, listLibrary(libraryRoot(join(TELLCUT_ROOT, 'projects'))).styles)}`;
  const style = flags.get('--style');
  if (!id || !style) throw new Usage(`${USAGE}\n\n配樂風格：\n${listStyles(loaded)}`);
  const broken = loaded.errors.find((e) => e.file.endsWith(`${style}.js`));
  // own keys only: "constructor" is on every object's prototype and is no style
  if (!Object.hasOwn(STYLES, style) && !Object.hasOwn(loaded.styles, style)) throw new Error(broken ? `風格「${style}」載入失敗：${broken.message}` : `沒有「${style}」這個風格\n\n配樂風格：\n${listStyles(loaded)}`);
  // a style that is not built in is code someone wrote for one project: the same rules as a project's own effects
  const own = Object.hasOwn(loaded.styles, style) ? loaded.styles[style] : undefined;
  if (own) {
    const bad = fxChecks({ [own.file]: readFileSync(own.file, 'utf8') }).filter((f) => f.level === 'error');
    if (bad.length) throw new Error(`風格「${style}」不能用：\n${bad.map((f) => `  ${f.msg}`).join('\n')}`);
  }
  // checked before anything is written: --length abc wrote a WAV of no samples and registered it, --seed abc a NaN seed
  const num = (k: string, positive = true) => {
    if (!flags.has(k)) return undefined;
    const v = flags.get(k)!, n = Number(v);
    if (!v.trim() || !Number.isFinite(n) || (positive && !(n > 0))) throw new Usage(`${k}「${v}」要是${positive ? '大於 0 的' : ''}數字`);
    return n;
  };
  const tone = flags.get('--tone');
  if (tone !== undefined && tone !== 'soft' && tone !== 'classic') throw new Usage('--tone 請用 classic 或 soft');
  const r = writeScore(projectDir(id), { style, tone, styles: loaded.styles, length: num('--length') ?? 30, bpm: num('--bpm'), key: flags.get('--key'), seed: num('--seed', false), name: flags.get('--name') });
  const i = r.info;
  return `${r.mediaId}：${i.style}，${i.bpm} BPM，${i.key}，${i.bars} 小節，${i.duration.toFixed(1)} 秒 → ${r.wav}\n放進時間軸：c.music('${r.mediaId}')（第一拍在 0 秒，每小節 ${(i.barStarts[1] ?? 0).toFixed(2)} 秒）`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((s) => console.log(s)).catch((e: Error) => { process.exit(printFailure(e)); });
}
