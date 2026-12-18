import {resolve} from 'node:path';
import type {Project} from '@tellcut/engine';
import type {Window} from './evidence.ts';
import type {StoryCut} from './fresh-cut.ts';
import type {Direction} from './direction.ts';
import type {Quote,SpeechMap} from './location-audio.ts';
import {wordWindows,type Word} from './context-speech.ts';
import {relevance} from './voice-edit.ts';

type Shot=StoryCut['sections'][number]['shots'][number];
export type Passage={shot:number;lo:number;hi:number;words:Word[]};
const clean=(s:string)=>s.toLowerCase().replace(/[\p{P}\s]/gu,'');
export function rangeFor(v:Shot,c:Window){
  return {lo:Math.max(c.start,v.from-1.5,v.from-v.start+.4),hi:Math.min(c.start+c.span,v.from+v.len-v.overlap)};
}

// Recover only speech that fits an actual shot. The extra audio on both
// sides is local alignment context and cannot be chosen for playback.
export async function recoverSpeech(plan:StoryCut,p:Project,dir:string,cells:Window[],lines:SpeechMap,direction:Direction,signal?:AbortSignal){
  const ranked=plan.sections.flatMap(s=>s.shots.flatMap(v=>{
    if(v.image||v.speed!==1||v.len<1.7||v.start+v.len>=plan.duration-.1)return [];
    const {lo,hi}=rangeFor(v,cells[v.number-1]);
    const text=lines.get(v.id)?.filter(l=>l.end>lo&&l.start<hi).map(l=>l.text).join(' ')??'';
    if(hi-lo<1.6||clean(text).length<4)return [];
    const priority=relevance({text,shot:v.number,from:lo,to:hi,pause:0},direction.pivot)
      +Number(s.purpose==='turn')+Number(v.number===direction.turn)*2+Number(s.hero===v.number)*.5;
    const start=Math.max(0,lo-1.15),span=Math.min(hi+1.15,p.sources[v.id].duration)-start;
    return [{v,lo,hi,priority,window:{id:v.id,start,span,image:false}}];
  })).sort((a,b)=>b.priority-a.priority).slice(0,8);
  const passages:Passage[]=[];
  for(const id of [...new Set(ranked.map(r=>r.v.id))].slice(0,3)){
    const rows=ranked.filter(r=>r.v.id===id);
    try{
      const words=await wordWindows(resolve(dir,p.sources[id].path),rows.map(r=>r.window),signal);
      rows.forEach(({v,lo,hi},i)=>{
        if(words[i]?.length)passages.push({shot:v.number,lo,hi,words:words[i]});
      });
    }catch{signal?.throwIfAborted();}
  }
  return passages;
}
export function passagePrompt(passages:Passage[]){
  return passages.map(({shot,words,lo,hi})=>[shot,words.filter(w=>w.start>=lo&&w.end<=hi).map(w=>w.word).join('').trim().slice(0,155)]);
}
export function locateQuote(p:Passage,verbatim:string):Quote|undefined{
  const phrase=clean(verbatim);
  if(phrase.length<4||/(?:[，,、：:]|因為|所以|但是|\b(?:the|and|to|of|a|so|is|because|but))$/iu.test(verbatim.trim()))return;
  const {words,lo,hi}=p;
  for(let i=0;i<words.length;i++){
    const a=words[i];
    if(a.start<lo||a.start>hi||!clean(a.word))continue;
    let text='';
    for(let j=i;j<words.length;j++){
      const b=words[j];
      if(b.end>hi||j>i&&b.start-words[j-1].end>.65)break;
      text+=b.word;
      const test=clean(text);
      if(!phrase.startsWith(test))break;
      if(test!==phrase||b.end-a.start<.78||/[，,、：:]$/u.test(text.trim()))continue;
      const before=a.start-(words[i-1]?.end??lo),after=(words[j+1]?.start??hi)-b.end;
      if(before<-.005||after<-.005)continue;
      const from=Math.ceil(Math.max(lo,a.start-Math.max(0,Math.min(.12,before*.5)))*1000)/1000;
      const to=Math.floor(Math.min(hi,b.end+Math.max(0,Math.min(.12,after*.5)))*1000)/1000;
      return {shot:p.shot,text:text.trim(),from,to,pause:+(Math.max(0,Math.min(before,.4))+Math.max(0,Math.min(after,.4))).toFixed(3),wordAligned:true};
    }
  }
}
export function resolveQuotes(passages:Passage[],selections:{shot:number;verbatim:string}[]){
  return selections.flatMap(s=>{
    const row=passages.find(p=>p.shot===s.shot);
    const q=row&&locateQuote(row,s.verbatim);
    return q?[q]:[];
  });
}
