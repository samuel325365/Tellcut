import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { makeProjects, startApp } from './test-utils.ts';
import type { AutoRunner } from './auto.ts';

const request = { mode: 'fresh', engine: 'codex', style: 'diary', duration: 96, brief: '--input="x" & hello\n旅遊',
  budgetUsd: 1.5, tokenBudget: 100_000, retries: 1 };
const post = (o = {}) => fetch(url, { method: 'POST', body: JSON.stringify({ ...request, ...o }) });
const status = () => fetch(url).then(r => r.json());
const events = async (res: Response) => (await res.text()).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

let server: Awaited<ReturnType<typeof startApp>>, url: string;
let args: string[], signal: AbortSignal, emit: (x: object) => void, finish: (error?: boolean) => void;
let calls = 0;
const runner: AutoRunner = (argv, stop, send) => new Promise((ok, fail) => {
  calls++;
  args = argv;
  signal = stop;
  emit = x => send({ project: argv[argv.indexOf('--id') + 1], ...x });
  finish = error => error ? fail(new Error('private diagnostics /home/user')) : ok();
  signal.addEventListener('abort', () => ok(), { once: true });
});

beforeAll(async () => {
  const projectsDir = makeProjects();
  makeProjects(projectsDir, 'other');
  server = await startApp({ projectsDir, autoRunner: runner });
  url = server.base + '/api/projects/demo/auto';
});
afterAll(() => server.app.close());

test('layout has no model arguments and reading a dashboard does not launch a job',async()=>{
  const before=calls;
  const ledger=await (await fetch(server.base+'/api/auto/usage')).json();
  expect(ledger).toMatchObject({rows:[],skipped:0});
  expect(calls).toBe(before);
  const res=await post({mode:'layout',brief:''});
  expect(args.slice(-2)).toEqual(['--layout','demo']);
  expect(args).not.toContain('--engine');
  emit({phase:'done',calls:0});
  finish();await events(res);
});

test('resume only targets an existing checkpoint and never forwards model flags',async()=>{
  const root=makeProjects(), folder=join(root,'demo','auto');
  const app=await startApp({projectsDir:root,autoRunner:runner});
  const url=app.base+'/api/projects/demo/auto';
  const resume=()=>fetch(url,{method:'POST',body:JSON.stringify({...request,mode:'resume'})});
  try {
    expect((await resume()).status).toBe(409);
    mkdirSync(folder,{recursive:true});
    for(const file of ['usage.json','checkpoint.json'])writeFileSync(join(folder,file),'{}');
    expect((await (await fetch(url)).json()).resumable).toBe(true);
    const response=await resume();
    expect(args).toEqual(['auto','--json','--resume','demo']);
    finish(); await events(response);
  }finally{await app.app.close();}
});

test('additional media context is only passed when explicitly selected for a new edit',async()=>{
  const res=await post({mediaContext:true});
  expect(args).toContain('--media-context');
  emit({phase:'done',calls:1});
  finish();await events(res);
});

test('Story Engine requires a new edit and explicit full transcript opt-in',async()=>{
  expect((await post({story3:true,duration:6})).status).toBe(400);
  expect((await post({story3:true,mode:'remake'})).status).toBe(400);
  const res=await post({story3:true});
  expect(args.slice(-2)).toEqual(['--story-engine','3']);
  expect(args).not.toContain('--media-context');
  emit({phase:'done',calls:2,voiceStats:[2,5,91.7]});
  finish();
  expect((await events(res)).at(-1).voiceStats).toEqual([2,5,91.7]);
});

test('only supported Codex models can be selected for dialogue',async()=>{
  for(const body of [{model:'--input'},{model:'gpt-6.2-sol',engine:'claude'},{model:'gpt-6.2-sol',mode:'fix'}]){
    expect((await post(body)).status).toBe(400);
  }
  const res=await post({model:'gpt-6.2-sol',style:'dialogue'});
  expect(args).not.toContain('--media-context');
  expect(args[args.indexOf('--model')+1]).toBe('gpt-6.2-sol');
  expect(args[args.indexOf('--style')+1]).toBe('dialogue');
  emit({phase:'done',calls:1});
  finish();await events(res);
});

test('non-production project roots never launch the real CLI', async () => {
  const fixture = await startApp({ projectsDir: makeProjects() });
  try {
    const endpoint = fixture.base + '/api/projects/demo/auto';
    expect(await (await fetch(endpoint)).json()).toEqual({ enabled: false, running: false });
    expect((await fetch(endpoint, { method: 'POST', body: JSON.stringify(request) })).status).toBe(503);
  } finally { await fixture.app.close(); }
});

test('requires a valid existing source and rejects arbitrary CLI paths, flags and invalid budgets', async () => {
  const count = calls;
  for (const invalid of [{ input: 'C:/media' }, { id: 'evil' }, { model: 'other' }, { retries: 4 }, { duration: 0 },
    { mode: 'fix', brief: ' ' }, { engine: 'other' }, { style: '--input' }, { budgetUsd: 0 }, { tokenBudget: 1.5 }]) {
    expect((await post(invalid)).status).toBe(400);
  }
  const missing = await fetch(url.replace('demo', 'missing'), { method: 'POST', body: JSON.stringify(request) });
  expect(missing.status).toBe(404);
  expect(calls).toBe(count);
});

test('disconnect does not cancel or duplicate a job; status and reconnect expose compact progress only', async () => {
  const count = calls;
  const res = await post();
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('ndjson');
  await res.body!.cancel();
  const job = await status();
  expect(job).toMatchObject({ enabled: true, running: true, event: { phase: 'start', project: expect.stringMatching(/^auto-[a-f0-9-]+$/) } });
  const project = job.event.project;
  expect(args).toEqual(['auto', '--json', '--id', project, '--engine', 'codex', '--brief=' + request.brief,
    '--budget-usd', '1.5', '--token-budget', '100000', '--retries', '1', '--source-project', 'demo', '--style', 'diary', '--duration', '96']);
  expect(signal.aborted).toBe(false);
  expect((await post()).status).toBe(409);
  expect((await fetch(url.replace('demo', 'other'), { method: 'POST', body: JSON.stringify(request) })).status).toBe(409);
  expect(calls).toBe(count + 1);
  expect(server.app.holds.busy('demo')).toBeTruthy();
  expect(server.app.holds.busy(project)).toBeTruthy();
  expect((await fetch(server.base + '/api/projects/demo', { method: 'DELETE' })).status).toBe(409);
  emit({ phase: 'meter', tokens: 234, calls: 1, missing: 0, usd: 0.15, output: '/private/file' });
  emit({ phase: 'note', path: '/secret' });
  emit({ phase: 'failed', project: 'unrelated' });
  const reconnect = await fetch(url + '?stream=1');
  emit({ phase: 'render', report: 'unexpected' });
  emit({ phase: 'done', output: '/home/user/file.mp4', warnings: ['真峰值超過 0 dBTP', '/private/path'],story:[75,100,50,74] });
  finish();
  const replay = await events(reconnect);
  expect(replay.map(x => x.phase)).toEqual(['meter', 'render', 'done']);
  expect(JSON.stringify(replay)).not.toMatch(/private|unexpected|home|secret/);
  expect(replay.at(-1)).toEqual({ project, phase: 'done', tokens: 234, calls: 1, missing: 0, usd: 0.15, warnings: ['真峰值超過 0 dBTP'],story:[75,100,50,74] });
  expect(await status()).toEqual({ enabled: true, running: false, event: replay.at(-1) });
  expect(await events(await fetch(url + '?stream=1'))).toEqual([replay.at(-1)]);
  expect(server.app.holds.jobs()).toEqual([]);
});

test('stopping requires a matching generated id and retains measured usage', async () => {
  const res = await post({ mode: 'fix', engine: 'claude' });
  expect(args.slice(-2)).toEqual(['--fix', 'demo']);
  expect(args).not.toContain('--style');
  const { event: { project } } = await status();
  const stop = (target: string) => fetch(url + '?project=' + target, { method: 'DELETE' });
  expect((await stop('old-id')).status).toBe(409);
  expect(signal.aborted).toBe(false);
  emit({ phase: 'meter', tokens: 10 });
  expect((await stop(project)).status).toBe(200);
  const log = await events(res);
  expect(log.map(e => e.phase)).toEqual(['start', 'meter', 'stopping', 'failed']);
  expect(log.at(-1)).toMatchObject({ cancelled: true, code: 'cancelled', tokens: 10 });
  expect(signal.aborted).toBe(true);
  expect(server.app.holds.jobs()).toEqual([]);
});

test('CLI failure and a missing terminal event both end the stream without forwarding diagnostics', async () => {
  for (const error of [true, false]) {
    const res = await post({ mode: 'remake' });
    expect(args.slice(-2)).toEqual(['--remake', 'demo']);
    if (error) emit({ phase: 'failed', error: '預算不足 /home/user' });
    finish(error);
    const last = (await events(res)).at(-1);
    expect(last).toMatchObject({ phase: 'failed', code: error ? 'budget' : 'failed' });
    expect(last.error).not.toMatch(/private|home/);
    expect((await status()).running).toBe(false);
  }
});
