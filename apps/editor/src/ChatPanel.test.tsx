// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { ChatPanel } from './ChatPanel.tsx';
import { ChatSession } from './chat.ts';
import { setLang } from './i18n/lang.ts';
import { DICTS, t } from './i18n/index.ts';

afterEach(() => { localStorage.clear(); setLang('zh'); localStorage.clear(); });

function session(over: any = {}) {
  const sent: string[] = [];
  const s: any = { state: { messages: [], running: false, partial: null, error: '', ...over }, subscribe: () => () => {}, send: async (t: string) => { sent.push(t); }, stop: async () => { sent.push('STOP'); }, sent };
  return s;
}

test('Enter sends, Shift+Enter and IME composition do not (Safari: the Enter that picks the word comes with keyCode 229); the hint shows on an empty chat; running shows stop', async () => {
  const root = document.createElement('div'), s = session();
  await act(() => render(<ChatPanel session={s} hint="例如：…" />, root));
  expect(root.textContent).toContain('例如：…');
  const ta = root.querySelector<HTMLTextAreaElement>('[data-chat-input]')!;
  await act(() => { ta.value = '剪短'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })); });
  await act(() => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true } as any)); });
  await act(() => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })); });
  expect(s.sent).toEqual([]);
  await act(() => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(s.sent).toEqual(['剪短']);
  const r = session({ running: true, partial: { text: '回覆中', tools: [{ kind: 'run', label: '執行：x', detail: 'x' }] } });
  await act(() => render(<ChatPanel session={r} />, root));
  expect(root.textContent).toContain('回覆中');
  expect(root.textContent).toContain('執行：x');
  await act(() => { root.querySelector<HTMLElement>('[data-chat-stop]')!.click(); });
  expect(r.sent).toEqual(['STOP']);
});

test('a finished reply folds its steps into one line that opens; a running reply shows the current step', async () => {
  const root = document.createElement('div');
  const tools = [{ kind: 'run', label: '執行：a', detail: 'a' }, { kind: 'denied', label: '已拒絕：b', detail: 'b' }, { kind: 'read', label: '讀取：c.png', detail: 'c' }];
  const s = session({ messages: [{ role: 'user', text: 'x', time: 't' }, { role: 'assistant', text: '好', time: 't', tools, status: 'done' }] });
  await act(() => render(<ChatPanel session={s} />, root));
  const fold = root.querySelector<HTMLElement>('[data-steps]')!;
  expect(fold.textContent).toContain('3 個步驟（1 個被拒絕）');
  expect(root.textContent).not.toContain('讀取：c.png');
  await act(() => { fold.click(); });
  expect(root.textContent).toContain('讀取：c.png');
});

test('attached material shows as chips above the words and goes out with them; the welcome suggestions fill the box', async () => {
  const root = document.createElement('div'), s = session();
  let atts = [{ path: 'D:\\旅遊\\京都', name: '京都', kind: 'dir' }];
  const draw = () => render(<ChatPanel session={s} welcome={{ title: '今天想剪什麼？', suggestions: ['看看現在有哪些專案'] }}
    attachments={atts as any} onAttach={() => {}} onDetach={(i: number) => { atts = atts.filter((_, k) => k !== i); draw(); }} />, root);
  await act(() => draw());
  expect(root.textContent).toContain('今天想剪什麼？');
  expect(root.querySelector('[data-chip]')!.textContent).toContain('京都');
  await act(() => { (root.querySelector('[data-suggest]') as HTMLElement).click(); });
  expect(root.querySelector<HTMLTextAreaElement>('[data-chat-input]')!.value).toBe('看看現在有哪些專案');
  await act(() => { (root.querySelector('[data-chat-send]') as HTMLElement).click(); });
  expect(s.sent).toEqual(['看看現在有哪些專案\n\n素材：\n- D:\\旅遊\\京都']);
  expect(root.querySelector('[data-attach]')).not.toBeNull();
});

test('engine choice is shared by home and editor, persisted for new chats and locked during a turn', async () => {
  const root = document.createElement('div');
  const api: any = { chat: async () => ({ thread: { engine: 'codex', messages: [] }, running: null }) };
  const home = new ChatSession('home', api, 'home');
  await act(() => render(<ChatPanel session={home} welcome={{ title: 'Tellcut' }} />, root));
  const picker = () => root.querySelector<HTMLSelectElement>('[data-chat-engine]')!;
  expect(picker().value).toBe('codex');
  expect(picker().selectedOptions[0].textContent).toBe('GPT-6.3 Astra');
  await act(() => { picker().value = 'claude'; picker().dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { await home.load(); }); // a pending GET may describe the previous choice
  expect(home.state.engine).toBe('claude');
  const editor = new ChatSession('demo', api);
  await act(() => render(<ChatPanel session={editor} surface="editor" />, root));
  expect(picker().value).toBe('claude');
  await act(async () => { await editor.load(); });
  expect(picker().value).toBe('codex');
  await act(() => render(<ChatPanel session={session({ running: true })} surface="editor" />, root));
  expect(picker().disabled).toBe(true);
});

test('a reply shows tokens with exact details and flags missing costs and incomplete totals', async () => {
  const root = document.createElement('div');
  const s = session({ messages: [
    { role: 'user', text: '剪', time: 't' },
    { role: 'assistant', text: '好', time: 't', status: 'done', usage: { input: 30, cacheWrite: 2400, cacheRead: 9570, output: 300 } },
    { role: 'assistant', text: '停', time: 't', status: 'stopped' },
  ] });
  await act(() => render(<ChatPanel session={s} />, root));
  const u = [...root.querySelectorAll<HTMLElement>('[data-usage]')];
  expect(u.length).toBe(1);
  expect(u[0].textContent).toBe('Claude Code · ≈ 1.2 萬 token · 費用未知');
  expect(u[0].getAttribute('data-tip')).toBe('共 12,300 tokens\n新輸入 30、快取寫入 2,400、快取讀取 9,570、輸出 300');
  expect(root.querySelector('[data-thread-total]')!.textContent).toContain('另有 1 則無用量紀錄');
});

test('legacy replies and Codex share an API estimate with missing prices visible', async () => {
  const root = document.createElement('div');
  const s = session({ messages: [
    { role: 'user', text: '剪', time: 't' },
    { role: 'assistant', text: '舊', time: 't', status: 'done', usage: { input: 0, cacheWrite: 0, cacheRead: 10000, output: 0 } },
    { role: 'user', text: '再剪', time: 't' },
    { role: 'assistant', text: '好', time: 't', status: 'done', usage: { engine: 'codex', model: 'gpt-6.3-astra', input: 30, cacheWrite: 2400, cacheRead: 9570, output: 300, reasoning: 60, cost: 0.4567, costKind: 'estimated' } },
    { role: 'assistant', text: '好', time: 't', status: 'done', usage: { input: 0, cacheWrite: 0, cacheRead: 0, output: 100, cost: 0.004 } },
  ] });
  await act(() => render(<ChatPanel session={s} />, root));
  const u = [...root.querySelectorAll<HTMLElement>('[data-usage]:not([data-thread-total])')];
  expect(u.map((e) => e.textContent)).toEqual(['Claude Code · ≈ 1.0 萬 token · 費用未知', 'GPT-6.3 Astra · ≈ 1.2 萬 token · API 估算 US$0.46', 'Claude Code · ≈ 100 token · API 估算 US$0.004']);
  expect(u[1].getAttribute('data-tip')).toBe('gpt-6.3-astra\n共 12,300 tokens\n新輸入 30、快取寫入 2,400、快取讀取 9,570、輸出 300\n輸出已含 60 個推理 tokens\n金額依 API 單價估算，實際扣款以服務商帳單為準。');
  expect(u[0].getAttribute('data-tip')).not.toContain('US$');
  const total = root.querySelector('[data-thread-total]')!;
  expect(total.textContent).toBe('這串對話合計 ≈ 2.2 萬 token · API 估算 US$0.46（1 則費用未知）');
  expect(total.getAttribute('data-tip')).toContain('共 22,400 tokens');
  expect(total.getAttribute('data-tip')).toContain('Claude Code · ≈ 1.0 萬 token · API 估算 US$0.004');
  expect(total.getAttribute('data-tip')).toContain('GPT-6.3 Astra · ≈ 1.2 萬 token · API 估算 US$0.46');
});

const TRAVEL: any = { id: 'travel', order: 1, mine: false, color: '#2f8cff', name: { zh: '旅行精華', en: 'Travel Highlights' }, summary: { zh: 's' },
  fit: {}, facts: {}, styles: [{ id: 'map', name: { zh: '地圖' }, desc: { zh: 'd' } }, { id: 'chat', name: { zh: '聊天' }, desc: { zh: 'd' } }], poster: null, preview: null };

test('a preset tag sits with the attachments, can be removed, and lets an empty box send', async () => {
  const root = document.createElement('div'), calls: any[] = [];
  const s = session(); s.send = async (t: string, p: any) => { calls.push([t, p]); };
  let sent = 0, cleared = 0;
  await act(() => render(<ChatPanel session={s} preset={{ info: TRAVEL, styles: ['map', 'chat'] }} onClearPreset={() => cleared++} onSent={() => sent++} />, root));
  const tag = root.querySelector<HTMLElement>('[data-preset-tag]')!;
  expect(tag.textContent).toContain('旅行精華');
  expect(tag.textContent).toContain('2 種風格');
  const btn = root.querySelector<HTMLButtonElement>('[data-chat-send]')!;
  expect(btn.disabled).toBe(false);
  await act(() => { btn.click(); });
  expect(calls).toEqual([['', { id: 'travel', styles: ['map', 'chat'] }]]);
  expect(sent).toBe(1);
  await act(() => { tag.querySelector<HTMLElement>('.chip-x')!.click(); });
  expect(cleared).toBe(1);
  await act(() => render(<ChatPanel session={session()} />, root));
  expect(root.querySelector<HTMLButtonElement>('[data-chat-send]')!.disabled).toBe(true);
});

test("a preset's form: the tag counts the options set, and they go with the message", async () => {
  const root = document.createElement('div'), calls: any[] = [];
  const s = session(); s.send = async (t: string, p: any) => { calls.push([t, p]); };
  await act(() => render(<ChatPanel session={s} preset={{ info: TRAVEL, styles: [], fields: { ratio: '9:16', length: '45' } }} />, root));
  expect([...root.querySelectorAll('[data-preset-tag] small')].map((e) => e.textContent)).toEqual(['2 項設定']);
  await act(() => { root.querySelector<HTMLElement>('[data-chat-send]')!.click(); });
  expect(calls).toEqual([['', { id: 'travel', styles: [], fields: { ratio: '9:16', length: '45' } }]]);
  await act(() => render(<ChatPanel session={session()} preset={{ info: TRAVEL, styles: ['map'], fields: {} }} />, root));
  expect([...root.querySelectorAll('[data-preset-tag] small')].map((e) => e.textContent)).toEqual(['1 種風格']);
  await act(() => render(<ChatPanel session={session()} preset={{ info: TRAVEL, styles: ['map'], fields: { ratio: '1:1' } }} />, root));
  expect([...root.querySelectorAll('[data-preset-tag] small')].map((e) => e.textContent)).toEqual(['1 種風格', '1 項設定']);
});

test('a past message that used a preset shows its tag, not the prompt', async () => {
  const root = document.createElement('div');
  const s = session({ messages: [{ role: 'user', text: '京都', time: 't', preset: { id: 'travel', styles: [] } }, { role: 'user', text: 'x', time: 't', preset: { id: 'gone', styles: [] } }] });
  await act(() => render(<ChatPanel session={s} presetNames={{ travel: '旅行精華' }} />, root));
  const tags = [...root.querySelectorAll('[data-msg-preset]')].map((e) => e.textContent);
  expect(tags).toEqual(['旅行精華', 'gone']);
  expect(root.textContent).toContain('京都');
});

test("the server's own message shows in the page's language, not the English it told the agent", async () => {
  const root = document.createElement('div');
  const s = session({ messages: [{ role: 'user', text: '(Automatic message) The footage analysis is done', time: 't', auto: 'analysis' },
    { role: 'user', text: '(Automatic message) The footage analysis is over, but part of it did not finish: …', time: 't', auto: 'analysis-partial' }] });
  await act(() => render(<ChatPanel session={s} />, root));
  expect([...root.querySelectorAll('.msg.user')].map((e) => e.textContent)).toEqual([DICTS.zh['chat.autoAnalysis'], DICTS.zh['chat.autoAnalysisPartial']]);
});

test('the welcome takes what goes under the composer', async () => {
  const root = document.createElement('div');
  await act(() => render(<ChatPanel session={session()} welcome={{ title: 't', below: <div data-x /> }} />, root));
  const composer = root.querySelector('.composer')!, x = root.querySelector('[data-x]')!;
  expect(composer.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(root.querySelector('.suggest')).toBeNull();
});

test('on the editor surface labels are English and explanations follow the language', async () => {
  const messages = [{ role: 'user', text: 'x', time: 't' }, { role: 'assistant', text: 'ok', time: 't', status: 'done', tools: [{ kind: 'run', label: 'a', detail: 'a' }], usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1 } }];
  setLang('ja');
  for (const surface of ['editor', 'home'] as const) {
    const root = document.createElement('div');
    await act(() => render(<ChatPanel session={session({ messages })} surface={surface} onAttach={() => {}} />, root));
    expect(root.querySelector('[data-chat-send]')!.getAttribute('data-tip')).toBe(DICTS.ja['chat.send']);
    expect(root.querySelector('[data-attach]')!.getAttribute('aria-label')).toBe(DICTS.ja[surface === 'editor' ? 'chat.attachEditor' : 'chat.attach']);
    expect(root.querySelector('[data-chat-input]')!.getAttribute('placeholder')).toBe(DICTS.ja['chat.phReply']);
    expect(root.querySelector('[data-steps]')!.textContent).toContain(t('chat.steps', { n: 1 }));
    expect(root.querySelector('[data-steps]')!.textContent).toMatch(/[ぁ-ヿ]/);
  }
});

test('the status notes and the token line speak the language', async () => {
  setLang('en');
  const root = document.createElement('div');
  const s = session({ analyzing: 'a.mp4', messages: [{ role: 'assistant', text: 'x', time: 't', status: 'stopped' }, { role: 'assistant', text: 'y', time: 't', status: 'interrupted' },
    { role: 'assistant', text: 'z', time: 't', status: 'done', usage: { input: 30000, cacheWrite: 0, cacheRead: 0, output: 0 } }] });
  await act(() => render(<ChatPanel session={s} />, root));
  expect(root.textContent).not.toMatch(/[一-鿿]/);
  expect(root.textContent).toContain('≈ 30.0k token');
});

test('old threads without verb or notice still show their words', async () => {
  setLang('en');
  const root = document.createElement('div');
  const tools = [{ kind: 'run', label: '執行：old', detail: 'old' }, { kind: 'run', verb: 'run', arg: 'ls', label: '執行：ls', detail: 'ls' }];
  const s = session({ messages: [
    { role: 'assistant', text: '這串對話已移到專案「Demo」（trip）：舊訊息', time: 't', status: 'done' },
    { role: 'assistant', text: '好', time: 't', tools, status: 'done' },
    { role: 'assistant', text: '搬家了', time: 't', status: 'done', notice: { kind: 'moved', project: 'trip', name: 'Demo', others: [] } }] });
  await act(() => render(<ChatPanel session={s} />, root));
  expect(root.textContent).toContain('這串對話已移到專案「Demo」（trip）：舊訊息');
  await act(() => { root.querySelector<HTMLElement>('[data-steps]')!.click(); });
  expect(root.textContent).toContain('執行：old');
  expect(root.textContent).toContain('Running: ls');
  expect(root.textContent).not.toContain('執行：ls');
  expect(root.textContent).not.toContain('搬家了');
  expect(root.textContent).toContain('moved to the project "Demo" (trip)');
  const r = session({ running: true, partial: { text: '', tools: [{ kind: 'read', verb: 'read', arg: 'a.png', label: '讀取：a.png', detail: '' }] } });
  await act(() => render(<ChatPanel session={r} />, root));
  expect(root.querySelector('.working')!.textContent).toBe('Reading: a.png');
  const a = session({ analysis: { running: [{ label: '03', step: 'proxy', mins: 1 }], queued: 0 }, analyzing: '03：代理檔（已 1 分鐘）' });
  await act(() => render(<ChatPanel session={a} />, root));
  expect(root.querySelector('[data-analyzing]')!.textContent).toContain('03: proxy file (1 min so far)');
});

const ROWS = [
  { id: 'wikimedia', label: 'Wikimedia Commons', category: 'media', kinds: ['image'], data: true, unofficial: false, available: true },
  { id: 'pexels', label: 'Pexels', category: 'media', kinds: ['image'], data: false, unofficial: false, available: false, reason: 'key', keyEnv: 'PEXELS_API_KEY' },
  { id: 'freesound', label: 'Freesound', category: 'sound', kinds: ['audio'], data: false, unofficial: false, available: true },
  { id: 'pokeapi', label: 'PokeAPI', category: 'fandom', kinds: ['image'], data: true, unofficial: false, available: true },
  { id: 'steam', label: 'Steam', category: 'fandom', kinds: ['image', 'video'], data: true, unofficial: true, available: true },
];
/** a session that can show the API menu: the ticks it was asked to save, in order */
function picking(sources: string[] = []) {
  const s = session({ sources });
  s.picksSources = true;
  s.saved = [] as string[][];
  s.listSources = async () => ({ sources: ROWS });
  s.setSources = async (ids: string[]) => { s.saved.push(ids); s.state = { ...s.state, sources: ids }; };
  return s;
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

test('the API button opens the menu in groups; a tick takes effect at once; one that cannot be used is greyed out with its reason', async () => {
  const root = document.createElement('div'), s = picking(['freesound']);
  document.body.append(root);
  await act(() => render(<ChatPanel session={s} onAttach={() => {}} />, root));
  await flush();
  const btn = root.querySelector<HTMLElement>('[data-api]')!;
  // right of ＋, with the count of what is ticked
  expect(btn.previousElementSibling!.hasAttribute('data-attach')).toBe(true);
  expect(btn.textContent).toBe('API1');
  expect(root.querySelector('[data-api-picker]')).toBeNull();
  await act(() => { btn.click(); });
  const pop = root.querySelector('[data-api-picker]')!;
  expect([...pop.querySelectorAll('[data-api-group]')].map((g) => g.getAttribute('data-api-group'))).toEqual(['media', 'sound', 'fandom']);
  expect(pop.querySelector('[data-api-group="media"] h6')!.textContent).toBe('圖片／影片0/1');
  // one pill per source: its name, a tick when on; what it gives in its tip
  const pill = (id: string) => pop.querySelector<HTMLElement>(`[data-source="${id}"]`)!;
  expect(pill('wikimedia').textContent).toBe('Wikimedia');
  expect(pill('freesound').classList.contains('on')).toBe(true);
  expect(pill('steam').getAttribute('data-tip')).toBe('遊戲介紹、截圖、預告片、同時在線排行\n圖・影片・資料・非官方');
  expect(pill('pexels').classList.contains('off')).toBe(true);
  expect(pill('pexels').textContent).toBe('Pexels缺 key');
  expect(pill('pexels').getAttribute('data-tip')).toContain('PEXELS_API_KEY');
  expect(pill('pexels').querySelector('input')!.disabled).toBe(true);
  await act(() => { pill('pokeapi').querySelector('input')!.click(); });
  expect(s.saved).toEqual([['freesound', 'pokeapi']]);
  await act(() => { pop.querySelector<HTMLElement>('[data-api-clear]')!.click(); });
  expect(s.saved.at(-1)).toEqual([]);
  root.remove();
});

test('nothing is added above the words when sources are ticked (the welcome would jump): the button counts them and names them in its tip', async () => {
  const root = document.createElement('div'), s = picking(['wikimedia', 'freesound', 'pokeapi']);
  document.body.append(root);
  await act(() => render(<ChatPanel session={s} />, root));
  await flush();
  expect(root.querySelector('.chips')).toBeNull();
  const btn = root.querySelector<HTMLElement>('[data-api]')!;
  expect(btn.textContent).toBe('API3');
  expect(btn.getAttribute('data-tip')).toBe('這次對話勾的 API：點一下修改\nWikimedia、Freesound、寶可夢');
  await act(() => { btn.click(); });
  // two quick clicks both count: each toggles against the latest list
  const pop = root.querySelector('[data-api-picker]')!;
  pop.querySelector<HTMLInputElement>('[data-source="steam"] input')!.click();
  pop.querySelector<HTMLInputElement>('[data-source="wikimedia"] input')!.click();
  await flush();
  expect(s.saved).toEqual([['wikimedia', 'freesound', 'pokeapi', 'steam'], ['freesound', 'pokeapi', 'steam']]);
  // Esc closes it
  await act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(root.querySelector('[data-api-picker]')).toBeNull();
  root.remove();
});

test('the menu asks for the list again each time it opens: a key added meanwhile counts without reloading the page', async () => {
  const root = document.createElement('div'), s = picking();
  let calls = 0, rows: any[] = ROWS;
  s.listSources = async () => { calls++; return { sources: rows }; };
  document.body.append(root);
  await act(() => render(<ChatPanel session={s} />, root));
  await flush();
  const btn = root.querySelector<HTMLElement>('[data-api]')!;
  await act(() => { btn.click(); });
  await flush();
  expect(root.querySelector('[data-source="pexels"]')!.classList.contains('off')).toBe(true);
  await act(() => { btn.click(); });
  rows = ROWS.map((x) => (x.id === 'pexels' ? { ...x, available: true, reason: undefined } : x));
  await act(() => { btn.click(); });
  await flush();
  expect(root.querySelector('[data-source="pexels"]')!.classList.contains('off')).toBe(false);
  expect(calls).toBe(3);   // the panel showing, then each opening
  root.remove();
});

test('a source that only lacks its key opens a key box: a refused key says so, a kept one reloads the list and is ticked', async () => {
  const root = document.createElement('div'), s = picking(['wikimedia']);
  let rows: any[] = ROWS.map((x) => (x.id === 'pexels' ? { ...x, keyUrl: 'https://pexels.example/api' } : x)), lists = 0;
  const tries: Array<[string, string]> = [];
  s.listSources = async () => { lists++; return { sources: rows }; };
  s.takesKeys = true;
  s.saveSourceKey = async (id: string, key: string) => {
    tries.push([id, key]);
    if (key === 'bad') throw Object.assign(new Error('key 不對'), { code: 'source.keyRefused', params: { detail: 'HTTP 401' } });
    rows = rows.map((x) => (x.id === id ? { ...x, available: true, reason: undefined, keyUrl: undefined } : x));
    return { ok: true, tried: false, detail: '連不上' };
  };
  document.body.append(root);
  await act(() => render(<ChatPanel session={s} />, root));
  await flush();
  await act(() => { root.querySelector<HTMLElement>('[data-api]')!.click(); });
  await flush();
  const pop = root.querySelector('[data-api-picker]')!;
  expect(pop.querySelector('[data-key-box]')).toBeNull();
  // a source switched off or broken opens nothing; one without its key does. Its pill is a button, so Tab reaches it and Enter or
  // Space opens it, and it says whether its box is open
  const keyPill = pop.querySelector<HTMLButtonElement>('[data-source="pexels"]')!;
  expect([keyPill.tagName, keyPill.type, keyPill.disabled, keyPill.getAttribute('aria-expanded')]).toEqual(['BUTTON', 'button', false, 'false']);
  await act(() => { keyPill.click(); });
  expect(pop.querySelector('[data-source="pexels"]')!.getAttribute('aria-expanded')).toBe('true');
  const box = pop.querySelector<HTMLElement>('[data-key-box="pexels"]')!;
  expect(box.closest('[data-api-group]')!.getAttribute('data-api-group')).toBe('media');
  expect(box.querySelector('a[data-key-get]')!.getAttribute('href')).toBe('https://pexels.example/api');
  const input = box.querySelector<HTMLInputElement>('[data-key-input]')!;
  expect(input.type).toBe('password');
  expect(box.querySelector<HTMLButtonElement>('[data-key-save]')!.disabled).toBe(true);
  await act(() => { input.value = 'bad'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => { box.querySelector<HTMLElement>('[data-key-save]')!.click(); });
  await flush();
  expect(box.querySelector('[data-key-error]')!.textContent).toBe(t('err.source.keyRefused', { detail: 'HTTP 401' }));
  expect(s.saved).toEqual([]);
  await act(() => { input.value = ' good '; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await flush();
  await flush();
  expect(tries).toEqual([['pexels', 'bad'], ['pexels', 'good']]);
  // kept: the box goes, the list comes again, the source can be used and is ticked; the source could not be reached, so a note says
  // the key was not tried
  expect(pop.querySelector('[data-key-box]')).toBeNull();
  expect(lists).toBe(3);
  expect(pop.querySelector('[data-source="pexels"]')!.classList.contains('off')).toBe(false);
  expect(s.saved).toEqual([['wikimedia', 'pexels']]);
  expect(pop.querySelector('[data-key-note]')!.textContent).toBe(t('api.key.untried', { name: 'Pexels' }));
  root.remove();
});

test('without a key route the pill for a missing key stays a plain greyed-out pill', async () => {
  const root = document.createElement('div'), s = picking();
  document.body.append(root);
  await act(() => render(<ChatPanel session={s} />, root));
  await flush();
  await act(() => { root.querySelector<HTMLElement>('[data-api]')!.click(); });
  const pill = root.querySelector<HTMLElement>('[data-source="pexels"]')!;
  expect(pill.classList.contains('keyable')).toBe(false);
  await act(() => { pill.click(); });
  expect(root.querySelector('[data-key-box]')).toBeNull();
  root.remove();
});

test('a click outside closes the menu; the editor\'s opens upward with English labels; a page without the sources API shows no button', async () => {
  const root = document.createElement('div'), s = picking();
  document.body.append(root);
  await act(() => render(<ChatPanel session={s} surface="editor" />, root));
  await flush();
  await act(() => { root.querySelector<HTMLElement>('[data-api]')!.click(); });
  const pop = root.querySelector('[data-api-picker]')!;
  expect(pop.classList.contains('up')).toBe(true);
  expect(pop.querySelector('.pop-head b')!.textContent).toBe('APIs to use');
  expect(pop.querySelector('[data-source="pokeapi"] .nm')!.textContent).toBe('Pokémon');
  await act(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
  expect(root.querySelector('[data-api-picker]')).toBeNull();
  await act(() => render(<ChatPanel session={session()} />, root));
  expect(root.querySelector('[data-api]')).toBeNull();
  root.remove();
});

test('words the server refused come back into the box', async () => {
  const root = document.createElement('div'), s = session({ unsent: '把開頭剪短', error: '還在回覆中' });
  s.takeUnsent = () => { const x = s.state.unsent; s.state.unsent = undefined; return x; };
  await act(() => render(<ChatPanel session={s} />, root));
  expect(root.querySelector<HTMLTextAreaElement>('[data-chat-input]')!.value).toBe('把開頭剪短');
});

test('a failed reply and a recovered one are worded in the page language from their codes', async () => {
  setLang('en');
  const root = document.createElement('div');
  const s = session({ messages: [{ role: 'user', text: 'x', time: 't' },
    { role: 'assistant', text: '', time: 't', status: 'error', error: '對話紀錄寫不進去：EBUSY', code: 'chat.saveFailed', detail: 'EBUSY' },
    { role: 'assistant', text: '好了\n\n（這段回覆是在 Tellcut 伺服器重新啟動時完成的，從 Agent 的紀錄補回。）', time: 't', status: 'done', notice: { kind: 'recovered' } }] });
  await act(() => render(<ChatPanel session={s} />, root));
  const err = root.querySelector('.note.err')!.textContent!;
  expect(err).toContain('EBUSY');
  expect(err).not.toContain('寫不進去');
  expect(root.textContent).toContain(DICTS.en['chat.recovered']);
  expect(root.textContent).not.toContain('伺服器重新啟動');
});

test('sending follows the reply again: a list scrolled away from the bottom (or pushed up by a box grown with the words) jumps to the end', async () => {
  const root = document.createElement('div'), s = session({ messages: [{ role: 'assistant', text: 'a long reply', time: 't', status: 'done' }] });
  await act(() => render(<ChatPanel session={s} />, root));
  const list = root.querySelector<HTMLDivElement>('.msgs')!;
  Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 1000 });
  Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 300 });
  // the reader scrolls up to 400 px above the bottom
  await act(() => { list.scrollTop = 700; list.dispatchEvent(new Event('scroll')); });
  await act(() => { list.scrollTop = 300; list.dispatchEvent(new Event('scroll')); });
  const ta = root.querySelector<HTMLTextAreaElement>('[data-chat-input]')!;
  await act(() => { ta.value = 'make the first cut'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(list.scrollTop).toBe(300);
  await act(() => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(s.sent).toEqual(['make the first cut']);
  expect(list.scrollTop).toBe(1000);
});

test('a list at its bottom keeps following when the reply grows under it: only scrolling up stops it', async () => {
  const root = document.createElement('div'), s = session({ messages: [{ role: 'assistant', text: 'a reply', time: 't', status: 'done' }] });
  await act(() => render(<ChatPanel session={s} />, root));
  const list = root.querySelector<HTMLDivElement>('.msgs')!;
  let height = 1000;
  Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 300 });
  await act(() => { list.scrollTop = 700; list.dispatchEvent(new Event('scroll')); });
  // the reply grows by 500 px before the scroll event of the last pin arrives: still the reader's bottom, not a scroll up
  height = 1500;
  await act(() => { list.dispatchEvent(new Event('scroll')); });
  s.state = { ...s.state, messages: [...s.state.messages, { role: 'assistant', text: 'more', time: 't', status: 'done' }] };
  await act(() => render(<ChatPanel session={s} />, root));
  expect(list.scrollTop).toBe(1500);
  // a scroll up stops following
  await act(() => { list.scrollTop = 900; list.dispatchEvent(new Event('scroll')); });
  height = 1800;
  s.state = { ...s.state, messages: [...s.state.messages, { role: 'assistant', text: 'again', time: 't', status: 'done' }] };
  await act(() => render(<ChatPanel session={s} />, root));
  expect(list.scrollTop).toBe(900);
});
