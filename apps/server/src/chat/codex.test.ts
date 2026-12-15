import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeProjects, startApp } from '../test-utils.ts';
import { codexArgs, CodexParser, codexUsage } from './codex.ts';
import { callTool } from './codex-tools.ts';
import { chatFile, readThread } from './store.ts';

const fakeClaude = 'node "' + fileURLToPath(new URL('./fake-claude.mjs', import.meta.url)) + '"';
const temp: string[] = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'chat engine '));
  temp.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temp.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

test('CLI arguments keep the fixed model and restricted tools, even on resume', () => {
  const args = codexArgs('previous');
  expect(args).toEqual(expect.arrayContaining(['exec', '--json', '--model', 'gpt-6.3-astra', 'read-only', '--ignore-user-config', 'shell_tool']));
  expect(args.slice(-3)).toEqual(['resume', 'previous', '-']);
  expect(args.join(' ')).not.toContain('danger-full-access');
  expect(args.join(' ')).toContain('mcp_servers.tellcut=');
});

test('codex JSONL handles tool starts, deltas, resumed cumulative accounting and failure', () => {
  const parser = new CodexParser();
  const emit = (type: string, extra: object) => parser.push(JSON.stringify({ type, ...extra }));
  expect(parser.push('warning before JSONL')).toEqual([]);
  const item = { id: 'x', type: 'mcp_tool_call', tool: 'write', arguments: { path: 'projects/demo/cut.ts', text: 'private body' } };
  expect(emit('item.started', { item })).toMatchObject([{ type: 'tool', tool: { kind: 'write', detail: 'projects/demo/cut.ts' } }]);
  expect(emit('item.completed', { item })).toEqual([]);
  emit('item.completed', { item: { type: 'agent_message', text: '完成' } });
  emit('turn.completed', { usage: { input_tokens: 1000, cached_input_tokens: 800, cache_write_input_tokens: 50, output_tokens: 100, reasoning_output_tokens: 34 } });
  expect(parser.finish(0, '')).toMatchObject([{ status: 'done', text: '完成' }]);
  expect(parser.totals).toEqual({ input: 150, cacheRead: 800, cacheWrite: 50, output: 100, reasoning: 34 });
  expect(codexUsage(parser.totals!)?.cost).toBeCloseTo(0.00602, 9);
  const delta = codexUsage(parser.totals!, { input: 110, cacheWrite: 50, cacheRead: 400, output: 60, reasoning: 22 });
  expect(delta).toMatchObject({ input: 40, cacheRead: 400, output: 40, reasoning: 12, cost: 0.00208, costKind: 'estimated' });
  expect(codexUsage(parser.totals!, { ...parser.totals!, output: 500 })).toBeUndefined();
  expect(codexUsage(parser.totals!, {} as any)).toBeUndefined();
  const bad = new CodexParser();
  bad.push('{"type":"turn.failed","error":{"message":"model unavailable"}}');
  expect(bad.finish(1, 'warning')).toMatchObject([{ status: 'error', error: expect.stringContaining('model unavailable') }]);
  expect(bad.totals).toBeUndefined();
});

test('the editor tools keep writes in the normal authoring paths, and support exact edits and reading images', async () => {
  const root = scratch();
  const path = 'projects/demo/cut.ts';
  await callTool(root, 'write', { path, text: 'const x = 42;' });
  await callTool(root, 'write', { path, oldText: '42', text: '99' });
  expect(await callTool(root, 'read', { path })).toMatchObject({ text: 'const x = 99;' });
  expect(await callTool(root, 'list', { path: 'projects/demo' })).toMatchObject({ text: 'cut.ts' });
  writeFileSync(join(root, 'projects/demo/frame.jpg'), 'image');
  expect(await callTool(root, 'read', { path: 'projects/demo/frame.jpg' })).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
  for (const file of ['projects/demo/project.json', 'apps/server/main.ts', '../outside.ts'])
    await expect(callTool(root, 'write', { path: file, text: '' })).rejects.toThrow();
  await expect(callTool(root, 'read', { path: 'sources.local.json' })).rejects.toThrow();
  await expect(callTool(root, 'run', { script: 'unrelated', args: [] })).rejects.toThrow();
  await expect(callTool(root, 'run', { script: 'tokens', args: ['--session', 'abc'] })).rejects.toThrow();
});

function fakeCodex(dir: string) {
  const file = join(dir, 'test engine.mjs');
  writeFileSync(file, [
    "import { randomUUID } from 'node:crypto';",
    "import { appendFileSync } from 'node:fs';",
    "let text=''; process.stdin.setEncoding('utf8'); for await(const chunk of process.stdin) text+=chunk;",
    "const args=process.argv.slice(2), i=args.indexOf('resume');",
    "const id=i<0?randomUUID():args[i+1];",
    "appendFileSync(new URL('./calls.jsonl',import.meta.url),JSON.stringify({args,text,id})+'\\n');",
    "const emit = data=>console.log(JSON.stringify(data));",
    "if(i>=0 && text.endsWith('expired')){emit({type:'turn.failed',error:{message:'No rollout found for thread id'}});process.exitCode=1;} else {",
    "emit({type:'thread.started',thread_id:id});emit({type:'turn.started'});",
    "emit({type:'item.completed',item:{type:'agent_message',text:'hello'}});",
    "emit({type:'turn.completed',usage:{input_tokens:i<0?1000:1800,cached_input_tokens:i<0?600:1300,output_tokens:i<0?80:100}});",
    "}",
  ].join('\n'));
  return file;
}

test('default Codex, continue with deltas, switch to Claude and back without sharing session IDs', async () => {
  const dir = scratch(), projectsDir = join(dir, 'projects');
  mkdirSync(projectsDir); makeProjects(projectsDir);
  const server = await startApp({ projectsDir, claude: fakeClaude, codex: fakeCodex(dir) });
  try {
    const url = server.base + '/api/chat/demo/messages';
    const send = (text: string, engine?: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, engine }) });
    async function turn(text: string, engine?: string) {
      const r = await send(text, engine);
      expect(r.status).toBe(200);
      return JSON.parse((await r.text()).trim().split('\n').at(-1)!);
    }
    expect((await send('no', 'wrong')).status).toBe(400);
    const read = () => readThread(chatFile(projectsDir, 'demo'));
    expect(await turn('first & 100%')).toMatchObject({ status: 'done', engine: 'codex', usage: { input: 400, cacheRead: 600, output: 80, model: 'gpt-6.3-astra' } });
    const first = read().sessionId;
    expect(await turn('second')).toMatchObject({ engine: 'codex', usage: { input: 100, cacheRead: 700, output: 20 } });
    expect(read().sessionId).toBe(first);
    expect(await turn('third', 'claude')).toMatchObject({ engine: 'claude', status: 'done' });
    const old = read();
    expect(old.sessionId).not.toBe(first);
    expect(old.codexTotals).toBeUndefined();
    expect(await turn('fourth', 'codex')).toMatchObject({ engine: 'codex', usage: { input: 400, output: 80 } });
    expect(read().sessionId).not.toBe(first);
    expect(read().messages).toHaveLength(8);
    const calls = readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(calls[0].args.join(' ')).not.toContain('first &');
    expect(calls[0].text).toContain('first & 100%');
    expect(calls[1].text.length).toBeLessThan(400);
    expect(calls[2].text).toContain('third');
    expect(calls[2].args).not.toContain('resume');
    const previous = read().sessionId;
    expect(await turn('expired')).toMatchObject({ status: 'done', usage: { input: 400, output: 80 } });
    expect(read().sessionId).not.toBe(previous);
    expect(read().messages).toHaveLength(10);
    expect(JSON.parse(readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').at(-1)!).text).toContain('fourth');
  } finally { await server.app.close(); }
});
