import { expect, test, vi } from 'vitest';
import { defaultModel, type ModelOptions, type ModelResult } from './model.ts';
import { edit, LocalFailure, preflight, totals, type Limit, type Receipt } from './plan.ts';

const limits: Limit = {
  engine: 'codex', model: defaultModel('codex'), repairModel: defaultModel('codex', true),
  budgetUsd: 1, tokenBudget: 30_000, retries: 1,
};
const request = { prompt: '用海浪轉場', schema: { type: 'object' } };
const response: ModelResult = {
  text: '{"title":"海邊"}', sessionId: 'first',
  usage: { input: 900, cacheRead: 400, cacheWrite: 20, output: 80, reasoning: 20, cost: 0.01076 },
  rawUsage: { input_tokens: 1320, output_tokens: 80 },
};

function fixture() {
  const saved: Receipt[][] = [];
  const phases: string[] = [];
  const invoke = vi.fn(async (_o: ModelOptions): Promise<ModelResult> => response);
  const apply = vi.fn(async (_plan: unknown) => 'ok');
  const options = {
    request, limits, invoke, apply,
    save: (messages: Receipt[]) => { saved.push([...messages]); },
    event: (phase: string) => { phases.push(phase); },
  };
  return { options, saved, phases, invoke, apply };
}

test('invalid reviews use one metered repair within the retry limit',async()=>{
  for(const retries of [0,1]){
    const {options,saved,invoke}=fixture();
    invoke.mockResolvedValueOnce(response).mockResolvedValueOnce({...response,text:'{}'})
      .mockResolvedValueOnce({...response,text:'{"title":"完成複查"}'});
    const result=await edit({...options,limits:{...limits,retries},review:async()=>({
      ...request,finish(raw:unknown){
        if(!(raw as {title?:string}).title)throw Error('missing title');
        return raw;
      }
    })});
    expect(result.spent.calls).toBe(2+retries);
    expect(result.plan).toEqual({title:retries?'完成複查':'海邊'});
    expect(saved.at(-1)?.at(-1)?.stage).toBe(retries?'repair':'review');
  }
});

test('preflight rejects low token or dollar budgets and unpriced models before invoking the CLI', async () => {
  const { options, saved, invoke } = fixture();
  const reserve = preflight(limits, [], request, limits.model);
  const withSheet = preflight(limits, [], { ...request, images: ['sheet.jpg'] }, limits.model);
  expect(withSheet.usd).toBeGreaterThan(reserve.usd);
  for (const override of [{ tokenBudget: reserve.input + reserve.output - 1 }, { budgetUsd: reserve.usd / 2 }]) {
    await expect(edit({ ...options, limits: { ...limits, ...override } })).rejects.toThrow(/預算/);
  }
  await expect(edit({ ...options, limits: { ...limits, model: 'unknown' } })).rejects.toThrow(/費率/);
  expect(invoke).not.toHaveBeenCalled();
  expect(saved).toHaveLength(0);
});

test('malformed output uses a fresh cheaper repair and both receipts, without double-counting reasoning', async () => {
  const { options, saved, phases, invoke, apply } = fixture();
  invoke.mockResolvedValueOnce({ ...response, text: '{broken' }).mockResolvedValueOnce({
    ...response, sessionId: 'second', usage: { ...response.usage!, cost: 0.001345 },
  });
  const job = await edit({ ...options, request: { ...request, images: ['sheet.jpg'] } });
  expect(invoke.mock.calls.map(([o]) => o.model)).toEqual([limits.model, limits.repairModel]);
  expect(invoke.mock.calls[1][0]).toMatchObject({ prompt: expect.stringContaining('{broken'), images: ['sheet.jpg'] });
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith({ title: '海邊' });
  expect(saved.map(r => r.length)).toEqual([1, 2]);
  expect(saved[1].map(r => r.sessionId)).toEqual(['first', 'second']);
  expect(saved[0][0].rawUsage).toEqual(response.rawUsage);
  expect(job.spent).toEqual({ calls: 2, tokens: 2800, usd: 0.012105, missing: 0 });
  expect(phases).toEqual(['plan', 'meter', 'invalid', 'repair', 'meter']);
});

test('overspend is recorded before any cut or additional turn', async () => {
  for (const usage of [{ ...response.usage!, cost: 1.1 }, { ...response.usage!, output: 30_000 }]) {
    const { options, saved, invoke, apply } = fixture();
    invoke.mockResolvedValue({ ...response, usage });
    await expect(edit(options)).rejects.toThrow(/超過預算/);
    expect(saved[0][0].usage).toEqual(usage);
    expect(apply).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
  }
});

test('money spent on the failed draft counts against the repair reservation', async () => {
  const { options, saved, invoke } = fixture();
  invoke.mockResolvedValueOnce({ ...response, text: '{', usage: { ...response.usage!, cost: 0.9999 } });
  await expect(edit(options)).rejects.toThrow(/預算不足/);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(totals(saved[0]).usd).toBe(0.9999);
});

test('preserve engine failure and any known usage, never retry an incomplete account', async () => {
  const { options, saved, invoke, apply } = fixture();
  invoke.mockResolvedValueOnce({ ...response, error: 'engine unavailable' })
    .mockRejectedValueOnce(new Error('spawn failed'))
    .mockResolvedValueOnce({ ...response, usage: { ...response.usage!, cost: undefined } });
  await expect(edit(options)).rejects.toThrow('engine unavailable');
  expect(saved[0][0].usage).toEqual(response.usage);
  await expect(edit(options)).rejects.toThrow('spawn failed');
  expect(totals(saved[1]).missing).toBe(1);
  await expect(edit(options)).rejects.toThrow(/完整用量/);
  expect(() => preflight(limits, saved[2], request, limits.repairModel)).toThrow(/用量不完整/);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(apply).not.toHaveBeenCalled();
});

test('pre-cancel skips planning and late cancellation retains the paid turn without applying it', async () => {
  const { options, saved, invoke, apply } = fixture();
  const reason = new Error('cancelled by user');
  await expect(edit({ ...options, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(invoke).not.toHaveBeenCalled();
  const controller = new AbortController();
  invoke.mockImplementationOnce(async o => {
    expect(o.signal).toBe(controller.signal);
    controller.abort(reason);
    return response;
  });
  await expect(edit({ ...options, signal: controller.signal })).rejects.toBe(reason);
  expect(saved[0][0].usage).toEqual(response.usage);
  expect(apply).not.toHaveBeenCalled();
});

test('local errors keep their identity and consume no repair attempts; retry stops on the last validation error', async () => {
  for (const error of [new LocalFailure('renderer unavailable'), Object.assign(new Error('disk full'), { code: 'ENOSPC' })]) {
    const { options, invoke, apply } = fixture();
    apply.mockRejectedValueOnce(error);
    await expect(edit(options)).rejects.toBe(error);
    expect(invoke).toHaveBeenCalledTimes(1);
  }
  const { options, invoke, apply } = fixture();
  const last = new Error('still invalid');
  apply.mockRejectedValueOnce(new Error('invalid timing')).mockRejectedValueOnce(last);
  await expect(edit(options)).rejects.toBe(last);
  expect(invoke.mock.calls[1][0].prompt).toContain('invalid timing');
  expect(invoke).toHaveBeenCalledTimes(2);
});
