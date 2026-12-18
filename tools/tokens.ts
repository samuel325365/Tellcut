// How many tokens a chat used (toolkit phase 1, spec 2026-10-16-toolkit-phase1 Task 1):
//   npm run tokens -- <project id | home>        project chat and auto edits, or every home conversation
//   npm run tokens -- --all                      saved chats and auto edits, grouped by source, engine, model and project
//   npm run tokens -- --session <file.jsonl>     a Claude Code conversation file (~/.claude/projects/<dir>/<session>.jsonl)
//   npm run tokens -- --subagents <file.jsonl>   that conversation and each subagent it ran (<session>/subagents/agent-*.jsonl), one line each
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Usage as ChatUsage } from '@tellcut/protocol';
import { PROJECT_ID } from '../packages/media-node/src/paths.ts';
import { parseArgsOrExit } from './args.ts';

/** Page chat: `cost` and `priced` cover only replies with a price. `estimated` is the portion calculated
 *  locally from token rates. Reasoning tokens are already part of output. */
/** session files only: `cacheWrite1h` the part of cacheWrite on the 1-hour cache (the rest is 5-minute), `rewrites` replies that wrote
 *  more than REWRITE tokens while reading back clearly less than the previous reply's context (the cache had expired and the whole
 *  conversation was written again), `usd` the estimate at list prices of the replies whose model is in PRICES, `unpriced` the replies
 *  of other models (left out of usd) and `unknownModels` their names */
export interface Totals { replies: number; measured: number; input: number; cacheWrite: number; cacheRead: number; output: number; cost?: number; priced?: number;
  reasoning?: number; estimated?: number; estimates?: number;
  cacheWrite1h?: number; rewrites?: number; usd?: number; unpriced?: number; unknownModels?: string[] }
const empty = (): Totals => ({ replies: 0, measured: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

type Message = { role: string; usage?: ChatUsage; engine?: string; notice?: { kind: string }; [k: string]: unknown };
type Thread = { sessionId?: string; messages: Message[] };
const isReply = (m: Message) => m?.role === 'assistant' && m.notice?.kind !== 'moved';
// Engine belongs to the reply. The thread's current engine can have changed since then.
const engineOf = (m: Message) => m.usage?.engine ?? m.engine ?? 'claude';
const validCount = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const tokens = (t: Totals) => t.input + t.cacheWrite + t.cacheRead + t.output;

export function sumChat(thread: Thread): Totals {
  const t = empty();
  let cost = 0, priced = 0;
  for (const m of thread.messages) {
    if (!isReply(m)) continue;
    t.replies++;
    const u = m.usage;
    if (!u || ![u.input, u.cacheWrite, u.cacheRead, u.output].every(validCount)) continue;
    t.measured++;
    t.input += u.input; t.cacheWrite += u.cacheWrite; t.cacheRead += u.cacheRead; t.output += u.output;
    if (u.reasoning !== undefined && validCount(u.reasoning)) t.reasoning = (t.reasoning ?? 0) + u.reasoning;
    if (typeof u.cost === 'number' && Number.isFinite(u.cost) && u.cost >= 0) {
      priced++; cost += u.cost;
      if (u.costKind === 'estimated' || (!u.costKind && engineOf(m) === 'codex')) {
        t.estimated = (t.estimated ?? 0) + u.cost;
        t.estimates = (t.estimates ?? 0) + 1;
      }
    }
  }
  return { ...t, cost, priced };
}

/** US$ per million tokens (platform.claude.com/docs/en/about-claude/pricing, checked 2026-10-24; Fable 5.2 from the Claude API model table, 2026-11-11): cache writes cost 1.25× input (5
 *  minutes) or 2× (1 hour), fast mode (usage.speed "fast", Opus 5.5 and 5, Fable 5.2) twice everything; `long`: a reply whose prompt (input + cache writes + cache reads) is over `above` tokens pays these prices instead */
type Rates = { input: number; output: number; read: number };
export const PRICES: Record<string, Rates & { long?: Rates & { above: number } }> = {
  'claude-fable-5-2': { input: 8, output: 40, read: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, read: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, read: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50, read: 0.25 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, read: 0.01, long: { above: 100_000, input: 0.5, output: 2.5, read: 0.05 } },
  // older models still found in local session files
  'claude-fable-5': { input: 10, output: 50, read: 1 },
  'claude-opus-5': { input: 5, output: 25, read: 0.5 },
  'claude-sonnet-5': { input: 2, output: 10, read: 0.2 },
  'claude-haiku-4-5': { input: 1, output: 5, read: 0.1 },
};
/** a model id as logged, with any date suffix (claude-haiku-4-5-20251001) dropped */
const priceOf = (model: unknown) => (typeof model === 'string' ? PRICES[model.replace(/-\d{8}$/, '')] : undefined);
export const REWRITE = 40_000;

interface Usage { input_tokens?: unknown; cache_creation_input_tokens?: unknown; cache_read_input_tokens?: unknown; output_tokens?: unknown;
  cache_creation?: { ephemeral_1h_input_tokens?: unknown }; speed?: unknown }
type Line = { type?: unknown; message?: { id?: unknown; model?: unknown; usage?: unknown } };

/** Claude Code writes one line per content block of a model message, each repeating the message's usage: the last line per message id counts. */
export function sumSession(jsonl: string): Totals {
  const last = new Map<string, { usage: unknown; model: unknown }>();
  for (const line of jsonl.split(/\r?\n/)) {
    let e: Line | null;
    try { e = JSON.parse(line) as Line | null; } catch { continue; }
    if (e?.type === 'assistant' && typeof e.message?.id === 'string') last.set(e.message.id, { usage: e.message.usage, model: e.message.model });
  }
  const t = empty();
  let write1h = 0, rewrites = 0, usd = 0, unpriced = 0, prev: number | undefined;
  const unknown = new Set<string>();
  for (const { usage, model } of last.values()) {
    t.replies++;
    if (!usage || typeof usage !== 'object') continue;
    t.measured++;
    const u = usage as Usage;
    const i = n(u.input_tokens), w = n(u.cache_creation_input_tokens), w1 = n(u.cache_creation?.ephemeral_1h_input_tokens), r = n(u.cache_read_input_tokens), o = n(u.output_tokens);
    t.input += i; t.cacheWrite += w; t.cacheRead += r; t.output += o; write1h += w1;
    if (model === '<synthetic>') continue;   // Claude Code's own no-usage notes: not a reply, not priced, not "the previous context"
    // a big write alone may be one turn reading many images or a big file; a rewrite also lost the prefix (read back far less than last time)
    if (prev !== undefined && w > REWRITE && prev - r > REWRITE) rewrites++;
    prev = i + w + r;
    const base = priceOf(model);
    if (!base) { unpriced++; unknown.add(typeof model === 'string' ? model : '?'); continue; }
    const p = base.long && i + w + r > base.long.above ? base.long : base;
    usd += ((u.speed === 'fast' ? 2 : 1) * (i * p.input + (w - w1) * p.input * 1.25 + w1 * p.input * 2 + r * p.read + o * p.output)) / 1e6;
  }
  return { ...t, cacheWrite1h: write1h, rewrites, usd, unpriced, unknownModels: [...unknown] };
}

function readChat(file: string): Thread {
  const thread = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(thread?.messages)) throw new Error('缺少 messages');
  return thread;
}

/** the home page's conversations: one per browser (_home/home-*.json) and the old single one (_home/chat.json) */
export function homeThreads(projectsDir: string, skipped: string[] = []): Thread[] {
  const home = join(projectsDir, '_home');
  return (existsSync(home) ? readdirSync(home) : []).filter((f) => f === 'chat.json' || /^home-[a-z0-9]{6,24}\.json$/.test(f))
    .flatMap((f) => { try { return [readChat(join(home, f))]; } catch { skipped.push('_home/' + f); return []; } });
}

const dollars = (v: number) => v > 0 && v < 0.000001 ? '< US$0.000001'
  : 'US$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const chatPrice = (t: Totals) => t.priced && t.cost !== undefined
  ? `${dollars(t.cost)}（${t.priced}/${t.replies} 則已計價）` : '無可用價格';

function chatPrices(t: Totals): string[] {
  if (!t.replies) return ['沒有已儲存的回覆'];
  const priced = t.priced ?? 0, estimates = t.estimates ?? 0;
  const unpriced = t.measured - priced, missing = t.replies - t.measured;
  return [
    `API 換算合計（僅含已知金額） ${chatPrice(t)}`,
    ...(estimates ? [`依費率估算 ${estimates} 則，共 ${dollars(t.estimated ?? 0)}`] : []),
    ...(priced > estimates ? [`引擎回報 ${priced - estimates} 則，共 ${dollars((t.cost ?? 0) - (t.estimated ?? 0))}`] : []),
    ...(unpriced || missing ? [`${unpriced} 則有用量但未計價，${missing} 則沒有用量紀錄`] : []),
    '只統計 Tellcut 目前儲存的紀錄，實際收費以帳單為準。',
  ];
}

/** Keep model names and project labels out of the totals keys. Group on each turn's recorded engine,
 *  never on the engine currently selected in the UI. */
function collect(projectsDir: string, target: string, receive?: (project:string, stage:string, message:Message) => void) {
  const all = target === '--all', skipped: string[] = [];
  const auto = '自動剪輯（auto）';
  const files = [['.history/chat/chat.json', '聊天'], ['auto/usage.json', auto]];
  const byProject = new Map<string, Message[]>(), byModel = new Map<string, Message[]>(), bySource = new Map<string, Message[]>();
  const seen = new Set<string>(), messages: Message[] = [];
  const add = (group: Map<string, Message[]>, key: string, m: Message) => {
    if (!group.has(key)) group.set(key, []);
    group.get(key)!.push(m);
  };
  const include = (project: string, thread: Thread, source = '聊天') => {
    if (source === auto && !bySource.has(auto)) bySource.set(auto, []);
    thread.messages.forEach((m, index) => {
      if (!isReply(m)) return;
      // During a home-to-project handover both files may briefly contain the same conversation.
      if (thread.sessionId) {
        const key = JSON.stringify([thread.sessionId, index, m.time]);
        if (seen.has(key)) return;
        seen.add(key);
      }
      const stage = source !== auto ? 'chat' : m.stage === 'plan' || m.stage === 'repair' || m.stage === 'fix' ? m.stage : 'auto';
      receive?.(project, stage, m);
      messages.push(m);
      add(bySource, source, m);
      const engine = engineOf(m), label = engine === 'codex' ? 'Codex' : engine === 'claude' ? 'Claude Code' : engine;
      add(byModel, `${label} · ${m.usage?.model || '模型未記錄'}`, m);
      if (all) add(byProject, project, m);
    });
  };
  if (target !== 'home') {
    const ids = all ? (existsSync(projectsDir) ? readdirSync(projectsDir, { withFileTypes: true }) : [])
      .filter(d => d.isDirectory() && PROJECT_ID.test(d.name)).map(d => d.name).sort() : [target];
    for (const id of ids) {
      if (!PROJECT_ID.test(id)) throw new Error(`專案名稱不正確 ${id}`);
      // Auto attempts are independent of the editor conversation. Read only the
      // canonical ledger, never a second copy from a report or an event log.
      let loaded = false;
      for (const [relative, source] of files) {
        const file = join(projectsDir, id, relative);
        if (!existsSync(file)) continue;
        try { include(id, readChat(file), source); loaded = true; }
        catch { skipped.push(id + '/' + relative); }
      }
      if (!all && !loaded) throw new Error(skipped.length ? `無法讀取 ${skipped.join('、')}` : `找不到 ${id} 的聊天或自動剪輯紀錄`);
    }
  }
  if (all || target === 'home') for (const thread of homeThreads(projectsDir, skipped)) include('首頁', thread);
  return { skipped, messages, bySource, byModel, byProject, auto };
}

/** Only aggregate counters cross the API. Older receipts have no reliable phase. */
export function costDashboard(projectsDir: string) {
  const rows = new Map<string,{month:string; project:string; stage:string; tokens:number; usd:number; estimated:number; calls:number; missing:number}>();
  const {skipped} = collect(projectsDir,'--all',(project,stage,message)=>{
    const date = new Date(typeof message.time === 'number' ? message.time : NaN);
    const month = Number.isFinite(date.getTime()) ? date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0') : '?';
    const key = JSON.stringify([month,project,stage]);
    let row = rows.get(key);
    if (!row) rows.set(key, row={month,project,stage,tokens:0,usd:0,estimated:0,calls:0,missing:0});
    const t=sumChat({messages:[message]});
    row.tokens+=tokens(t); row.usd+=t.cost??0; row.estimated+=t.estimated??0;
    row.calls++; row.missing+=1-(t.priced??0);
  });
  return { rows:[...rows.values()].sort((a,b)=>b.month.localeCompare(a.month)||b.usd-a.usd), skipped:skipped.length };
}

export function chatReport(projectsDir: string, target: string): string {
  const { skipped, messages, bySource, byModel, byProject, auto }=collect(projectsDir,target);
  const rows = (heading: string, group: Map<string, Message[]>) => group.size ? ['', heading, ...[...group].map(([label, records]) => {
    const t = sumChat({ messages: records });
    return `${label}  ${t.measured}/${t.replies} 則有用量  ${tokens(t).toLocaleString('en-US')} tokens  ${chatPrice(t)}`;
  })] : [];
  return [...(skipped.length ? [`略過 ${skipped.length} 份無法讀取的紀錄（${skipped.join('、')}），統計可能不完整。`] : []),
    formatTotals(sumChat({ messages }), 'chat'), ...(bySource.has(auto) ? rows('依紀錄來源', bySource) : []),
    ...rows('依引擎與模型', byModel), ...rows('依專案', byProject)].join('\n');
}

// Replies of a model outside PRICES are left out of the sum. Said before anything else, and in the sum itself: a low sum (US$0.00
// when every reply was of a new model) read as the real one.
const unpricedHead = (unpriced: number | undefined, models: string[] = []) => (unpriced ? [`注意：有 ${unpriced} 則用了價格表以外的模型（${models.join('、')}），沒有計價，下面的金額偏低`] : []);
const amount = (usd: number, unpriced = 0) => (!unpriced ? `約 US$${usd.toFixed(2)}`
  : usd > 0 ? `至少 US$${usd.toFixed(2)}（有 ${unpriced} 則沒計價，金額偏低）` : `估計不出來（有 ${unpriced} 則沒計價）`);

export function formatTotals(t: Totals, mode: 'chat' | 'auto' = 'auto'): string {
  const total = tokens(t);
  const row = (label: string, v: number) => `${label}${' '.repeat(Math.max(1, 10 - label.length * 2))}${v.toLocaleString('en-US').padStart(14)}${total ? `  ${((v / total) * 100).toFixed(1).padStart(5)}%` : ''}`;
  const estimate = t.usd !== undefined && t.measured ? amount(t.usd, t.unpriced) : '';
  return [...unpricedHead(t.unpriced, t.unknownModels), `回覆 ${t.replies} 則（${t.measured} 則有用量紀錄）`,
    row('新輸入', t.input), row('快取寫入', t.cacheWrite), row('快取讀取', t.cacheRead), row('輸出', t.output), row('合計', total),
    ...(t.reasoning !== undefined ? [`輸出已包含 ${t.reasoning.toLocaleString('en-US')} 個推理 tokens`] : []),
    ...(t.cacheWrite1h !== undefined ? [`快取寫入裡 1 小時快取 ${t.cacheWrite1h.toLocaleString('en-US')}、5 分鐘快取 ${(t.cacheWrite - t.cacheWrite1h).toLocaleString('en-US')}`] : []),
    ...(t.rewrites !== undefined ? [`整段重寫（快取過期後整段對話重新寫入）${t.rewrites} 次`] : []),
    ...(mode === 'chat' || t.estimates ? chatPrices(t) :
      t.priced && t.cost !== undefined ? [`改用 Claude API 約 US$${t.cost.toFixed(2)}（${t.priced} 則有 API 換算紀錄；訂閱方案不另外收費）`] : []),
    ...(estimate ? [`照 Claude API 牌價估計${estimate.replace(/^估計/, '')}`] : [])].join('\n');
}

/** a session file and the subagents it ran: [name, totals] per file, the session itself first */
export function sessionAndSubagents(file: string): Array<[string, Totals]> {
  const dir = join(file.replace(/\.jsonl$/, ''), 'subagents');
  const agents = existsSync(dir) ? readdirSync(dir).filter((f) => /^agent-.+\.jsonl$/.test(f)) : [];
  const name = (f: string) => { try { return JSON.parse(readFileSync(join(dir, f.replace(/\.jsonl$/, '.meta.json')), 'utf8')).description || f; } catch { return f; } };
  return [['（主對話）', sumSession(readFileSync(file, 'utf8'))] as [string, Totals],
    ...agents.map((f) => [name(f), sumSession(readFileSync(join(dir, f), 'utf8'))] as [string, Totals])];
}

export function formatLine(name: string, t: Totals): string {
  const total = t.input + t.cacheWrite + t.cacheRead + t.output;
  return `${name}：${(total / 1e6).toFixed(1)} M token、整段重寫 ${t.rewrites ?? 0} 次${t.usd !== undefined ? `、改用 Claude API ${amount(t.usd, t.unpriced)}` : ''}`;
}

/** the --subagents report: the warning when some replies were not priced, one line per conversation, then the sum (replies of
 *  models outside PRICES are left out and counted) */
export function formatSubagents(all: Array<[string, Totals]>): string {
  const usd = all.reduce((s, [, t]) => s + (t.usd ?? 0), 0), unpriced = all.reduce((s, [, t]) => s + (t.unpriced ?? 0), 0);
  const models = [...new Set(all.flatMap(([, t]) => t.unknownModels ?? []))];
  return [...unpricedHead(unpriced, models), ...all.map(([k, t]) => formatLine(k, t)),
    `合計 ${all.length} 個對話，改用 Claude API ${amount(usd, unpriced)}`].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const usage = '用法：npm run tokens -- <專案名|home|--all>   或   npm run tokens -- --session|--subagents <對話紀錄.jsonl>';
  const a = parseArgsOrExit(process.argv.slice(2), { '--all': 'switch', '--session': 'value', '--subagents': 'value' }, usage, { maxWords: 1 }), [id] = a.words, projects = join(import.meta.dirname, '..', 'projects');
  // one thing to count: a project (or home), or one conversation file
  if ([id !== undefined, a.has('--all'), a.has('--session'), a.has('--subagents')].filter(Boolean).length !== 1) { console.error(usage); process.exit(2); }
  if (a.has('--all') || id !== undefined) {
    try { console.log(chatReport(projects, id ?? '--all')); }
    catch (e) { console.error((e as Error).message); process.exit(1); }
    process.exit(0);
  }
  const file = a.get('--session') ?? a.get('--subagents');
  if (!file) { console.error(usage); process.exit(2); }
  if (!existsSync(file)) { console.error(`找不到 ${file}`); process.exit(1); }
  if (a.has('--subagents')) { console.log(formatSubagents(sessionAndSubagents(file))); process.exit(0); }
  console.log(formatTotals(sumSession(readFileSync(file, 'utf8'))));
}
