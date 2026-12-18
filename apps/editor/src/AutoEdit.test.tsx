// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { vi } from 'vitest';
import { autoApi, type AutoEvent } from './api.ts';
import { AutoEdit } from './AutoEdit.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { setLang } from './i18n/lang.ts';
import type { ChatSession } from './chat.ts';

const root = document.createElement('div');
const source = 'trip';
const select = <T extends HTMLElement = HTMLButtonElement>(s: string) => document.querySelector<T>(s)!;
const click = async (s: string) => act(() => { select(s).click(); });
const setField = async (name: string, value: string) => act(() => {
  const el = select<HTMLInputElement>('[name=' + name + ']');
  el.value = value;
  for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
});
const open = () => click('[data-auto-open]');
const job = (phase: string): AutoEvent => ({ phase, project: 'new-trip' });
const ready = { enabled: true, running: false };
beforeEach(() => {
  document.body.append(root);
  setLang('zh');
  vi.spyOn(autoApi, 'status').mockResolvedValue(ready);
  vi.spyOn(autoApi, 'start').mockImplementation(async (_, __, on) => {
    on({ ...job('meter'), tokens: 2538, usd: 0.04 });
    on({ ...job('done'), warnings: ['確認停格'],story:[75,100,50,74] });
  });
  vi.spyOn(autoApi, 'stop').mockResolvedValue({ ok: true });
  vi.spyOn(autoApi, 'watch').mockResolvedValue();
});
afterEach(async () => {
  await act(() => render(null, root));
  root.remove();
  vi.restoreAllMocks();
  setLang('zh');
});

test('dialogue can use Sol while the default remains Astra',async()=>{
  await act(()=>render(<AutoEdit source={source} engine="codex" busy={false}/>,root));
  await open();
  expect(select<HTMLSelectElement>('[name=model]').value).toBe('gpt-6.3-astra');
  await setField('style','dialogue');
  await setField('model','gpt-6.2-sol');
  await click('[data-auto-start]');
  expect(autoApi.start).toHaveBeenCalledWith(source,expect.objectContaining({model:'gpt-6.2-sol',style:'dialogue'}),expect.any(Function),expect.any(AbortSignal));
});

test('only saved editor projects offer Auto, and opening it never sends a paid request or chat message', async () => {
  const send = vi.fn();
  const session = { state: { engine: 'claude', messages: [], running: false }, send, subscribe: () => () => {} } as unknown as ChatSession;
  await act(() => render(<ChatPanel session={session} projectId={source} />, root));
  expect(select('[data-auto-open]')).toBeNull();
  await act(() => render(<ChatPanel session={session} projectId={source} surface="editor" />, root));
  expect(autoApi.status).not.toHaveBeenCalled();
  const input = select<HTMLTextAreaElement>('[data-chat-input]');
  await act(() => { input.value = '草稿'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await open();
  expect(autoApi.start).not.toHaveBeenCalled();
  await setField('style', 'film');
  await setField('duration', '15');
  await setField('brief', '下午散步');
  await click('[data-auto-start]');
  expect(autoApi.start).toHaveBeenCalledWith(source, {
    mode: 'fresh', engine: 'claude', duration: 15, style: 'film', brief: '下午散步', budgetUsd: 1.5, tokenBudget: 100000, retries: 1,
  }, expect.any(Function), expect.any(AbortSignal));
  const result = select('[data-auto-phase=done]');
  expect(select('[data-auto-story]')?.textContent).toContain('74/100');
  expect(result.textContent).toContain('2,538 tokens');
  expect(result.textContent).toContain('US$0.04');
  expect(result.textContent).toContain('確認停格');
  expect(select('[data-auto-open-result]').getAttribute('href')).toBe('?id=new-trip');
  await click('[data-auto-close]');
  expect(input.value).toBe('草稿');
  expect(send).not.toHaveBeenCalled();
});

test('usage summary reads stored estimates without starting a job; layout needs no model', async () => {
  const usage=vi.spyOn(autoApi,'usage').mockResolvedValue({skipped:0,rows:[
    {month:'2026-12',project:'demo',stage:'plan',tokens:300,usd:0.3,estimated:0.3,calls:1,missing:0},
    {month:'2026-11',project:'abc',stage:'repair',tokens:400,usd:0.4,estimated:0.4,calls:1,missing:0}
  ]});
  await act(()=>render(<AutoEdit source={source} engine="codex" busy={false}/>,root));
  await open();
  const panel=select<HTMLDetailsElement>('.auto-cost');
  await act(async()=>{panel.open=true;panel.dispatchEvent(new Event('toggle'));await Promise.resolve();});
  expect(usage).toHaveBeenCalled();
  expect(panel.textContent).toContain('700 tokens');
  const filter=select<HTMLSelectElement>('.auto-cost select');
  await act(()=>{filter.value='2026-12';filter.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(panel.textContent).toContain('300 tokens');
  expect(autoApi.start).not.toHaveBeenCalled();
  await setField('mode','layout');
  expect(select('[name=engine]')).toBeNull();
  await click('[data-auto-start]');
  expect(autoApi.start).toHaveBeenCalledWith(source,expect.objectContaining({mode:'layout',retries:0}),expect.any(Function),expect.any(AbortSignal));
});

test('resume uses the existing project only after the user explicitly clicks',async()=>{
  vi.mocked(autoApi.status).mockResolvedValue({...ready,resumable:true});
  await act(()=>render(<AutoEdit source={source} engine="codex" busy={false}/>,root));
  await open();
  expect(autoApi.start).not.toHaveBeenCalled();
  await click('[data-auto-resume]');
  expect(autoApi.start).toHaveBeenCalledWith(source,expect.objectContaining({mode:'resume'}),expect.any(Function),expect.any(AbortSignal));
});

test('text fixes require a brief, respect edited budget and retries, and report a failed attempt', async () => {
  await act(() => render(<AutoEdit engine="codex" source={source} busy={false} />, root));
  await open();
  await setField('engine', 'claude');
  await setField('mode', 'fix');
  expect(select('[name=duration]')).toBeNull();
  await click('[data-auto-start]');
  expect(autoApi.start).not.toHaveBeenCalled();
  vi.mocked(autoApi.start).mockImplementation(async (_, __, on) => on({ ...job('failed'), code: 'budget', missing: 1 }));
  await setField('brief', '片尾改成週五見');
  await setField('retries', '0');
  await setField('budgetUsd', '0.5');
  await setField('tokenBudget', '30000');
  await click('[data-auto-start]');
  expect(vi.mocked(autoApi.start).mock.calls[0][1]).toMatchObject({ engine: 'claude', mode: 'fix', retries: 0, tokenBudget: 30000, budgetUsd: 0.5 });
  expect(select('[role=alert]').textContent).toContain('預算');
  expect(select('[role=alert]').textContent).not.toContain('US$0');
  expect(select('[data-auto-open-result]')).toBeNull();
});

test('reattach a running job without a new edit, close the dialog without cancelling, and stop only the target', async () => {
  vi.mocked(autoApi.status).mockResolvedValue({ enabled: true, running: true, event: job('render') });
  vi.mocked(autoApi.watch).mockImplementation((_, __, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve())));
  await act(() => render(<AutoEdit engine="codex" source={source} busy={false} />, root));
  await open();
  expect(select('[data-auto-phase=render]')).not.toBeNull();
  await click('[data-auto-close]');
  expect(autoApi.stop).not.toHaveBeenCalled();
  await open();
  expect(autoApi.watch).toHaveBeenCalledTimes(1);
  expect(autoApi.start).not.toHaveBeenCalled();
  await click('[data-auto-stop]');
  expect(autoApi.stop).toHaveBeenCalledWith('trip', 'new-trip');
});

test('a dropped POST stream reconnects by reading status, never by retrying a paid request', async () => {
  await act(() => render(<AutoEdit engine="codex" source={source} busy={false} />, root));
  await open();
  vi.mocked(autoApi.start).mockImplementation(async (_, __, on) => on(job('check')));
  await setField('mode', 'remake');
  await click('[data-auto-start]');
  expect(select('[data-auto-start]')).toBeNull();
  vi.mocked(autoApi.status).mockResolvedValue({ ...ready, event: job('done') });
  await click('[data-auto-reconnect]');
  expect(select('[data-auto-open-result]')).not.toBeNull();
  expect(autoApi.start).toHaveBeenCalledTimes(1);
});
