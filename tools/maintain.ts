import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROJECT_ID, TELLCUT_ROOT } from '../packages/media-node/src/paths.ts';
import { sweepScratch } from '../packages/media-node/src/scratch.ts';
import { tryLock } from '../packages/media-node/src/locks.ts';
import { json } from './auto/local.ts';

export async function digest(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function relink(projects: string, outputs: string, apply = false) {
  const matches = new Map<string, string>();
  const result = { matched: [] as string[], unresolved: [] as string[], skipped: [] as string[] };
  const targets = readdirSync(projects, { withFileTypes: true }).filter(e => e.isDirectory() && PROJECT_ID.test(e.name));
  const videos = readdirSync(outputs, { withFileTypes: true }).filter(e => e.isFile() && /\.mp4$/i.test(e.name))
    .map(e => join(outputs, e.name)).sort();
  for (const { name } of targets) {
    const dir = join(projects, name, 'auto'), file = join(dir, 'report.json');
    if (!existsSync(file)) continue;
    try {
      if (lstatSync(dir).isSymbolicLink() || !lstatSync(file).isFile() || existsSync(join(dir, 'running'))) {
        result.skipped.push(name); continue;
      }
      const before = readFileSync(file, 'utf8'), report = JSON.parse(before);
      const missing = ['video','output'].filter(k => typeof report[k] === 'string' && !existsSync(report[k]));
      if (!missing.length) continue;
      if (!/^[a-f0-9]{64}$/.test(report.sha256) || report.project !== name) { result.skipped.push(name); continue; }
      const key = report.sha256;
      while (!matches.has(key) && videos.length) {
        const path = videos.shift()!;
        matches.set(await digest(path), path);
      }
      const found = matches.get(key);
      if (!found) { result.unresolved.push(name); continue; }
      if (apply) {
        const release = tryLock(join(dir, 'running'));
        if (!release) { result.skipped.push(name); continue; }
        try {
          if (readFileSync(file, 'utf8') !== before || !lstatSync(found).isFile() || await digest(found) !== key) {
            result.skipped.push(name); continue;
          }
          report.originalPaths ??= { video: report.video, output: report.output };
          for (const k of missing) if (!existsSync(report[k])) report[k] = found;
          json(file, report);
        } finally { release(); }
      }
      result.matched.push(name);
    } catch { result.skipped.push(name); }
  }
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2), apply = args.includes('--apply');
  const dir = args.filter(a => a !== '--apply');
  if (dir.length > 1 || dir[0]?.startsWith('-')) throw Error('npm run maintain -- [成片目錄] [--apply]');
  const scratch = sweepScratch(join(TELLCUT_ROOT,'.cache','tmp'), apply);
  const reports = dir.length ? await relink(join(TELLCUT_ROOT,'projects'), resolve(dir[0]), apply) : undefined;
  console.log(JSON.stringify({ apply, scratch, reports }, null, 2));
  if (reports?.skipped.length || reports?.unresolved.length) process.exitCode = 1;
}
