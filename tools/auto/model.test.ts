import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defaultModel, modelPrice, runModel, type ModelOptions } from './model.ts';

let scratch: string;
const o: ModelOptions = {
  engine: 'codex', model: defaultModel('codex'), prompt: '安全的旅遊鏡頭 " & $ |',
  schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
};

// Both CLI selections point to this fixture. No real accounts or models are used.
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'auto model fixture '));
  const program = join(scratch, 'fake runner.mjs');
  vi.stubEnv('TELLCUT_CODEX', program);
  vi.stubEnv('TELLCUT_CLAUDE', program);
  writeFileSync(program, [
    "import {readFileSync} from 'node:fs';",
    "const args = process.argv.slice(2), input = readFileSync(0,'utf8');",
    "const get = flag => args[args.indexOf(flag) + 1];",
    "const emit = e => console.log(JSON.stringify(e));",
    "if (args.includes('--print')) {",
    "  const parts = JSON.parse(input).message.content;",
    "  emit({type:'result',subtype:'success',session_id:'new',structured_output:{args,parts},",
    "    usage:{input_tokens:8,cache_read_input_tokens:9,cache_creation_input_tokens:3,output_tokens:7},total_cost_usd:0.42});",
    "  process.exitCode=0;",
    "} else {",
    "  emit({type:'thread.started',thread_id:'12345678-1111-2222-3333-123456789abc'});",
    "  const reply = text => emit({type:'item.completed',item:{type:'agent_message',text}});",
    "  reply('optional progress');",
    "  const schema = JSON.parse(readFileSync(get('--output-schema'),'utf8'));",
    "  reply(input === 'broken' ? '{' : JSON.stringify({input,args,cwd:process.cwd(),schema}));",
    "  if (input === 'wait') setTimeout(() => {}, 30000);",
    "  else if (input === 'error') {emit({type:'turn.failed',error:{message:'not available'}});process.exitCode=1}",
    "  else emit({type:'turn.completed',usage:{input_tokens:1000,cached_input_tokens:input==='bad-count'?2000:800,",
    "    cache_write_input_tokens:50,output_tokens:100,reasoning_output_tokens:20,extra:'not persisted'}});",
    "}",
  ].join('\n'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 4 });
});

test('a new tool-free CLI, schema and sheet with disjoint accounting for each request', async () => {
  const image = join(scratch, 'test sheet.jpg');
  writeFileSync(image, 'test');
  const r = await runModel({ ...o, images: [image] });
  expect(r.error).toBeUndefined();
  const plan = JSON.parse(r.text);
  expect(plan.input).toBe(o.prompt);
  expect(plan.schema).toEqual(o.schema);
  expect(plan.args).toEqual(expect.arrayContaining(['exec', '--json', '--ephemeral', '--ignore-user-config', 'shell_tool',
    'read-only', 'apps', 'plugins', 'hooks', '--output-schema', '--image', image, 'gpt-6.3-astra']));
  expect(plan.args).not.toContain('resume');
  expect(plan.args).not.toContain(o.prompt);
  expect(existsSync(plan.cwd)).toBe(false);
  expect(r.sessionId).toBe('12345678-1111-2222-3333-123456789abc');
  expect(r.rawUsage).toEqual({ input_tokens: 1000, cached_input_tokens: 800, cache_write_input_tokens: 50, output_tokens: 100, reasoning_output_tokens: 20 });
  expect(r.usage).toEqual({ engine: 'codex', model: 'gpt-6.3-astra', input: 150, cacheRead: 800, cacheWrite: 50,
    output: 100, reasoning: 20, costKind: 'estimated', cost: 0.00602 });
  const repair = await runModel({ ...o, model: defaultModel('codex', true) });
  expect(repair.usage).toMatchObject({ model: 'gpt-6.1-terra', cost: 0.0007525 });
  expect(modelPrice('codex', o.model, 272_000)?.input).toBe(8);
  expect(modelPrice('codex', o.model, 272_001)?.input).toBe(16);
});

test('Claude streams images over stdin and reports its own cost', async () => {
  const file = join(scratch, 'photo.png');
  writeFileSync(file, 'test');
  const r = await runModel({ ...o, engine: 'claude', model: defaultModel('claude'), images: [file] });
  expect(r.error).toBeUndefined();
  const { args, parts } = JSON.parse(r.text);
  expect(args).toEqual(expect.arrayContaining(['--json-schema', JSON.stringify(o.schema), '--restricted', '--strict-mcp-config', '--tools', '', '--no-session-persistence']));
  expect(parts).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'dGVzdA==' } }, { type: 'text', text: o.prompt }]);
  expect(r.usage).toMatchObject({ engine: 'claude', input: 8, cacheRead: 9, cacheWrite: 3, output: 7, cost: 0.42, costKind: 'reported' });
  expect(modelPrice('claude', defaultModel('claude', true))?.output).toBeLessThan(modelPrice('claude', defaultModel('claude'))!.output);
});

test('counts survive malformed plan responses, invalid accounting does not become zero', async () => {
  const broken = await runModel({ ...o, prompt: 'broken' });
  expect(broken.error).toBeUndefined();
  expect(broken.text).toBe('{');
  expect(broken.usage?.output).toBe(100);
  const invalid = await runModel({ ...o, prompt: 'bad-count' });
  expect(invalid.error).toMatch(/用量/);
  expect(invalid.usage).toBeUndefined();
  expect((await runModel({ ...o, prompt: 'error' })).error).toMatch(/not available/);
  expect((await runModel({ ...o, model: 'not-priced' })).error).toMatch(/模型/);
});

test('pre-cancel, timeout and active cancellation stop a turn', async () => {
  expect((await runModel({ ...o, signal: AbortSignal.abort() })).error).toMatch(/取消/);
  expect((await runModel({ ...o, prompt: 'wait', timeoutMs: 400 })).error).toMatch(/逾時/);
  const c = new AbortController();
  const call = runModel({ ...o, prompt: 'wait', signal: c.signal });
  c.abort();
  expect((await call).error).toMatch(/取消/);
});
