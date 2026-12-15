// Small local MCP stdio service for the headless editor. Runs on the same Node as the server.
// Only the same Tellcut commands and project authoring files as the Claude adapter are exposed.
// No shell, raw stdin forwarding, user commands, or additional server port.
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const scripts = ['tellcut', 'new', 'inspect', 'cut', 'check', 'voice', 'score', 'tokens'];
const string = { type: 'string' }, path = { ...string, description: 'Tellcut-relative path, e.g. projects/trip/cut.ts' };
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) =>
  ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });
const tools = [
  tool('run', 'Run an approved Tellcut command. Example: script tellcut, args ["library","pick","--genre","travel","--limit","3"].',
    { script: { type: 'string', enum: scripts }, args: { type: 'array', items: string } }, ['script', 'args']),
  tool('read', 'Read text (optional character offset/limit) or a JPEG, PNG or WebP frame.',
    { path, offset: { type: 'integer' }, limit: { type: 'integer' } }, ['path']),
  tool('list', 'List one directory. Use inspect for footage.', { path }, ['path']),
  tool('write', 'Create or update an allowed project script or document. With oldText, replace that unique passage only.',
    { path, text: string, oldText: string }, ['path', 'text']),
];
const editable = /^projects\/(?:[A-Za-z0-9][\w-]*\/(?:cut\.ts|(?:storyboard|brand)\.md|(?:narration|proposal|preset-draft)\.json|(?:fx\/[\w.-]+\.m?js|score\/[\w.-]+\.js))|_library\/blocks\/[\w-]+\/fx\/[\w.-]+\.js)$/;
const excluded = /^(?:\.|node_modules$|vendor$|sources\.local\.json$|.*\.local\.json$)/i;

function fileOf(root: string, file: unknown, writing: boolean) {
  if (typeof file !== 'string' || !file || /[\x00-\x1f:]/.test(file)) throw Error('無效路徑');
  const full = resolve(root, file), name = relative(root, full).split(sep).join('/');
  const parts = name.split('/').filter(Boolean);
  if (name.startsWith('../') || isAbsolute(name) || parts.some(p => excluded.test(p) || /[ .]$/.test(p)) ||
      (writing && !editable.test(name))) throw Error('無法對這個路徑執行操作');
  let at = root;
  for (const part of parts) {
    at = join(at, part);
    let st;
    try { st = lstatSync(at); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') break; throw e; }
    if (st.isSymbolicLink() || (writing && st.isFile() && st.nlink > 1)) throw Error('不支援連結檔');
  }
  return full;
}

const text = (value: string) => ({ type: 'text', text: value });
async function run(root: string, script: string, args: string[]) {
  if (!scripts.includes(script) || !Array.isArray(args) || args.some(a => typeof a !== 'string' || a.includes('\0')) ||
      (script === 'tokens' && args.some(a => a.startsWith('--session') || a.startsWith('--subagents'))))
    throw Error('請使用支援的 Tellcut 指令和參數');
  // Use exactly the project TS entry points, with arguments passed separately, even on Windows.
  return new Promise<string>((ok, fail) => {
    const child = spawn(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), 'tools/' + script + '.ts', ...args],
      { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let result = '', truncated = false;
    const append = (d: string) => {
      result += d;
      if (result.length > 32000) { result = result.slice(0, 24000) + result.slice(-8000); truncated = true; }
    };
    child.stdout.setEncoding('utf8').on('data', append);
    child.stderr.setEncoding('utf8').on('data', append);
    child.on('error', fail);
    child.on('close', code => {
      if (truncated) result = result.slice(0, 24000) + '\n…請縮小查詢範圍…\n' + result.slice(-8000);
      if (code === 0) ok(result || 'OK');
      else fail(Error('Tellcut exit ' + code + '\n' + result));
    });
  });
}

export async function callTool(root: string, name: string, a: Record<string, any>) {
  if (name === 'run') return text(await run(root, a.script, a.args));
  const file = fileOf(root, a.path, name === 'write');
  if (name === 'list') return text(readdirSync(file, { withFileTypes: true })
    .filter(f => !excluded.test(f.name) && !f.isSymbolicLink()).map(f => f.name + (f.isDirectory() ? '/' : '')).sort().slice(0, 500).join('\n'));
  if (name === 'read') {
    const ext = extname(file).toLowerCase(), st = statSync(file);
    if (!st.isFile() || st.size > 12 * 1024 * 1024) throw Error('請使用 inspect 取得縮圖或片段');
    if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return {
      type: 'image', data: readFileSync(file).toString('base64'), mimeType: 'image/' + (ext === '.jpg' ? 'jpeg' : ext.slice(1)),
    };
    if (!/\.(?:[cm]?[jt]sx?|md|json|txt|srt|vtt|csv|svg|css|html|xml|yaml|yml)$/i.test(file)) throw Error('不支援的檔案格式');
    const s = readFileSync(file, 'utf8'), i = Math.max(0, Number(a.offset) || 0);
    const end = i + Math.min(32000, Math.max(1, Number(a.limit) || 12000));
    return text(s.slice(i, end) + (end < s.length ? '\n… next offset ' + end : ''));
  }
  if (name !== 'write' || typeof a.text !== 'string') throw Error('未支援的操作');
  let next = a.text;
  if (a.oldText !== undefined) {
    const old = readFileSync(file, 'utf8');
    if (typeof a.oldText !== 'string' || !a.oldText || !old.includes(a.oldText) || old.indexOf(a.oldText) !== old.lastIndexOf(a.oldText))
      throw Error('原文必須在檔案裡剛好出現一次');
    next = old.replace(a.oldText, () => a.text);
  }
  if (file.endsWith('.json')) JSON.parse(next);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, next, { encoding: 'utf8', flag: existsSync(file) ? 'w' : 'wx' });
  return text('OK');
}

async function serve() {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    if (req?.id === undefined) continue;
    const { id, method, params } = req;
    let result;
    if (method === 'initialize') result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'tellcut', version: '1.0' } };
    else if (method === 'ping') result = {};
    else if (method === 'tools/list') result = { tools };
    else if (method === 'tools/call') {
      try { result = { content: [await callTool(process.cwd(), params.name, params.arguments)] }; }
      catch (e) { result = { isError: true, content: [text((e as Error).message)] }; }
    } else {
      console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } }));
      continue;
    }
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await serve();
