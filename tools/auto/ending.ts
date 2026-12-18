import { ffmpeg, inFile } from '@tellcut/media-node';
import type { Project } from '@tellcut/engine';
import { resolve } from 'node:path';
import type { StoryCut } from './fresh-cut.ts';
import type { Window } from './evidence.ts';

// The selected thumbnail may show the answer to the invitation. When
// there is a clean previous shot within the same candidate, let that
// setup run to just before the reveal. Never borrow the next cell.
export function setupRange(frames:Buffer, start:number, end:number, length:number){
  const distances:number[]=[];
  for(let i=1024;i+1024<=frames.length;i+=1024){
    let d=0;
    for(let k=0;k<1024;k++)d+=Math.abs(frames[i+k]-frames[i+k-1024]);
    distances.push(d/1024);
  }
  const med=[...distances].sort((a,b)=>a-b)[Math.floor(distances.length/2)]??0;
  const cuts=distances.flatMap((d,i)=>d>Math.max(25,med*3.2)?[start+(i+1)/10]:[]);
  const boundary=cuts.at(-1);
  if(!boundary||end-boundary>4.3||end-boundary<.25)return;
  const to=boundary-.18,lo=(cuts.at(-2)??start)+.16;
  const speed=Math.min(1,Math.floor((to-lo)/length*1000)/1000);
  if(speed<.62)return;
  return {from:+(to-length*speed).toFixed(6),speed,cut:+boundary.toFixed(3)};
}

// Keep the reviewed frame bound to the open beat's selected subject even if
// that shot was not the last one in the draft. Move the shot, not just its
// out point. The entry dissolve belongs to the beat, not the moved shot.
export function closingSubject(plan:StoryCut){
  const section=plan.sections.at(-1);
  if(!section)return;
  const shots=section.shots;
  if(section.purpose==='open' && plan.endingFrame!=null){
    const index=shots.findIndex(s=>s.number===section.hero);
    if(index>=0 && index!==shots.length-1){
      const selected=shots.splice(index,1)[0];
      // A hard join avoids pulling earlier frames outside another shot's cell.
      if(selected.overlap){
        selected.len=+(selected.len-selected.overlap).toFixed(6);
        selected.overlap=0;
      }
      shots.push(selected);
      let at=section.at;
      for(const v of shots){
        v.start=+at.toFixed(6);
        at+=v.len-v.overlap;
      }
    }
  }
  return shots.at(-1);
}

export async function protectEnding(plan:StoryCut,cells:Window[],project:Project,dir:string,signal?:AbortSignal){
  const shot=closingSubject(plan);
  if(!plan.direction||!shot||shot.image||plan.endingFrame===5)return;
  if(plan.endingFrame==null&&(shot.len<1.4||!/(?:看|揭曉|答案|反應|結局|結果|下去|reveal|watch)/i.test(plan.cta)))return;
  const cell=cells[shot.number-1];
  if(!cell||cell.id!==shot.id||!Number.isFinite(cell.span)||!Number.isFinite(cell.start))return;
  if(plan.endingFrame!=null&&plan.endingFrame>0){
    const before=shot.from,stop=before+shot.len*shot.speed*(plan.endingFrame-.5)/5;
    const rate=Math.min(shot.speed,Math.floor((stop-cell.start)/shot.len*1000)/1000);
    if(rate>=.56){
      shot.speed=rate;shot.from=+(stop-shot.len*rate).toFixed(6);shot.xEnd=undefined;
      return {before,number:shot.number,from:shot.from,speed:rate,cut:stop};
    }
  }
  const end=cell.start+cell.span/2,lo=Math.max(cell.start,end-11);
  if(end-lo<shot.len*.75)return;
  const src=project.sources[shot.id];
  const {stdout}=await ffmpeg(['-ss',String(lo),'-t',String(end-lo),'-threads','2',...inFile(resolve(dir,src.path)),
    '-an','-vf','fps=10,scale=32:32:flags=area,format=gray','-threads','1','-f','rawvideo','pipe:1'],{signal,stdout:true});
  const guard=setupRange(stdout,lo,end,shot.len);
  if(!guard||guard.from<cell.start||guard.from>=shot.from-.2)return;
  const before=shot.from;
  // No original audio on a retimed shot. mixAmbience can select a
  // different normal-speed clip in this beat.
  shot.from=guard.from;shot.speed=guard.speed;shot.gain=null;shot.x=.5;shot.y=.5;shot.xEnd=undefined;
  return {before,number:shot.number,...guard};
}
