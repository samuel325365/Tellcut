import {splitAtPauses,type Transcript} from '@tellcut/engine';
import { createHash } from 'node:crypto';
import { existsSync,mkdirSync,readFileSync,writeFileSync,rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { atomic,ffmpeg,inFile,makeScratchDir,sourceHash,TELLCUT_ROOT,transcribeProvider } from '@tellcut/media-node';
import type { Project } from '@tellcut/engine';
import type { Window } from './evidence.ts';

const rate=16000, seconds=4, silence=.6;
export type Word={word:string;start:number;end:number};
// The selection pass samples four seconds. For the one withheld clip, listen
// on both sides too. No sample may borrow speech from a neighbouring cell.
export function contextWindows(cell:Window,includeEdges=false){
  if(cell.image||cell.span<8)return [];
  const length=Math.min(seconds,cell.span/3);
  const mid=[-1,0,1].map(i=>({...cell,start:cell.start+cell.span/2+(i-.5)*length,span:length}));
  if(!includeEdges||cell.span<length*5)return mid;
  return [{...cell,span:length},...mid,{...cell,start:cell.start+cell.span-length,span:length}];
}
export function distribute(words:Word[],count:number){
  const lines=Array<string>(count).fill('');
  for(const w of words){
    const i=Math.floor((w.start+.01)/(seconds+silence));
    if(i<0||i>=count||w.end<i*(seconds+silence)||w.end>(i*(seconds+silence)+seconds+.14))continue;
    lines[i]+=w.word;
  }
  return lines.map(t=>Array.from(t.trim().replace(/\s+/g,' ')).slice(0,52).join(''));
}

// Opt-in: transcribe just the visual candidate intervals locally, per
// source so files in different languages don't share an ASR context.
export async function speechContext(project:Project,dir:string,cells:Window[],signal?:AbortSignal){
  const provider=transcribeProvider();
  if(provider.online)throw Error('鏡頭語音分析需要本機轉錄器');
  const cache=join(TELLCUT_ROOT,'.cache','auto-speech');
  mkdirSync(cache,{recursive:true});
  const result=cells.map(()=>'');
  const audio=cells.flatMap((c,i)=>c.image||project.sources[c.id].audio===false?[]:[{...c,i}]);
  for(const id of new Set(audio.map(s=>s.id))){
    const file=resolve(dir,project.sources[id].path);
    const rows=audio.filter(s=>s.id===id);
    const key=createHash('sha256').update(JSON.stringify([sourceHash('sample-1|'+provider.id+'|'+provider.model,TELLCUT_ROOT,file),rows.map(v=>[v.start,v.span])])).digest('hex').slice(0,24);
    const out=join(cache,'clips-'+key+'.json');
    signal?.throwIfAborted();
    if(!existsSync(out)){
      const data=await transcribeWindows(file,rows,seconds,signal);
      const lines=distribute(data.segments.flatMap(s=>s.words??[]),rows.length);
      await atomic(out,async path=>writeFileSync(path,JSON.stringify(lines)));
    }
    const text=JSON.parse(readFileSync(out,'utf8'));
    rows.forEach((v,i)=>result[v.i]=text[i]??'');
  }
  return result;
}

// A pause inserted between short samples can erase the only answer in the
// long-only interval. Keep this one excerpt continuous and bounded.
export async function reserveSpeech(p:Project,dir:string,cell:Window,signal:AbortSignal){
  const provider=transcribeProvider(),source=p.sources[cell.id];
  if(provider.online||cell.image||!source||source.audio===false||cell.span<1||cell.span>30)return '';
  const file=resolve(dir,source.path);
  const cache=join(TELLCUT_ROOT,'.cache','auto-speech');
  mkdirSync(cache,{recursive:true});
  const key=createHash('sha256').update(JSON.stringify([sourceHash('reserve-1|'+provider.id+'|'+provider.model,TELLCUT_ROOT,file),cell.start,cell.span])).digest('hex').slice(0,24);
  const path=join(cache,'reserve-'+key+'.json');
  signal.throwIfAborted();
  if(!existsSync(path)){
    const data=await transcribeWindows(file,[cell],Math.ceil(cell.span),signal);
    const text=data.segments.filter(s=>s.start<cell.span&&s.end>0).map(s=>s.text.trim()).join(' ').replace(/\s+/g,' ');
    await atomic(path,async out=>writeFileSync(out,JSON.stringify(text)));
  }
  const text:string=JSON.parse(readFileSync(path,'utf8'));
  return text.length>520?text.slice(0,260)+' … '+text.slice(-260):text;
}

const sampleLength=9;
export type SpeechLine={start:number;end:number;text:string;cutIn?:boolean;cutOut?:boolean};
// Keep neighbouring words even when a segment straddles an ASR sample.
// Those fragments may bound a pause but must never be presented as quotes.
export function phraseLines(words:Word[],lo:number,hi:number,shift=0):SpeechLine[]{
  const parts:Word[][]=[];
  for(const w of words){
    if(w.end<=lo||w.start>=hi||w.end<w.start||!w.word.trim())continue;
    const prev=parts.at(-1)?.at(-1);
    if(!prev||w.start-prev.end>=.24||/[。！？.!?]$/.test(prev.word.trim())||
      (w.start-prev.end>=.12&&/^(?:I|we|they|it|he|she|but|and|so|我|但|他|她|結果|可是)$/iu.test(w.word.trim())))parts.push([]);
    parts.at(-1)!.push(w);
  }
  return parts.map(group=>{
    const first=group[0],last=group.at(-1)!;
    return {start:Math.max(lo,first.start)+shift,end:Math.min(hi,last.end)+shift,
      text:group.map(w=>w.word).join('').trim(),cutIn:first.start<lo+.12,cutOut:last.end>hi-.12};
  });
}
export function restoreTimes(data:Transcript,rows:Window[]){
  const words=data.segments.flatMap(s=>s.words??[]);
  if(words.length&&data.segments.every(s=>s.words?.length)){
    return rows.flatMap((cell,i)=>{
      const origin=i*(sampleLength+silence),span=Math.min(sampleLength,cell.span);
      return phraseLines(words,origin,origin+span,cell.start+(cell.span-span)/2-origin);
    }).sort((a,b)=>a.start-b.start);
  }
  const lines=splitAtPauses(data,.4).segments;
  return lines.flatMap(s=>{
    const i=Math.floor(s.start/(sampleLength+silence));
    if(!rows[i])return [];
    const origin=i*(sampleLength+silence);
    const cell=rows[i],span=Math.min(sampleLength,cell.span);
    const delta=cell.start+(cell.span-span)/2-origin;
    // Discard transcriptions touching either sampling edge. A clipped
    // word must not become a complete quote through the inserted silence.
    if(s.start-origin<.12||s.end-origin>span-.12)return [];
    return [{start:s.start+delta,end:s.end+delta,text:s.text}];
  });
}
export async function timedWindows(file:string,rows:Window[],signal?:AbortSignal){
  const stt=transcribeProvider();
  const cache=join(TELLCUT_ROOT,'.cache','auto-speech');
  mkdirSync(cache,{recursive:true});
  const key=createHash('sha256').update(JSON.stringify([sourceHash('timed-2|'+stt.id+'|'+stt.model,TELLCUT_ROOT,file),rows.map(r=>[r.start,r.span])])).digest('hex').slice(0,24);
  const path=join(cache,'timed-'+key+'.json');
  if(!existsSync(path)){
    const data=await transcribeWindows(file,rows,sampleLength,signal);
    await atomic(path,async out=>writeFileSync(out,JSON.stringify(restoreTimes(data,rows))));
  }
  return JSON.parse(readFileSync(path,'utf8')) as SpeechLine[];
}
export async function wordWindows(file:string,rows:Window[],signal?:AbortSignal):Promise<Word[][]>{
  const stt=transcribeProvider(),seconds=10;
  if(stt.online||!rows.length)return [];
  const cache=join(TELLCUT_ROOT,'.cache','auto-speech');
  mkdirSync(cache,{recursive:true});
  const key=createHash('sha256').update(JSON.stringify([sourceHash('words-1|'+stt.id+'|'+stt.model,TELLCUT_ROOT,file),rows.map(r=>[r.start,r.span])])).digest('hex').slice(0,24);
  const path=join(cache,'words-'+key+'.json');
  if(!existsSync(path)){
    const data=await transcribeWindows(file,rows,seconds,signal);
    const words=data.segments.flatMap(s=>s.words??[]);
    const aligned=rows.map((row,i)=>{
      const origin=i*(seconds+silence),span=Math.min(seconds,row.span);
      const delta=row.start+(row.span-span)/2-origin;
      return words.filter(w=>w.start>=origin&&w.end<=origin+span+.005&&w.end>=w.start&&w.word.trim())
        .map(w=>({word:w.word,start:w.start+delta,end:w.end+delta}));
    });
    await atomic(path,async out=>writeFileSync(out,JSON.stringify(aligned)));
  }
  return JSON.parse(readFileSync(path,'utf8'));
}
async function transcribeWindows(file:string,rows:Window[],seconds:number,signal?:AbortSignal){
  const provider=transcribeProvider();
  if(provider.online)throw Error('需要本機轉錄器');
  const tmp=makeScratchDir('context-speech-');
  try{
    const raw=Buffer.alloc(Math.round(rate*(seconds+silence))*2*rows.length);
    let next=0;
    const worker=async()=>{
      while(next<rows.length){
        const i=next++,c=rows[i],length=Math.min(seconds,c.span);
        const {stdout}=await ffmpeg(['-ss',String(c.start+(c.span-length)/2),'-t',String(length),...inFile(file),'-vn','-ac','1','-ar',String(rate),'-f','s16le','pipe:1'],{stdout:true,signal});
        stdout.copy(raw,Math.round((seconds+silence)*rate)*2*i,0,seconds*rate*2);
      }
    };
    const done=await Promise.allSettled([worker(),worker()]);
    for(const v of done)if(v.status==='rejected')throw v.reason;
    const pcm=join(tmp,'sample.pcm'),wav=join(tmp,'sample.wav'),json=join(tmp,'words.json');
    writeFileSync(pcm,raw);
    await ffmpeg(['-f','s16le','-ar',String(rate),'-ac','1','-i',pcm,wav],{signal});
    await provider.transcribe(wav,json,{signal});
    const data=JSON.parse(readFileSync(json,'utf8'));
    return data as Transcript;
  }finally{rmSync(tmp,{recursive:true,force:true});}
}
