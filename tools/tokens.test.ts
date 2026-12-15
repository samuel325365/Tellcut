import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatReport, formatLine, formatSubagents, formatTotals, sessionAndSubagents, sumChat, sumSession, type Totals } from './tokens.ts';

/** one model message of a session file: input 0, `w` cache writes (`w1` of them 1-hour), `r` cache reads, 1000 output */
const m = (id: string, w: number, w1: number, r: number, model = 'claude-opus-5-5') => JSON.stringify({ type: 'assistant', message: { id, model,
  usage: { input_tokens: 0, cache_creation_input_tokens: w, cache_creation: { ephemeral_1h_input_tokens: w1, ephemeral_5m_input_tokens: w - w1 }, cache_read_input_tokens: r, output_tokens: 1000 } } });
const synthetic = (id: string) => JSON.stringify({ type: 'assistant', message: { id, model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } });

test('a chat thread: replies with usage are added up; replies without it are counted apart', () => {
  const t = sumChat({ messages: [
    { role: 'user', text: 'a' },
    { role: 'assistant', text: 'b', usage: { input: 1, cacheWrite: 10, cacheRead: 100, output: 1000 } },
    { role: 'assistant', text: 'c', status: 'stopped' },
    { role: 'assistant', text: 'd', usage: { input: 2, cacheWrite: 20, cacheRead: 200, output: 2000, cost: 0.42 } },
  ] });
  expect(t).toEqual({ replies: 3, measured: 2, input: 3, cacheWrite: 30, cacheRead: 300, output: 3000, cost: 0.42, priced: 1 });
  expect(formatTotals(t)).toContain('改用 Claude API 約 US$0.42（1 則有 API 換算紀錄；訂閱方案不另外收費）');
});

function chatFixture() {
  const root = mkdtempSync(join(tmpdir(), 'usage-'));
  const save = (id: string, sessionId: string, messages: unknown[]) => {
    const dir = id.startsWith('home-') ? join(root, '_home') : join(root, id, '.history/chat');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id.startsWith('home-') ? id + '.json' : 'chat.json'), JSON.stringify({ sessionId, engine: 'codex', messages }));
  };
  const usage = { input: 100, cacheWrite: 0, cacheRead: 900, output: 500 };
  const codex = { role: 'assistant', time: 't1', usage: { ...usage, engine: 'codex', model: 'gpt-6.3-astra', reasoning: 400, cost: 0.003456, costKind: 'estimated' } };
  return { root, save, usage, codex };
}

test('the all-chats report counts moved turns once, itemizes prices and separates legacy replies from Codex', () => {
  const { root, save, usage, codex } = chatFixture();
  save('film', 's1', [codex, { role: 'assistant', usage: { ...usage, cost: 0.1 } }]);
  save('home-000001', 's1', [codex]); // a handover in progress
  save('home-000002', 's2', [{ role: 'assistant', notice: { kind: 'moved' } }]);
  save('home-000003', 's3', [{ role: 'user' }, { role: 'assistant', engine: 'codex', status: 'interrupted' }]);
  save('other', 's4', [{ role: 'assistant', usage: { ...usage, engine: 'codex', model: 'untabled' } }]);
  save('_scratch', 's5', [codex]);
  const report = chatReport(root, '--all');
  expect(report).toContain('回覆 4 則（3 則有用量紀錄）');
  expect(report).toMatch(/合計 +4,500/);
  expect(report).toContain('輸出已包含 400 個推理 tokens');
  expect(report).toContain('US$0.103456（2/4 則已計價）');
  expect(report).toContain('依費率估算 1 則，共 US$0.003456');
  expect(report).toContain('引擎回報 1 則，共 US$0.10');
  expect(report).toContain('1 則有用量但未計價，1 則沒有用量紀錄');
  expect(report).toMatch(/Codex · gpt-6\.3-astra +1\/1 .*1,500 tokens/);
  expect(report).toMatch(/Claude Code · 模型未記錄 +1\/1 .*1,500 tokens/);
  expect(report).toMatch(/film +2\/2 .*3,000 tokens/);
  expect(report).toMatch(/首頁 +0\/1 .*無可用價格/);
  expect(report).not.toContain('_scratch');
  expect(chatReport(root, 'home')).toContain('回覆 2 則（1 則有用量紀錄）');
  expect(chatReport(root, 'film')).not.toContain('untabled');
});

test('auto-only projects, repairs and later project chat are counted once per source', () => {
  const { root, save, codex, usage } = chatFixture();
  const auto = join(root, 'film', 'auto');
  mkdirSync(auto, { recursive: true });
  const ledger = JSON.stringify({ messages: [
    { ...codex, time: 1, engine: 'codex' },
    { role: 'assistant', time: 2, engine: 'codex', usage: { ...usage, model: 'gpt-6.1-terra', costKind: 'estimated', cost: 0.002 } },
    { role: 'assistant', time: 3, engine: 'codex' },
  ] });
  writeFileSync(join(auto, 'usage.json'), ledger);
  writeFileSync(join(auto, 'report.json'), ledger);
  const only = chatReport(root, 'film');
  expect(only).toMatch(/自動剪輯（auto） +2\/3 .*3,000 tokens +US\$0.005456/);
  expect(only).toContain('1 則沒有用量紀錄');
  expect(only).toMatch(/Codex · gpt-6\.1-terra +1\/1 .*1,500 tokens/);
  expect(only).not.toContain('聊天');
  save('film', 's1', [codex]);
  save('home-000001', 's1', [codex]); // still moving to film
  for (const target of ['film', '--all']) {
    const report = chatReport(root, target);
    expect(report).toMatch(/合計 +4,500/);
    expect(report).toContain('US$0.008912（3/4 則已計價）');
    expect(report).toMatch(/聊天 +1\/1 .*1,500 tokens/);
    expect(report).toMatch(/自動剪輯（auto） +2\/3 .*3,000 tokens/);
    if (target === '--all') expect(report).toMatch(/film +3\/4 .*4,500 tokens/);
  }
  expect(chatReport(root, 'home')).not.toContain('自動剪輯');
});

test('a damaged auto ledger does not hide valid chat or silently reduce the total', () => {
  const { root, save, codex } = chatFixture();
  const auto = join(root, 'film', 'auto');
  mkdirSync(auto, { recursive: true });
  writeFileSync(join(auto, 'usage.json'), '{}');
  expect(() => chatReport(root, 'film')).toThrow('無法讀取 film/auto/usage.json');
  save('film', 's1', [codex]);
  for (const target of ['film', '--all']) {
    const report = chatReport(root, target);
    expect(report).toContain('略過 1 份無法讀取的紀錄（film/auto/usage.json）');
    expect(report).toMatch(/合計 +1,500/);
  }
});

test('unknown costs, damaged files, invalid token counts and an empty archive cannot look like free use', () => {
  const { root, save, usage } = chatFixture();
  expect(chatReport(root, '--all')).toContain('沒有已儲存的回覆');
  save('trip', 's1', [
    { role: 'assistant', usage: { ...usage, engine: 'codex', model: 'unknown' } },
    { role: 'assistant', usage: { ...usage, input: -1, cost: 0.2 } },
  ]);
  mkdirSync(join(root, '_home'));
  writeFileSync(join(root, '_home', 'chat.json'), '{');
  const report = chatReport(root, '--all');
  expect(report).toContain('略過 1 份無法讀取的紀錄');
  expect(report).toContain('1 則有用量但未計價，1 則沒有用量紀錄');
  expect(report).not.toContain('US$');
  expect(report).not.toContain('Claude API');
  expect(() => chatReport(root, 'missing')).toThrow('找不到');
  expect(() => chatReport(root, '../trip')).toThrow('專案名稱不正確');
});

test('the all-chats switch cannot be combined with a project or a raw session', () => {
  for (const args of [['--all', 'home'], ['--all', '--session', 'missing.jsonl']]) {
    const p = spawnSync(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'tokens.ts'), ...args], { encoding: 'utf8' });
    expect(p.status).toBe(2);
    expect(p.stderr).toContain('--all');
  }
}, 30_000);

test('a Claude Code session file: one count per model message (its streamed lines repeat the usage), bad lines skipped', () => {
  const u = (o: number) => ({ input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: o });
  const lines = [
    JSON.stringify({ type: 'user', message: { content: 'hi' } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm1', usage: u(5) } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm1', usage: u(9) } }),
    '{ broken',
    JSON.stringify({ type: 'assistant', message: { id: 'm2', usage: u(1) } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm3' } }),
  ].join('\n');
  expect(sumSession(lines)).toMatchObject({ replies: 3, measured: 2, input: 2, cacheWrite: 4, cacheRead: 6, output: 10 });
});

test('a session file: 1-hour and 5-minute cache writes apart, rewrites, the list-price estimate', () => {
  const t = sumSession([synthetic('s0'),   // Claude Code's note first: the next reply is still the first one (its write is the prompt)
    m('a', 50_000, 0, 10_000), m('b', 2_000, 0, 60_000), synthetic('s1'),
    m('c', 60_000, 0, 10_000),   // the prefix was lost: read 10k after a 62k context, the rest written again
    m('d', 1_000, 1_000, 70_000),
    m('e', 80_000, 0, 71_000)].join('\n'));   // one turn reading many images: a big write but the prefix was read back whole
  expect(t).toMatchObject({ cacheWrite: 193_000, cacheWrite1h: 1_000, rewrites: 1, unpriced: 0 });
  // writes 192k × $5 + 1k × $8, reads 221k × $0.20, output 5k × $20 (per million)
  expect(t.usd).toBeCloseTo(0.96 + 0.008 + 0.0442 + 0.1, 6);
  expect(formatTotals(t)).toContain('整段重寫（快取過期後整段對話重新寫入）1 次');
  expect(formatTotals(t)).not.toContain('價格表以外');
});

test('a session file: Haiku 5.5 priced by prompt length; a model outside the table leaves only its own replies out', () => {
  // short prompt: 50k reads × $0.01 + 1k output × $0.50; over 100k: 150k reads × $0.05 + 1k output × $2.50
  expect(sumSession(m('h1', 0, 0, 50_000, 'claude-haiku-5-5')).usd).toBeCloseTo(0.0005 + 0.0005, 9);
  expect(sumSession(m('h2', 0, 0, 150_000, 'claude-haiku-5-5')).usd).toBeCloseTo(0.0075 + 0.0025, 9);
  // Sonnet 5.5 reads at $0.20 (0.1× input; it was priced at $0.10, Sonnet subagents read half their cost); Fable 5 at $1
  expect(sumSession(m('s', 0, 0, 1_000_000, 'claude-sonnet-5-5')).usd).toBeCloseTo(0.2 + 0.01, 9);
  expect(sumSession(m('f', 0, 0, 1_000_000, 'claude-fable-5')).usd).toBeCloseTo(1 + 0.05, 9);
  // fast mode (Opus 5.5, Opus 5) costs twice the list price
  const fast = JSON.parse(m('x', 0, 0, 1_000_000));
  fast.message.usage.speed = 'fast';
  expect(sumSession(JSON.stringify(fast)).usd).toBeCloseTo(2 * (0.2 + 0.02), 9);
  // Fable 5.2: cache reads $0.20, output $40
  expect(sumSession(m('g', 0, 0, 1_000_000, 'claude-fable-5-2')).usd).toBeCloseTo(0.2 + 0.04, 9);
  // a dated id is priced as its model: Haiku 4.5 reads $0.10, output $5
  expect(sumSession(m('d', 0, 0, 1_000_000, 'claude-haiku-4-5-20251001')).usd).toBeCloseTo(0.1 + 0.005, 9);
  const t = sumSession([m('a', 0, 0, 1_000_000), m('b', 0, 0, 1_000_000, 'some-other-model'), m('c', 0, 0, 1_000_000, 'some-other-model')].join('\n'));
  expect(t).toMatchObject({ unpriced: 2, unknownModels: ['some-other-model'] });
  expect(t.usd).toBeCloseTo(0.2 + 0.02, 9);   // the Opus reply alone
  // the warning comes first, and the sum says it is too low rather than passing for the whole
  expect(formatTotals(t).split('\n')[0]).toBe('注意：有 2 則用了價格表以外的模型（some-other-model），沒有計價，下面的金額偏低');
  expect(formatTotals(t)).toContain('照 Claude API 牌價估計至少 US$0.22（有 2 則沒計價，金額偏低）');
  // nothing priced at all: no US$0.00
  const none = formatTotals(sumSession(m('q', 0, 0, 1_000_000, 'some-other-model')));
  expect(none).toContain('照 Claude API 牌價估計不出來（有 1 則沒計價）');
  expect(none).not.toContain('US$0.00');
});

test('the report: totals and the share each part has', () => {
  const s = formatTotals({ replies: 3, measured: 2, input: 3, cacheWrite: 30, cacheRead: 300, output: 3000 });
  expect(s).toContain('回覆 3 則（2 則有用量紀錄）');
  expect(s).toMatch(/輸出 +3,000/);
  expect(s).toMatch(/合計 +3,333/);
});

test('the home page: every conversation of it (one per browser) added up', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { homeThreads } = await import('./tokens.ts');
  const dir = mkdtempSync(join(tmpdir(), 'tok-')), home = join(dir, '_home');
  mkdirSync(home);
  const reply = (input: number) => ({ role: 'assistant', text: 'x', usage: { input, cacheWrite: 0, cacheRead: 0, output: 1, cost: 0.5 } });
  writeFileSync(join(home, 'home-aaaaaaaa.json'), JSON.stringify({ messages: [reply(10)] }));
  writeFileSync(join(home, 'home-bbbbbbbb.json'), JSON.stringify({ messages: [reply(5), reply(1)] }));
  writeFileSync(join(home, 'notes.txt'), 'not a thread');
  const t = sumChat({ messages: homeThreads(dir).flatMap((x) => x.messages) });
  expect([t.replies, t.input, t.cost]).toEqual([3, 16, 1.5]);
});

/** a session file and its subagents in a temp dir: an Opus main conversation, a described Haiku Explore agent, an agent without meta */
function sessionFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tok-')), file = join(dir, 'sess.jsonl'), sub = join(dir, 'sess', 'subagents');
  mkdirSync(sub, { recursive: true });
  writeFileSync(file, [m('a', 50_000, 0, 10_000), m('b', 60_000, 0, 10_000)].join('\n'));   // b lost the 60k prefix: one rewrite
  writeFileSync(join(sub, 'agent-a1.jsonl'), m('x', 0, 0, 50_000, 'claude-haiku-5-5'));
  writeFileSync(join(sub, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Find the renderer' }));
  writeFileSync(join(sub, 'agent-b2.jsonl'), [m('y', 0, 0, 1_000_000), m('z', 0, 0, 0, 'mystery-model')].join('\n'));
  writeFileSync(join(sub, 'notes.jsonl'), m('n', 0, 0, 1));   // not an agent file
  return file;
}

test('a session and its subagents: one entry per file, named by the meta description or the file name', () => {
  const all = sessionAndSubagents(sessionFixture());
  expect(all.map(([k]) => k).sort()).toEqual(['agent-b2.jsonl', 'Find the renderer', '（主對話）'].sort());
  expect(all[0][0]).toBe('（主對話）');
  expect(all[0][1]).toMatchObject({ replies: 2, rewrites: 1 });
  expect(Object.fromEntries(all)['Find the renderer'].usd).toBeCloseTo(0.001, 9);   // a Haiku agent no longer drops out
});

test('one line per conversation, and the sum that leaves out only the unpriced replies', () => {
  const t: Totals = { replies: 2, measured: 2, input: 0, cacheWrite: 1_000_000, cacheRead: 2_400_000, output: 100_000, rewrites: 3, usd: 12.345, unpriced: 0 };
  expect(formatLine('review', t)).toBe('review：3.5 M token、整段重寫 3 次、改用 Claude API 約 US$12.35');
  expect(formatLine('chat', { replies: 1, measured: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 })).toBe('chat：0.0 M token、整段重寫 0 次');
  expect(formatLine('x', { ...t, unpriced: 1, unknownModels: ['m9'] })).toContain('、改用 Claude API 至少 US$12.35（有 1 則沒計價，金額偏低）');
  expect(formatLine('x', { ...t, usd: 0, unpriced: 1, unknownModels: ['m9'] })).toContain('、改用 Claude API 估計不出來（有 1 則沒計價）');
  const s = formatSubagents(sessionAndSubagents(sessionFixture())).split('\n');
  expect(s).toHaveLength(5);
  expect(s[0]).toBe('注意：有 1 則用了價格表以外的模型（mystery-model），沒有計價，下面的金額偏低');
  // main: writes 110k × $5, reads 20k × $0.20, output 2k × $20 = 0.594; Haiku agent 0.001; agent b2 Opus 0.22, mystery left out
  expect(s[4]).toBe('合計 3 個對話，改用 Claude API 至少 US$0.82（有 1 則沒計價，金額偏低）');
});

test('the --subagents command prints the same report; a missing file is an error', () => {
  const cli = join(import.meta.dirname, 'tokens.ts'), file = sessionFixture();
  const out = execFileSync(process.execPath, ['--import', 'tsx', cli, '--subagents', file], { encoding: 'utf8' });
  expect(out.trim()).toBe(formatSubagents(sessionAndSubagents(file)));
  const r = spawnSync(process.execPath, ['--import', 'tsx', cli, '--subagents', join(tmpdir(), 'no-such-session.jsonl')], { encoding: 'utf8' });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain('找不到');
}, 30_000);
