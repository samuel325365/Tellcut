import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRegistry, parseProject } from '@tellcut/engine';
import { libraryRoot, makeThumb, presetParams, savePreset } from '@tellcut/media-node';
import { plugins } from '@tellcut/plugins';
import { parseArgs } from './args.ts';
import { projectArg } from './project-arg.ts';
import { Usage } from './usage.ts';

const USAGE = '用法：npm run tellcut -- library preset <專案> <項目 id> <fx.新類型> [--name 名稱] [--desc 說明] [--params 欄位1,欄位2] [--replace] [--no-thumb]';

export async function presetCommand(args: string[], projects: string, thumb: boolean): Promise<string> {
  const opts = parseArgs(args, { '--name': 'value', '--desc': 'value', '--params': 'value', '--replace': 'switch', '--no-thumb': 'switch' }, USAGE, { maxWords: 3 });
  const [id, itemId, type] = opts.words;
  if (!type) throw new Usage(USAGE);
  const dir = projectArg(id, USAGE, { projectsDir: projects, internal: false }), root = libraryRoot(projects);
  const project = parseProject(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')));
  const item = project.tracks.flatMap(t => t.kind === 'overlay' || t.kind === 'scene' ? t.items : []).find(it => it.id === itemId);
  if (!item) throw new Error(`找不到畫面項目 ${itemId}`);
  const base = createRegistry(plugins).item(item.type);
  if (!base?.type.startsWith('common.')) throw new Error(`${item.type} 不是共用積木，專案自訂積木請用 library save`);
  const defaults = presetParams(base, item.params, opts.get('--params')?.split(',').map(k => k.trim()));
  if (!Object.keys(defaults).length) throw new Error(`${base.type} 沒有可保存的外觀設定，請用 --params 指定欄位`);
  const preset = { preset: 1 as const, type, base: base.type, defaults, label: opts.get('--name')?.trim() || type.slice(3),
    doc: opts.get('--desc')?.trim() || `${base.label}（個人外觀）` };
  const result = await savePreset({ root, projectId: id, theme: project.meta.theme, preset, replace: opts.has('--replace') });
  if ('conflict' in result) throw new Error(`我的積木裡已有「${result.conflict.name}」，請沿用 ${result.conflict.slug}${result.conflict.equivalent ? '' : ' 或確認要取代後加 --replace'}`);
  const { slug } = result.entry;
  const note = thumb && !opts.has('--no-thumb') && !await makeThumb(root, slug, plugins) ? '縮圖未產生' : '';
  return `已存進我的積木：${slug}（${type}，沿用 ${base.type}，${Object.keys(defaults).length} 個參數）\n套用：library use <專案> ${slug}${note ? '\n' + note : ''}`;
}
