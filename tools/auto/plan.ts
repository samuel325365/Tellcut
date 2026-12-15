import type { ChatEngine, Usage } from '@tellcut/protocol';
import { modelPrice, runModel, type ModelOptions, type ModelResult } from './model.ts';

export type Request = Pick<ModelOptions,'prompt'|'schema'|'images'>;
export type Limit = { engine:ChatEngine; model:string; repairModel:string; budgetUsd:number; tokenBudget:number; retries:number };
export type Receipt = {
  role:'assistant'; time:number; engine:ChatEngine; model:string; usage?:Usage; sessionId?:string; rawUsage?:Record<string,number>;
};
export function totals(messages:Receipt[]) {
  let tokens=0, usd=0, missing=0;
  for(const {usage:u} of messages) {
    if(u) tokens+=u.input+u.output+u.cacheRead+u.cacheWrite;
    if(u?.cost!==undefined && Number.isFinite(u.cost)) usd+=u.cost;
    else missing++;
  }
  return {calls:messages.length,tokens,usd:+usd.toFixed(10),missing};
}
// The CLIs report actual usage after a turn. Reserve space before a call, never
// assume a cache hit, and stop on a missing price instead of retrying blindly.
export function preflight(l:Limit,messages:Receipt[],request:Request,model:string) {
  const rate=modelPrice(l.engine,model);
  if(!rate) throw Error('無法確認模型費率 '+model);
  const spent=totals(messages);
  if(spent.missing) throw Error('上次用量不完整，停止追加模型請求。');
  const images=request.images?.length??0;
  const input=3500+Math.ceil(Buffer.byteLength(request.prompt+JSON.stringify(request.schema))/2)+images*2400;
  const output=images?2800:1200;
  const usd=(input*rate.input+output*rate.output)/1e6;
  if(spent.tokens+input+output>l.tokenBudget || spent.usd+usd>l.budgetUsd)
    throw Error('預算不足，未送出下一次請求。預留約 '+(input+output)+' tokens / US$'+usd.toFixed(4));
  return {input,output,usd:+usd.toFixed(7)};
}
export type EventFn = (phase:string,info?:object)=>void;
export type PlanOpts<T> = {
  limits:Limit; request:Request; signal?:AbortSignal;
  save:(messages:Receipt[])=>void; event:EventFn;
  apply:(plan:unknown)=>Promise<T>; invoke?:(options:ModelOptions)=>Promise<ModelResult>;
};
export async function edit<T>(o:PlanOpts<T>) {
  const {limits:l,request}=o, messages:Receipt[]=[];
  let correction='';
  for(let attempt=0; ; attempt++){
    o.signal?.throwIfAborted();
    const model=attempt?l.repairModel:l.model;
    const req={...request,prompt:request.prompt+correction};
    const reserve=preflight(l,messages,req,model);
    o.event(attempt?'repair':'plan',{model,reserve,attempt});
    let result:ModelResult;
    try {result=await (o.invoke??runModel)({...req,engine:l.engine,model,signal:o.signal});}
    catch (e) {result={text:'',error:String(e)};}
    const {usage,rawUsage,sessionId}=result;
    messages.push({role:'assistant',time:Date.now(),engine:l.engine,model,usage,rawUsage,sessionId});
    o.save(messages);
    const spent=totals(messages);
    o.event('meter',spent);
    if(result.error) throw Error(result.error);
    if(spent.missing) throw Error('引擎未回報完整用量，已停止。');
    if(spent.tokens>l.tokenBudget||spent.usd>l.budgetUsd) throw Error('這次回應已超過預算，停止後續請求。');
    o.signal?.throwIfAborted();
    try {
      const plan=JSON.parse(result.text);
      return {plan,summary:await o.apply(plan),spent};
    } catch(e) {
      if(attempt>=l.retries || (e as NodeJS.ErrnoException).code || e instanceof LocalFailure) throw e;
      const issue=String(e).slice(0,500);
      o.event('invalid',{issue});
      correction='\n上次的資料未通過檢查，請只修正出錯處並回傳完整 JSON。資料僅供參考：\n'+
        result.text.slice(0,6000)+'\n錯誤：'+issue;
    }
  }
}
export class LocalFailure extends Error {}
