import {resolve,join} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import type {Project} from '@tellcut/engine';
import {localSpeech} from '../speech.ts';
import {edit,totals,LocalFailure,type EventFn,type Limit,type Receipt} from '../plan.ts';
import {json} from '../local.ts';
import {linesOf,promptFor,choose} from './analysis.ts';

export type Job={dir:string;project:Project;duration:number;brief:string;style:string;limits:Limit;event:EventFn;signal:AbortSignal};
export async function pitches(job:Job,save:(r:Receipt[])=>void,importFile?:string){
  const {dir,project,duration,brief,style,limits,event,signal}=job;
  const keys=Object.keys(project.sources),source=keys[0],src=project.sources[source];
  if(keys.length!==1||!src||src.kind!=='video'||src.audio===false)
    throw new LocalFailure('Story Engine 3.0 需要一支有人聲的原片。多檔素材可選原本的畫面剪輯。');
  event('transcribe');
  const {transcript,hit}=await localSpeech(dir,resolve(dir,src.path),signal);
  const lines=linesOf(transcript,src.duration);
  const active=lines.reduce((n,x)=>n+x.end-x.start,0);
  const suggestion=Math.max(3,Math.min(Math.floor(src.duration),Math.floor(active*1.12)));
  json(join(dir,'auto','voice-index.json'),{language:transcript.language,lines,seconds:active,suggestion});
  if(lines.length<5||active<duration*.42)throw new LocalFailure('原音太少，無法支撐指定長度。建議縮到 '+suggestion+' 秒或改用畫面剪輯。');
  const request=promptFor(lines,duration,brief,style);
  const signature=(r:typeof request)=>createHash('sha256').update(JSON.stringify([r,source,src.duration,limits.model,limits.engine])).digest('hex');
  let key=signature(request);
  const output=join(dir,'auto','story-candidates.json');
  const record=(raw:unknown,fromCache:boolean)=>{
    const result=choose(raw,lines,duration);
    json(output,{key,...result,fromCache});
    return {source,lines,result,transcript};
  };
  event('pitch',{engine:3,lines:lines.length,transcriptHit:hit});
  if(importFile){
    if(!existsSync(importFile))throw new LocalFailure('沒有可重播的候選紀錄');
    const cached=JSON.parse(readFileSync(importFile,'utf8'));
    // Explicit replays also accept the original 3.0 pitch prompt with the same inputs.
    if(cached.key!==key&&cached.key===signature(promptFor(lines,duration,brief,style,true)))key=cached.key;
    if(cached.key!==key)throw new LocalFailure('完整逐字稿、需求或模型已變更，請重新選故事。');
    return record({stories:cached.ranked.map((s:{story:unknown})=>s.story)},true);
  }
  const result=await edit({request,limits,event,save,signal,apply:async raw=>record(raw,false)});
  return result.summary;
}
export function remaining(l:Limit,prior:Receipt[]){
  const spent=totals(prior);
  if(spent.missing)throw new LocalFailure('前一步未回報用量');
  return {...l,tokenBudget:l.tokenBudget-spent.tokens,budgetUsd:l.budgetUsd-spent.usd};
}
