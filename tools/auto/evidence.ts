import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { atomic, ffmpeg, inFile, TELLCUT_ROOT } from '@tellcut/media-node';
import type { Project } from '@tellcut/engine';

export type Window = { id:string; image:boolean; start:number; span:number; limitY?:number };
export type Evidence = { left:number; right:number; motion:number; db:number|null; risk?:string };

// Sample across the shot, not just the thumbnail. A sudden change much
// stronger than the typical motion marks a potential embedded cut.
export function inspect(bytes:Buffer, span:number, db:number|null):Evidence{
  const frames=Math.floor(bytes.length/1024);
  const diffs:number[]=[];
  for(let i=1;i<frames;i++){
    let d=0;
    for(let k=i*1024;k<(i+1)*1024;k++) d+=Math.abs(bytes[k]-bytes[k-1024]);
    diffs.push(d/1024);
  }
  const median=[...diffs].sort((a,b)=>a-b)[Math.floor(diffs.length/2)]??0;
  let left=span/2,right=span/2;
  for(const [i,d] of diffs.entries()){
    if(d<Math.max(24,median*3.5)) continue;
    const delta=(i+1)/6-span/2;
    if(delta<=0)left=Math.min(left,Math.max(.06,-delta-.12));
    else right=Math.min(right,Math.max(.06,delta-.12));
  }
  return {left:+left.toFixed(3),right:+right.toFixed(3),motion:Math.round(median),db,
    risk:frames<2?'unreadable':left+right<1.4?'cut':median<.4?'still':undefined};
}

export async function indexMedia(p:Project,dir:string,cells:Window[],key:string,signal?:AbortSignal){
  const cache=join(TELLCUT_ROOT,'.cache','auto-sheets');
  mkdirSync(cache,{recursive:true});
  const path=join(cache,'evidence-2-'+key+'.json');
  if(existsSync(path)){
    try{
      const saved=JSON.parse(readFileSync(path,'utf8'));
      if(saved.length===cells.length && saved.every((v:Evidence)=>v.left>=0&&v.right>=0&&Number.isFinite(v.motion)))return saved as Evidence[];
    }catch{ /* rebuild partial cache */ }
  }
  const data:Evidence[]=[];
  let next=0;
  const run=async()=>{
    while(next<cells.length){
      signal?.throwIfAborted();
      const i=next++,v=cells[i],s=p.sources[v.id];
      if(v.image){data[i]={left:3,right:3,motion:0,db:null};continue;}
      const span=Math.min(v.span,7);
      const sound=s.audio===false?[]:['-map','0:a:0?','-af','volumedetect','-f','null','-'];
      const {stdout,stderr}=await ffmpeg(['-ss',String(v.start+(v.span-span)/2),'-t',String(span),'-threads','2',...inFile(resolve(dir,s.path)),
        '-map','0:v:0','-vf','fps=6,scale=32:32:flags=area,format=gray','-threads','1','-f','rawvideo','pipe:1',...sound],{signal,stdout:true,level:'info'});
      const db=Number(/mean_volume:\s*(-?[\d.]+) dB/.exec(stderr)?.[1]);
      data[i]=inspect(stdout,span,Number.isFinite(db)?Math.round(db):null);
    }
  };
  const done=await Promise.allSettled([run(),run(),run()]);
  for(const x of done)if(x.status==='rejected')throw x.reason;
  await atomic(path,async tmp=>writeFileSync(tmp,JSON.stringify(data)));
  return data;
}
