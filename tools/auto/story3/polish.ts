import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import type {Transcript} from '@tellcut/engine';
import {ffmpeg,inFile,ocrProvider,oneImage,TELLCUT_ROOT} from '@tellcut/media-node';
import {quiet} from '../dialogue.ts';
import {round,type Idea,type Line} from './analysis.ts';
import type {Job} from './director.ts';
import type {Script} from './script.ts';

export type Insert={from:number;to:number};
export function insertOptions(idea:Idea,lines:Line[],duration:number){
  const blocked=idea.ranges.map(r=>({from:lines[r.first-1].start,to:lines[r.last-1].end}));
  blocked.push({from:lines[Math.max(0,idea.more-8)].start,to:lines[Math.min(lines.length-1,idea.more+2)].end});
  const gaps:Insert[]=[];
  let cursor=0;
  for(const b of [...blocked.sort((a,b)=>a.from-b.from),{from:duration,to:duration}]){
    if(b.from-cursor>6)gaps.push({from:cursor+.3,to:b.from-.3});
    cursor=Math.max(cursor,b.to);
  }
  // Include quiet inserts, the context just after the setup and dispersed cutaways.
  const choices:Insert[]=[];
  function add(a:number,b:number){
    if(b-a<5||choices.some(c=>c.to>a&&c.from<b))return;
    choices.push({from:round(a),to:round(Math.min(b,a+16))});
  }
  for(const g of gaps){
    const sounds=lines.filter(x=>x.end>g.from&&x.start<g.to);
    let at=g.from;
    for(const s of [...sounds,{start:g.to,end:g.to}]){
      if(s.start-at>=10&&choices.length<2)add(at,s.start);
      at=Math.max(at,s.end);
    }
  }
  for(const g of gaps.slice(0,3))add(g.from,g.to);
  const pool=gaps.flatMap(g=>Array.from({length:Math.floor((g.to-g.from)/16)},(_,i)=>g.from+i*16));
  for(const i of [0,1,2,3,...[.25,.5,.75,.95].map(x=>Math.floor(pool.length*x))]){
    if(choices.length>=8)break;
    if(pool[i]!=null)add(pool[i],pool[i]+16);
  }
  return choices;
}
export function selectCovers(picks:{first:number;option:number}[],options:Insert[],script:Script,lines:Line[],more:number){
  const covers:Record<string,number>={};
  const occupied=script.beats.map(b=>({from:lines[b.first-1].start,to:lines[b.last-1].end}));
  occupied.push({from:lines[script.listenFrom-1].start,to:lines[more-1].end});
  for(const {first,option} of picks){
    const beat=script.beats.find(b=>b.first===first),c=options[option-1];
    if(!beat||!c||covers[first]!==undefined)throw Error('空鏡請對應唯一的段首和有效編號');
    const start=c.from,end=start+lines[beat.last-1].end-lines[first-1].start+.4;
    if(end>c.to||occupied.some(r=>start<r.to&&end>r.from))
      throw Error('空鏡 '+option+' 太短或與採用內容重複，請換鏡、縮短該段或避開不適畫面');
    covers[first]=start;
    occupied.push({from:start,to:end});
  }
  return covers;
}
export function englishTail(line:Line,words:{word:string;start:number;end:number}[]){
  // A right-hand sentence can begin inside the previous ASR row.
  const tail=words.filter(w=>w.start>=line.start-.01&&w.end<=line.end+.01).at(-1);
  if(!tail||Math.abs(tail.end-line.end)>.04||tail.start-line.start<.6||line.end-tail.start>1.32)return;
  const token=tail.word.trim().toLowerCase();
  if(!/^(also|so|and|but|because|then|or|which|the|a|i|my|to)$/.test(token))return;
  if(!line.text.toLowerCase().endsWith(' '+token)||/\b(think|guess|suppose|hope|say|said|believe) so$/i.test(line.text))return;
  return tail.start;
}
export type Anchor={n:number;side:'start'|'end';phrase:string};
export function wordEdges(transcript:Transcript,lines:Line[],script:Script,anchors:Anchor[]){
  const words=transcript.segments.flatMap(s=>s.words??[]);
  const keys:Record<string,number>={};
  const norm=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
  for(const {n,side,phrase} of anchors){
    const l=lines[n-1],key=n+'.'+side;
    if(!l||!script.beats.some(b=>(side==='start'?b.first:b.last)===n)||key in keys)
      throw Error('單字剪點必須對應本段首行或末行，每側一次 '+key);
    const tokens=words.filter(w=>w.start>=l.start-.006&&w.end<=l.end+.006&&norm(w.word));
    const target=norm(phrase),matches:number[]=[];
    for(let i=0;i<tokens.length;i++){
      let value='';
      for(let j=i;j<tokens.length&&value.length<target.length;j++){
        value+=norm(tokens[j].word);
        if(value===target)matches.push(side==='start'?tokens[i].start:tokens[j].end);
      }
    }
    if(matches.length!==1)throw Error('請使用該行可唯一定位的英文原文片語 '+key+' '+phrase);
    keys[key]=round(matches[0]);
  }
  return keys;
}
export function withWordEdges(lines:Line[],edges:Record<string,number>){
  return lines.map(l=>{
    const start=edges[l.n+'.start']??l.start,end=edges[l.n+'.end']??l.end;
    if(start<l.start-.006||end>l.end+.006||end-start<Math.min(.12,l.end-l.start))
      throw Error('單字剪點超出句子或過短 '+l.n);
    return {...l,start,end};
  });
}
export async function refineAudio(job:Job,source:string,transcript:Transcript,script:Script,lines:Line[]){
  const edits:Record<string,number>={};
  const words=transcript.segments.flatMap(s=>s.words??[]);
  if(!words.length)return edits;
  const src=job.project.sources[source],file=resolve(job.dir,src.path);
  for(const [i,b] of script.beats.entries()){
    if(script.beats[i+1]?.first===b.last+1)continue;
    const last=lines[b.last-1],seam=englishTail(last,words);
    if(seam==null)continue;
    const time=await quiet(file,seam,src.duration,job.signal,[seam-.1,Math.min(seam+.17,last.end-.015)]);
    if(time>last.start+.55&&last.end-time<=1.5)edits[b.last+'.end']=time;
  }
  return edits;
}
// Don't turn a category or action into a promise to identify a person or business.
export function protectQuestion(script:Script,idea:Idea,lines:Line[]){
  const names=/(哪一?[間家所座]|叫什麼|店名|全名|名字)/;
  const evidence=lines.slice(script.listenFrom-1,idea.more).map(l=>l.text).join(' ');
  const typed=/(哪一?[種類款]|哪個類型|什麼樣|怎麼|如何|為什麼)/;
  const generic=/(?:\b(?:this|the|that) (?:place|cafe|shop|restaurant|store|hotel|bar)\b|這家|這間|那家|那間)/i;
  if(!names.test(script.cta)||names.test(idea.next)||!typed.test(idea.next)||!generic.test(evidence))return;
  const alternatives=idea.next.split(/[，,。]/).map(x=>x.trim()).filter(Boolean);
  const short=[idea.next,alternatives.at(-1)??''].find(q=>typed.test(q)&&q.length>=5&&q.length<=17&&/[?？]$/.test(q));
  if(!short)return;
  const previous=script.cta;
  script.cta=short;
  return {previous,selected:short,reason:'保留段只用泛稱，回到企劃原本要問的種類或做法'};
}
export function safeCue(text:string){
  return text.replace(/\s+/g,' ').trim().replace(/^[「『“](.+)[」』”]$/u,'$1').replace(/([，、！？。])\1+/gu,'$1');
}
export function polishWords(script:Script,lines:Line[]){
  const changes:string[]=[];
  for(const b of script.beats){
    for(const c of b.cues)c.text=safeCue(c.text)||c.text;
    // Very short ASR rows get a single readable subtitle with their neighbour.
    for(let i=b.cues.length-1;i>=0&&b.cues.length>1;i--){
      const cue=b.cues[i],end=b.cues[i+1]?lines[b.cues[i+1].n-1].start:lines[b.last-1].end;
      const len=end-lines[cue.n-1].start;
      if(len>=1&&cue.text.length<=len*8.5)continue;
      const j=i===b.cues.length-1?i-1:i;
      const a=b.cues[j],next=b.cues[j+1];
      const text=a.text+(/[。，！？、…]$/.test(a.text)?'':'，')+next.text;
      const to=b.cues[j+2]?lines[b.cues[j+2].n-1].start:lines[b.last-1].end;
      if(Array.from(text).length>25||text.length>(to-lines[a.n-1].start)*8.5)continue;
      a.text=text;b.cues.splice(j+1,1);changes.push('合併短字幕 '+a.n+' / '+next.n);
    }
  }
  return changes;
}
export async function safeFrames(job:Job,source:string,script:Script,lines:Line[],covers:Record<string,number>){
  const notes:string[]=[],samples:{first:number;time:number}[]=[];
  for(const b of script.beats){
    if(job.style==='dialogue'||covers[b.first]!==undefined){b.view='wide';b.x=50;}
    if(b.view==='wide')continue;
    const a=lines[b.first-1].start,d=lines[b.last-1].end-a;
    const count=Math.min(12,Math.max(2,Math.ceil(d/2.2)));
    for(let j=0;j<count;j++)samples.push({first:b.first,time:round(a+.12+(d-.24)*j/(count-1))});
  }
  if(!samples.length)return {samples:0,notes};
  const root=join(TELLCUT_ROOT,'.cache','work');
  mkdirSync(root,{recursive:true});
  const tmp=mkdtempSync(join(root,'story-frames-')),signal=job.signal;
  const file=resolve(job.dir,job.project.sources[source].path);
  const images=samples.map((_,i)=>join(tmp,i+'.jpg'));
  const wide=new Set<number>();
  try{
    const provider=ocrProvider();
    if(provider.online)throw Error('需要本機 OCR');
    let index=0;
    const worker=async()=>{
      while(index<images.length){
        signal.throwIfAborted();
        const i=index++;
        await ffmpeg(['-ss',String(samples[i].time),'-threads','2',...inFile(file),'-vf','scale=840:-2',...oneImage(images[i])],{signal});
      }
    };
    const result=await Promise.allSettled([worker(),worker()]);
    if(result.some(x=>x.status==='rejected'))throw Error('無法擷取取樣圖');
    const ocr=await provider.read(images,{signal});
    if(ocr.length!==images.length)throw Error('缺少辨識結果');
    for(const [i,r] of ocr.entries()){
      const {first,time}=samples[i];
      if(!r.lines.some(l=>l.text.trim().length>=2&&l.box[3]/r.height>.019))continue;
      wide.add(first);notes.push('原片有字 '+time+'s，保留完整寬幅');
    }
  }catch(e){
    signal.throwIfAborted();
    samples.forEach(s=>wide.add(s.first));notes.push('無法確認原字位置，回復寬幅 '+String(e).slice(0,100));
  }finally{rmSync(tmp,{recursive:true,force:true});}
  for(const b of script.beats)if(wide.has(b.first)){b.view='wide';b.x=50;}
  return {samples:samples.length,notes};
}
