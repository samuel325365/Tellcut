import {resolve} from 'node:path';
import {writeFileSync,existsSync,readFileSync} from 'node:fs';
import {locateQuote,rangeFor,type Passage} from './voice-range.ts';
import type {Project} from '@tellcut/engine';
import {timedCache} from './speech.ts';
import {timedWindows,phraseLines,type SpeechLine as Line} from './context-speech.ts';
import {relevance,voiceEdges} from './voice-edit.ts';
import type {StoryCut} from './fresh-cut.ts';
import {applyCues,type Cues} from './soundtrack.ts';
import type {Window} from './evidence.ts';

type Shot=StoryCut['sections'][number]['shots'][number];
const round=(t:number)=>+t.toFixed(3);
export type SpeechMap=Map<string,Line[]>;
export type Quote={shot:number;from:number;to:number;text:string;pause:number;wordAligned?:boolean};

// Analyse only bounded jobs opted into local speech. Never send a full transcript.
export async function readSpeech(plan:StoryCut,p:Project,dir:string,cells:Window[],signal?:AbortSignal){
  const lines:SpeechMap=new Map();
  const shots=plan.sections.flatMap(s=>s.shots.filter(v=>!v.image)).sort((a,b)=>a.number-b.number);
  const ids=new Set(shots.map(v=>v.id));
  let remaining=4;
  for(const id of ids){
    const src=p.sources[id];
    if(!src||src.audio===false)continue;
    try{
      const file=resolve(dir,src.path);
      const saved=timedCache(dir,file);
      if(!saved&&remaining--<=0)continue;
      const track=saved?.segments.flatMap(s=>s.words?.length?phraseLines(s.words,0,Infinity):[s])
        ??await timedWindows(file,shots.filter(v=>v.id===id).map(v=>cells[v.number-1]),signal);
      lines.set(id,track.filter(s=>s.end>s.start&&s.text.trim()));
    }catch{signal?.throwIfAborted();}
  }
  return lines;
}

export function quoteOptions(v:Shot,lines:Line[],cell:Window,hint=''){
  const options:Quote[]=[];
  if(v.image||v.speed!==1||v.len<1)return options;
  const start=Math.max(v.from-Math.min(1.5,v.start),cell.start);
  const end=Math.min(v.from+v.len-v.overlap,cell.start+cell.span);
  for(let i=0;i<lines.length;i++){
    const a=lines[i];
    if(a.cutIn||a.start<start+.04||a.start>=end)continue;
    const before=a.start-(lines[i-1]?.end??0);
    if(before<.09&&!/[。？！.!?]$/.test(lines[i-1]?.text.trim()??''))continue;
    let text='';
    for(let j=i;j<Math.min(i+4,lines.length);j++){
      const b=lines[j];
      if(b.cutOut||b.end>end-.04||j>i&&(b.cutIn||b.start-lines[j-1].end>.65))break;
      text=(text+' '+b.text).trim();
      const after=(lines[j+1]?.start??Infinity)-b.end;
      if(after<.09&&!/[。？！.!?]$/.test(b.text.trim()))continue;
      if(before<0||after<0||b.end-a.start<.78||text.replace(/[\p{P}\s]/gu,'').length<4||
        /(?:[，,、：:]|因為|但是|然後|就是|所以|如果|那個|\b(?:the|but|and|because|to|of|a|so))$/iu.test(text)||
        /訂閱|按讚|字幕組|subscribe|music playing/i.test(text))continue;
      const from=round(Math.max(start,a.start-Math.min(.16,before*.55)));
      const to=round(Math.min(end-.003,b.end+Math.min(.16,after*.5)));
      options.push({shot:v.number,from,to,text,pause:round(Math.min(.4,before)+Math.min(.4,after))});
    }
  }
  return options.sort((a,b)=>relevance(b,hint)-relevance(a,hint)).slice(0,3);
}
export function optionsFor(plan:StoryCut,speech:SpeechMap,cells:Window[],hint=''){
  return plan.sections.flatMap(s=>s.shots.flatMap(v=>quoteOptions(v,speech.get(v.id)??[],cells[v.number-1],hint)));
}

// The review can nominate only local quote IDs. Revalidate after ending protection.
export async function addVoices(plan:StoryCut,p:Project,dir:string,cells:Window[],speech:SpeechMap,ranked:Quote[],signal?:AbortSignal){
  const selected:(Quote&{at:number})[]=[],skipped:number[]=[];
  const used=new Set<number>();
  const available=optionsFor(plan,speech,cells);
  const file=resolve(dir,'auto','voice-windows.json');
  const passages:Passage[]=ranked.some(q=>q.wordAligned)&&existsSync(file)?JSON.parse(readFileSync(file,'utf8')):[];
  for(const q of ranked){
    const section=plan.sections.find(s=>s.shots.some(v=>v.number===q.shot));
    const v=section?.shots.find(v=>v.number===q.shot);
    if(!v||!section||used.has(section.at))continue;
    const lines=speech.get(v.id)??[],cell=cells[v.number-1];
    const passage=q.wordAligned?passages.find(x=>x.shot===q.shot):undefined;
    const recovered=passage&&locateQuote({...passage,...rangeFor(v,cell)},q.text);
    const options=q.wordAligned?(recovered?[recovered]:[]):quoteOptions(v,lines,cell,q.text);
    if(!options.some(a=>a.from===q.from&&a.to===q.to&&a.text===q.text)){
      skipped.push(q.shot);continue;
    }
    try{
      const boundaries=passage?passage.words.map(w=>({...w,text:w.word})):lines;
      const adjusted=await voiceEdges(resolve(dir,p.sources[v.id].path),q,boundaries,signal);
      const {from,to}=adjusted,at=v.start+from-v.from;
      if(at<.4||at+to-from>plan.duration-1.1||selected.some(s=>Math.abs(s.at-at)<10||s.text===q.text))continue;
      const cue:Cues[number]={shot:v.number,kind:'voice',offset:from-v.from,len:to-from};
      await applyCues(plan,p,dir,[cue],signal);
      used.add(section.at);
      selected.push({...adjusted,at:round(at)});
    }catch{signal?.throwIfAborted();skipped.push(v.number);}
    if(selected.length>=3)break;
  }
  writeFileSync(resolve(dir,'auto','location-audio.json'),JSON.stringify({available:available.length,passages:passages.length,ranked,selected,skipped},null,2)+'\n');
}
