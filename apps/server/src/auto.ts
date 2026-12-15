// Project-only counterpart to "tellcut auto". A tab subscribes to a job; losing
// the tab must neither interrupt a paid turn nor start another one on reconnect.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { killTree, TELLCUT_ROOT } from '@tellcut/media-node';
import { HttpError, readJson, sendJson, type Router } from './http.ts';
import type { ProjectHolds } from './delete.ts';
import type { ProjectStore } from './projects.ts';

const input = z.strictObject({
  mode: z.enum(['fresh', 'remake', 'fix']), engine: z.enum(['codex', 'claude']),
  brief: z.string().max(3400).refine(s => !s.includes('\0')),
  style: z.enum(['diary', 'editorial', 'film']), duration: z.int().min(3).max(3600),
  budgetUsd: z.number().positive(), tokenBudget: z.int().positive(), retries: z.int().min(0).max(3),
}).refine(o => o.mode !== 'fix' || !!o.brief.trim());

function command(o: z.infer<typeof input>, source: string, project: string) {
  return ['auto', '--json', '--id', project, '--engine', o.engine, '--brief=' + o.brief,
    '--budget-usd', String(o.budgetUsd), '--token-budget', String(o.tokenBudget), '--retries', String(o.retries),
    ...(o.mode === 'fresh' ? ['--source-project', source, '--style', o.style, '--duration', String(o.duration)]
      : ['--' + o.mode, source])];
}

export type AutoRunner = (args: string[], signal: AbortSignal, emit: (value: unknown) => void) => Promise<void>;

const runCli: AutoRunner = (args, signal, emit) => new Promise((ok, fail) => {
  signal.throwIfAborted();
  const proc = spawn(process.execPath, ['--import', 'tsx', 'tools/tellcut.ts', ...args],
    { cwd: TELLCUT_ROOT, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
  let timeout: NodeJS.Timeout | undefined;
  const stop = () => {
    if (proc.connected) proc.send('abort', () => {});
    // Give the CLI time to flush receipts and clean up before stopping its children.
    timeout = setTimeout(() => {
      if (proc.pid && proc.exitCode === null && proc.signalCode === null)
        killTree(proc.pid, 'SIGKILL', spawn, () => proc.kill());
    }, 5000);
  };
  signal.addEventListener('abort', stop, { once: true });
  createInterface({ input: proc.stdout!, crlfDelay: Infinity }).on('line', line => {
    let entry;
    try { entry = JSON.parse(line); } catch { return; } // ordinary console output
    emit(entry);
  });
  let failed = false;
  proc.once('error', () => { failed = true; });
  proc.once('close', code => {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
    if (failed || code !== 0) fail(new Error('auto failed'));
    else ok();
  });
});

const phases = new Set(['ingest','sheet','reuse','plan','repair','meter','invalid','check','checked','render','verify','done','failed']);
const failures = {
  budget: '自動剪輯超過預算或預留額度不足。', usage: '模型用量不完整，已停止。',
  engine: '請確認 AI 引擎已安裝並登入。', check: '影片未通過檢查，請查看新專案。',
  render: '匯出未完成，請檢查新專案。', cancelled: '已停止自動剪輯。', failed: '自動剪輯失敗，請檢查專案與素材。',
};
type Event = { project: string; phase: string; tokens?: number; usd?: number; calls?: number; missing?: number; warnings?: string[];
  code?: keyof typeof failures; error?: string; cancelled?: boolean };
const warning = /^(?:剪輯檢查有 \d+ 個警告|真峰值超過 0 dBTP|成品響度偏離目標 -?[\d.]+ LUFS|(?:黑畫面|靜止畫面|靜音) \d+ 段，起點 [\d.、]+ 秒)$/;
function failure(e: Event, reason: unknown, cancelled: boolean): Event {
  const msg = typeof reason === 'string' ? reason : '';
  const code = cancelled ? 'cancelled' : /預算|預留/.test(msg) ? 'budget' : /用量/.test(msg) ? 'usage'
    : /登入|找不到 (codex|claude)|not logged in/i.test(msg) ? 'engine'
    : ['check','verify'].includes(e.phase) ? 'check' : e.phase === 'render' ? 'render' : 'failed';
  return { ...e, phase: 'failed', code, error: failures[code], ...(cancelled && { cancelled: true }) };
}

type Job = {
  source: string; last: Event; controller: AbortController; subscribers: Set<ServerResponse>; finished?: Promise<void>;
};
const line = (e: Event) => JSON.stringify(e) + '\n';
function publish(job: Job, event: Event) {
  job.last = event;
  for (const res of job.subscribers) res.write(line(event));
}
function stream(res: ServerResponse, job?: Job, last?: Event) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  if (!job) { res.end(last && line(last)); return; }
  job.subscribers.add(res);
  res.once('close', () => job.subscribers.delete(res));
  res.write(line(job.last));
}

export function autoRoutes(r: Router, store: ProjectStore, holds: ProjectHolds, runner?: AutoRunner) {
  const enabled = !!runner || !relative(join(TELLCUT_ROOT, 'projects'), store.root);
  const path = '/api/projects/:id/auto';
  let active: Job | undefined, closing = false;
  const recent = new Map<string, Event>();
  const forSource = (id: string) => active?.source === id ? active : undefined;

  async function launch(job: Job, args: string[]) {
    const { source, controller: { signal } } = job;
    const { project } = job.last;
    const hold = (id: string) => holds.hold(id, { code: 'delete.busyJob', params: { label: 'auto' }, text: '自動剪輯進行中' });
    const releaseSource = hold(source), releaseTarget = hold(project);
    let final: Event | undefined;
    try {
      await (runner ?? runCli)(args, signal, value => {
        if (signal.aborted || final || !value || typeof value !== 'object') return;
        const data = value as Record<string, unknown>;
        const phase = data.phase;
        if (data.project !== project || typeof phase !== 'string' || !phases.has(phase)) return;
        // Project paths, reports, model output and child diagnostics stay on disk.
        const event = { ...job.last, phase };
        for (const k of ['tokens', 'usd', 'calls', 'missing'] as const) {
          const n = data[k];
          if (typeof n === 'number' && Number.isFinite(n) && n >= 0) event[k] = n;
        }
        if (phase === 'done') {
          if (Array.isArray(data.warnings)) event.warnings = data.warnings.filter(w => typeof w === 'string' && w.length <= 150 && warning.test(w)).slice(0, 8);
          final = event;
        }
        else if (phase === 'failed') final = failure(job.last, data.error, false);
        else publish(job, event);
      });
    } catch {
      if (final?.phase !== 'failed') final = failure(job.last, undefined, false);
    } finally {
      if (signal.aborted || !final) final = failure(job.last, undefined, signal.aborted);
      releaseSource();
      releaseTarget();
      active = undefined;
      recent.delete(source);
      recent.set(source, final);
      if (recent.size > 100) recent.delete(recent.keys().next().value!);
      publish(job, final);
      for (const res of job.subscribers) res.end();
      job.subscribers.clear();
    }
  }

  r.post(path, async (req, res, { id }) => {
    if (!enabled || closing) throw new HttpError(503, '這個伺服器無法啟動自動剪輯。');
    const parsed = input.safeParse(await readJson(req, 32 * 1024));
    if (!parsed.success) throw new HttpError(400, '自動剪輯參數不正確。');
    store.dir(id);
    if (active || closing) throw new HttpError(409, '已有自動剪輯進行中。');
    const project = 'auto-' + randomUUID();
    const job: Job = { source: id, last: { phase: 'start', project }, controller: new AbortController(), subscribers: new Set() };
    active = job;
    stream(res, job);
    job.finished = launch(job, command(parsed.data, id, project));
  });
  r.get(path, (_req, res, { id }, url) => {
    store.dir(id);
    const job = forSource(id), event = job?.last ?? recent.get(id);
    if (url.searchParams.get('stream') === '1') return stream(res, job, event);
    sendJson(res, 200, { enabled, running: !!job, event });
  });
  r.del(path, (_req, res, { id }, url) => {
    store.dir(id);
    const job = forSource(id);
    if (!job || job.last.project !== url.searchParams.get('project')) throw new HttpError(409, '這個剪輯工作已結束。');
    if (!job.controller.signal.aborted) {
      publish(job, { ...job.last, phase: 'stopping' });
      job.controller.abort();
    }
    sendJson(res, 200, { ok: true });
  });
  return { close: async () => {
    closing = true;
    const job = active;
    job?.controller.abort();
    await job?.finished;
  } };
}
