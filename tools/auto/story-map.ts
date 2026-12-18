import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {modelsDir,transcribeProvider} from '@tellcut/media-node';
import type {Project,Transcript} from '@tellcut/engine';
import {timedCache,localSpeech} from './speech.ts';
import {recurring,reversal} from './thread.ts';
import {indexMedia,type Window} from './evidence.ts';
import {spans,sequenceSheet} from './sequence.ts';
import {directorRequest,type Job} from './playbook.ts';
import type {Idea,Slate} from './pitches.ts';
import {z} from 'zod';

type Lines=Transcript['segments'];
export type Overview={map:Map<string,Lines>;notes:string[]};
export function highlights(c:Window,lines:Lines,max=96){
  if(c.image)return '';
  const list=lines.filter(s=>s.end>c.start&&s.start<c.start+c.span&&s.text.trim()&&s.end>s.start&&s.end-s.start<18);
  const change=/怕|才知道|不敢|擔心|難怪|意外|捨不得|心疼|掙扎|擔憂|驚訝|原先|\b(?:fear|terrified|afraid|worry|used to|never|regret|worth|finally|glad|wish|surpris\w*)\b/i;
  const best=list.map((s,i)=>({i,weight:3*Number(change.test(s.text))+2*Number(reversal.test(s.text))+
    Math.min(1,s.text.length/25)-Math.abs((s.start+s.end)/2-c.start-c.span/2)/c.span})).sort((a,b)=>b.weight-a.weight)[0];
  if(!best)return '';
  const text=list.slice(best.i,best.i+3).map(x=>x.text.trim()).join(' ').replace(/\s+/g,' ');
  if([...text].length<=max)return text;
  const pivot=change.exec(text)??reversal.exec(text);
  const start=Math.min(Math.max(0,(pivot?.index??0)-Math.floor(max*.32)),text.length-max);
  const clip=text.slice(start,start+max);
  return clip.replace(start&&/[a-z]/i.test(text[start-1])?/^[a-z]+\s+/i:/^\s+/,'')
    .replace(/[a-z]/i.test(text[start+max]??'')?/\s+[a-z]+$/i:/\s+$/,'');
}
export async function overview(p:Project,dir:string,cells:Window[],signal:AbortSignal){
  const map=new Map<string,Lines>();
  const stt=transcribeProvider();
  if(stt.online)return;
  const tiny=stt.id==='faster-whisper'&&existsSync(join(modelsDir(),'whisper','tiny','model.bin'))&&!process.env.TELLCUT_WHISPER_MODEL;
  let left=1800;
  for(const id of new Set(cells.filter(c=>!c.image&&c.span>=12).map(c=>c.id))){
    const s=p.sources[id];
    if(!s||s.audio===false||!(s.duration>0))continue;
    const path=resolve(dir,s.path);
    try{
      const saved=timedCache(dir,path);
      if(!saved&&(!tiny||s.duration>left))continue;
      if(!saved)left-=s.duration;
      const track=saved??(await localSpeech(dir,path,signal,'tiny')).transcript;
      if(track.segments.length)map.set(id,track.segments);
    }catch{signal.throwIfAborted();}
  }
  if(map.size)return {map,notes:cells.map(c=>highlights(c,map.get(c.id)??[]))};
}

const id=z.int().positive();
export const blueprint=z.strictObject({
  expectation:z.string().min(1).max(62),reversal:z.string().min(1).max(62),consequence:z.string().min(1).max(62),
  pivotQuote:z.string().max(55),nextQuote:z.string().max(55),
  stages:z.array(z.strictObject({why:z.string().min(1).max(45),shots:z.array(id).min(1).max(12)})).min(3).max(5)
});
export type Blueprint=z.infer<typeof blueprint>;
export function matchedQuote(quote:string,...lines:string[]){
  const key=(s:string)=>s.toLowerCase().replace(/[\p{P}\s]/gu,'');
  const q=key(quote);
  return q.length>=4&&lines.some(s=>key(s).includes(q));
}
export function grounding(job:Job,idea:Idea,story:Blueprint){
  const at=(n:number,q:string)=>matchedQuote(q,job.lines?.[n-1]??'',job.overview?.[n-1]??'');
  const pivot=at(idea.rating.turn,story.pivotQuote);
  const after=!!idea.reserve&&at(idea.reserve,story.nextQuote);
  const echoes=recurring(story.expectation,story.consequence);
  const stages=story.stages.map(v=>[...new Set(v.shots.filter(n=>n<=job.cells.length&&n!==idea.reserve))]);
  const added=new Set<number>();
  const advanced=stages.filter(ids=>{
    const fresh=ids.some(n=>!added.has(n));
    for(const n of ids)added.add(n);
    return fresh;
  }).length;
  const bonus=(pivot?10:story.pivotQuote?-8:0)+(after?12:story.nextQuote?-10:0)+Math.min(2,echoes.length)
    -8*(stages.length-advanced);
  return {pivot,after,advanced,echoes,bonus};
}

type Winner=Slate['entries'][number];
export const focusSchema=z.strictObject({version:z.literal(1),parents:z.array(id).min(4).max(64),split:z.array(id).max(18)});
export type Focus=z.infer<typeof focusSchema>;
export function focusFor(job:Job,entry:{core:number[];bridge:number[];idea:Idea}):Focus|undefined{
  const {cells,duration}=job;
  const {core,bridge,idea}=entry;
  const anchors=[idea.setup,idea.rating.before,idea.rating.turn,idea.response];
  const order=[...new Set([...anchors,...core,...bridge])].filter(n=>!!cells[n-1]&&n!==idea.reserve);
  const target=Math.min(46,Math.max(12,Math.ceil(duration/3.1)));
  const selected=new Set(order.slice(0,target));
  const canSplit=(n:number)=>!cells[n-1].image&&cells[n-1].span>=17.4;
  const split:number[]=[];
  for(const id of order){
    if(selected.size+split.length*2>=target||split.length===18)break;
    if(selected.has(id)&&canSplit(id))split.push(id);
  }
  if(!split.length||selected.size+2*split.length<Math.ceil(duration/3.9)+1)return;
  if(idea.reserve)selected.add(idea.reserve);
  return {version:1,parents:[...selected].sort((a,b)=>a-b),split};
}
export function subdivide(cells:Window[],spec:Focus){
  const {parents,split}=focusSchema.parse(spec);
  if(parents.some((n,i)=>!cells[n-1]||i>0&&n<=parents[i-1])||
    split.some(n=>!parents.includes(n)||cells[n-1].image||cells[n-1].span<17.4)||new Set(split).size!==split.length)
    throw Error('無效的分鏡來源範圍');
  return parents.flatMap(parent=>{
    const s=cells[parent-1];
    return (split.includes(parent)?[-1,0,1]:[0]).map(side=>{
      const span=s.span/3;
      return {parent,side,cell:split.includes(parent)?{...s,span,start:s.start+(side+1)*span}:s};
    });
  });
}
export function remap(entry:Winner,rows:ReturnType<typeof subdivide>){
  const center=(n:number)=>rows.findIndex(x=>x.parent===n&&x.side===0)+1;
  const ids=(values:number[])=>rows.flatMap((r,i)=>values.includes(r.parent)?[i+1]:[]);
  const a=entry.idea;
  const idea={...a,setup:center(a.setup),response:center(a.response),reserve:center(a.reserve),
    rating:{...a.rating,before:center(a.rating.before),turn:center(a.rating.turn)}};
  if(!idea.setup||!idea.response||!idea.rating.before||!idea.rating.turn||a.reserve&&!idea.reserve)throw Error('重建未保留故事證據');
  const structure=entry.structure&&{...entry.structure,stages:entry.structure.stages.map(v=>({...v,shots:ids(v.shots)}))};
  return {...entry,idea,core:ids(entry.core),bridge:ids(entry.bridge),structure};
}

export async function focusJob(job:Job,p:Project,dir:string,spec:Focus,brief:string,signal:AbortSignal,context?:Overview){
  const rows=subdivide(job.cells,spec);
  const cells=rows.map(r=>r.cell);
  const key=createHash('sha256').update(JSON.stringify([job.key,cells])).digest('hex').slice(0,22);
  const evidence=await indexMedia(p,dir,cells,key,signal);
  const lines=job.lines&&rows.map(r=>r.side===0?job.lines![r.parent-1]:highlights(r.cell,context?.map.get(r.cell.id)??[],52));
  const focused={...job,cells,key,evidence,lines,overview:undefined};
  const image=await sequenceSheet(p,dir,spans(cells,evidence),'focus',signal);
  const request={...directorRequest(focused,brief,{diary:'旅行手札',film:'紀錄片觀景窗',editorial:'雜誌版式'}[job.style]),images:[image]};
  return {focused,rows,request};
}
