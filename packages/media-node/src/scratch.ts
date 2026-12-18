import { existsSync, readdirSync, lstatSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isAlive } from './proc.ts';

const day = 86_400_000;
// Only folders we explicitly created for one process. A whole cache can contain
// user material, live server state, shared downloads, or legacy test fixtures.
export function sweepScratch(root: string, apply = false, now = Date.now(), limit = 2 * 1024 ** 3) {
  const result = { managedBytes: 0, eligibleBytes: 0, removedBytes: 0, removed: 0, skipped: 0 };
  if (!existsSync(root) || lstatSync(root).isSymbolicLink()) return result;
  const idle: { dir: string; bytes: number; at: number; pid: number }[] = [];
  for (const item of readdirSync(root, { withFileTypes: true })) {
    const match = /^tc-(\d{1,9})-[a-z0-9-]+-[A-Za-z0-9]{6}$/.exec(item.name);
    if (!match || !item.isDirectory() || !Number(match[1])) continue;
    const pid = Number(match[1]), dir = join(root, item.name);
    try {
      if (isAlive(pid)) { result.skipped++; continue; }
      let bytes = 0, at = 0;
      const visit = (f: string) => {
        const stat = lstatSync(f);
        if (stat.isSymbolicLink()) throw Error('link');
        at = Math.max(at, stat.mtimeMs);
        if (stat.isDirectory()) for (const name of readdirSync(f)) visit(join(f, name));
        else bytes += stat.size;
      };
      visit(dir);
      result.managedBytes += bytes;
      if (now - at >= day) idle.push({ dir, bytes, at, pid });
    } catch { result.skipped++; }
  }
  for (const item of idle.sort((a,b) => a.at - b.at)) {
    if (now - item.at < 7 * day && result.managedBytes - result.eligibleBytes <= limit) break;
    result.eligibleBytes += item.bytes;
    if (!apply) continue;
    try {
      if (isAlive(item.pid) || lstatSync(item.dir).isSymbolicLink()) { result.skipped++; continue; }
      rmSync(item.dir, { recursive: true });
      result.removedBytes += item.bytes; result.removed++;
    } catch { result.skipped++; }
  }
  return result;
}
