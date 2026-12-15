// Optional Windows runtime for a workstation where other programs need the system Node.
// Restore the local executable used by npm's Windows shims after npm ci recreates .bin.
import { createHash } from 'node:crypto';
import { existsSync, linkSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const binary = join(root, 'vendor', 'node-v24.24.0-win-x64', 'node.exe');
const bin = join(root, 'node_modules', '.bin');
const launcher = join(bin, 'node.exe');
const [major, minor] = process.versions.node.split('.').map(Number);
if (process.platform === 'win32' && process.arch === 'x64' && major === 24 && minor < 24 &&
    existsSync(binary) && existsSync(bin) && !existsSync(launcher)) {
  // The node.exe in the official Node v24.24.0 win-x64 archive.
  const hash = createHash('sha256').update(readFileSync(binary)).digest('hex');
  if (hash === '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e') {
    try { linkSync(binary, launcher); }
    catch (e) { console.warn('Local Node unavailable, using system Node:', e.message); }
  }
}
