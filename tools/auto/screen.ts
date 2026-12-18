import { ffmpeg, inFile, parseLoudness } from '@tellcut/media-node';
import type { StoryCut } from './fresh-cut.ts';
import type { Project } from '@tellcut/engine';
import { resolve } from 'node:path';
import type {SpeechMap} from './location-audio.ts';

const width=32, pixels=width*width;
function difference(a:Buffer,b:Buffer){
  let total=0;
  for(let i=0;i<pixels;i++) total+=Math.abs(a[i]-b[i]);
  return total/pixels;
}

// Prefer detailed frames. A rapid reversal is more likely shake than a smooth pan.
// Scores rank spare windows only. A soft portrait or dark scene can still be used.
export function penalty(samples:Buffer, previous:Buffer[]){
  if(samples.length<pixels) return 0;
  const frame=samples.subarray(0,pixels);
  let dark=0, sharp=0;
  for(let i=0;i<pixels;i++){
    if(frame[i]<18) dark++;
    if(i>=width+1 && i%width) sharp+=Math.abs(2*frame[i]-frame[i-1]-frame[i-width]);
  }
  let risk=dark>.97*pixels?10:sharp/pixels<3?2:0;
  if(previous.some(p=>difference(p,frame)<3)) risk+=6;
  if(samples.length>=3*pixels){
    const b=samples.subarray(pixels,2*pixels), c=samples.subarray(2*pixels,3*pixels);
    const drift=Math.min(difference(frame,b),difference(b,c));
    if(drift>18 && difference(frame,c)<drift*.65) risk+=3;
  }
  if(risk<6) previous.push(frame);
  return risk;
}

export function shortlist(cells:{image:boolean;span:number}[], frames:Buffer[], needed:number, duration:number){
  const previous:Buffer[]=[];
  const ranked=cells.map((s,i)=>({i,risk:penalty(frames[i],previous),seconds:s.image?6:s.span*1.8}));
  let spare=ranked.reduce((n,x)=>n+x.seconds,-duration);
  const keep=new Set(ranked.map(x=>x.i));
  for(const row of ranked.sort((a,b)=>b.risk-a.risk||b.i-a.i)){
    if(!row.risk || keep.size<=needed) break;
    if(spare>=row.seconds) {keep.delete(row.i); spare-=row.seconds;}
  }
  return [...keep];
}

export function ambientGain(lufs:number,peak:number,highBand=-Infinity) {
  if(!Number.isFinite(lufs)||!Number.isFinite(peak)||lufs < -50) return null;
  const trim=highBand>lufs-7?3:0;
  return Math.round(10*(Math.min(-8,-12-peak,Math.max(-30,-32-lufs))-trim))/10;
}

// Look for one usable piece of location sound per chapter. Avoid retimed
// audio, silent tracks and clipped fragments shorter than one second.
// Locate a brief, isolated sound in the original shot. Sustained beds and
// long bursts are poor substitutes for a real splash, clink or footstep.
export function detailSound(pcm:Buffer,spoken:boolean){
  const levels:number[]=[];
  for(let i=0;i+640<=pcm.length;i+=640){
    let sum=0;
    for(let j=i;j<i+640;j+=2)sum+=(pcm.readInt16LE(j)/32768)**2;
    levels.push(10*Math.log10(1e-10+sum/320));
  }
  const sorted=levels.slice().sort((a,b)=>a-b);
  const base=sorted[Math.floor(levels.length*.5)];
  let best=-Infinity,at=0;
  for(let i=9;i+19<levels.length;i++){
    const floor=Math.max(base,...levels.slice(i-8,i-3),...levels.slice(i+8,i+15));
    const lift=levels[i]-floor;
    if(levels[i]>-42&&levels[i]<-.5&&lift>(spoken?13:6)&&lift>best){best=lift;at=i;}
  }
  if(!at)return;
  const len=spoken?.42:Math.min(1.2,(levels.length-at+9)*.02);
  return {offset:+((at-9)*.02).toFixed(3),len:+len.toFixed(3),gain:+Math.min(3,-23-levels[at]).toFixed(2)};
}
export function speechRisk(sample:string|undefined,spoken:{start:number;end:number}[]|undefined,from:number,to:number){
  return !!sample?.trim()||!!spoken?.some(s=>s.start<to+.35&&s.end>from-.35);
}
export async function mixAmbience(plan: StoryCut, project:Project, dir:string, signal?:AbortSignal,lines?:string[],speech?:SpeechMap) {
  const occupied=plan.sections.flatMap(s=>s.shots.flatMap(v=>v.detail?[{at:v.start+v.detail.offset,end:v.start+v.detail.offset+v.detail.len}]:[]));
  for(const section of plan.sections){
    if(section.shots.some(v=>v.detail))continue;
    const preferred=section.shots.find(v=>v.number===section.hero)??section.shots[1];
    const options=section.shots.filter(v=>!v.image&&v.speed===1&&v.len>=1&&project.sources[v.id]?.audio!==false);
    if(preferred&&options.includes(preferred)) options.unshift(...options.splice(options.indexOf(preferred),1));
    for(const v of options){
      signal?.throwIfAborted();
      try {
        if(plan.recording){
          const spoken=speech?.get(v.id);
          if(speechRisk(lines?.[v.number-1],spoken,v.from,v.from+v.len))continue;
          const {stdout}=await ffmpeg(['-ss',String(v.from),'-t',String(v.len),'-threads','1',...inFile(resolve(dir,project.sources[v.id].path)),
            '-vn','-ar','16000','-ac','1','-f','s16le','pipe:1'],{signal,stdout:true});
          const detail=detailSound(stdout,!spoken&&!lines);
          if(!detail||detail.offset+detail.len>v.len)continue;
          const at=v.start+detail.offset;
          if(occupied.some(o=>o.at<at+detail.len+1&&o.end>at-1))continue;
          v.detail={...detail,kind:'foley'};
          occupied.push({at,end:at+detail.len});
          break;
          continue;
        }
        const {stderr}=await ffmpeg(['-ss',String(v.from),'-t',String(v.len),...inFile(resolve(dir,project.sources[v.id].path)),
          '-vn','-filter_complex','[0:a:0]asplit=2[full][band];[full]ebur128=peak=true:framelog=verbose[met];[band]aresample=48000,highpass=f=3500,volumedetect[hi]',
          '-map','[met]','-map','[hi]','-f','null','-'],{signal,level:'info'});
        const level=parseLoudness(stderr);
        const high=Number(/mean_volume:\s*(-?[\d.]+) dB/.exec(stderr)?.[1]);
        v.gain=level?ambientGain(level.lufs,level.peak??NaN,high):null;
        if(v.gain!=null){
          if(section.purpose==='breath')v.gain=Math.min(-5,v.gain+6);
          break;
        }
      } catch { signal?.throwIfAborted(); v.gain=null; }
    }
  }
}
