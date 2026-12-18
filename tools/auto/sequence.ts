import { createHash } from 'node:crypto';
import { existsSync,mkdirSync,rmSync,copyFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { atomic,ffmpeg,inFile,makeScratchDir,oneImage,photoSheet,sourceHash,TELLCUT_ROOT } from '@tellcut/media-node';
import type { Project } from '@tellcut/engine';
import type { Evidence,Window } from './evidence.ts';
import type { StoryCut } from './fresh-cut.ts';

export type Strip={id:string;number:number;from:number;to:number;photo?:boolean;label?:string};
export function spans(cells:Window[],data:Evidence[]):Strip[]{
  return cells.map((s,i)=>{
    const mid=s.start+s.span/2,e=data[i];
    return {id:s.id,number:i+1,photo:s.image,from:mid-Math.min(2.4,e.left,s.span/2),
      to:mid+Math.min(2.4,e.right,s.span/2)};
  });
}
export function timelineStrips(plan:StoryCut):Strip[]{
  return plan.sections.flatMap(s=>s.shots.map(v=>({id:v.id,number:v.number,from:v.from,to:v.from+v.len*v.speed,
    photo:v.image,label:v.number+'  /  '+v.start.toFixed(1)+'s'+(s.hero===v.number?'  *':'')})));
}

// Rows are contact strips in source time. Never combine adjacent shots into
// one action, and don't synthesize movement for photographs.
export async function sequenceSheet(p:Project,dir:string,rows:Strip[],stage:'select'|'review'|'talk'|'focus'|'sync'|'alt'|'detail',signal?:AbortSignal){
  signal?.throwIfAborted();
  const compact=stage==='select'||stage==='focus';
  const size=compact?3:5;
  const detail=stage==='talk'||stage==='sync'||stage==='alt'||stage==='detail';
  const width=detail?206:compact?124:132;
  const height=detail?120:80;
  const path=(s:Strip)=>resolve(dir,p.sources[s.id].path);
  const hashes=new Map<string,string>();
  for(const s of rows)if(!hashes.has(s.id))hashes.set(s.id,sourceHash('sequence-1',dir,path(s)));
  const key=createHash('sha256').update(JSON.stringify([compact?'select':stage,rows,[...hashes]])).digest('hex').slice(0,24);
  const folder=join(TELLCUT_ROOT,'.cache','auto-sheets');
  mkdirSync(folder,{recursive:true});
  const file=join(folder,'seq-'+key+'.jpg');
  if(!existsSync(file)){
    const tmp=makeScratchDir('sequence-');
    const imgs=rows.map((s,i)=>({img:join(tmp,i+'.jpg'),label:s.label??String(s.number)}));
    let next=0;
    const worker=async()=>{
      while(next<rows.length){
        signal?.throwIfAborted();
        const i=next++,s=rows[i],d=Math.max(.08,s.to-s.from);
        const frame=(stage==='detail'?'crop=iw/2:ih/2:iw*.23:0,':'')+'scale='+width+':'+height+':force_original_aspect_ratio=decrease,pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2';
        const sample=s.photo?frame:'fps='+size+'/'+d.toFixed(5)+':round=up,'+frame+',tpad=stop_mode=clone:stop='+size+',tile='+size+'x1:padding=2';
        await ffmpeg([...(s.photo?[]:['-ss',String(Math.max(0,s.from)),'-t',String(d)]),'-threads','2',...inFile(path(s)),
          '-an','-vf',sample,...oneImage(imgs[i].img)],{signal});
      }
    };
    try{
      const done=await Promise.allSettled([worker(),worker(),worker()]);
      for(const r of done)if(r.status==='rejected')throw r.reason;
      await atomic(file,tmpfile=>photoSheet(tmpfile,imgs,signal,{cols:detail?1:compact?4:2,cellW:(width+2)*size-2,cellH:height}));
    }finally{rmSync(tmp,{recursive:true,force:true});}
  }
  const out=join(dir,'auto','sequence-'+stage+'.jpg');
  await atomic(out,tmp=>{copyFileSync(file,tmp);return Promise.resolve();});
  return out;
}
