import { readFileSync } from 'node:fs';
import type { Cut } from '../../tools/cut/cut.ts';

export type DialogueCut={
  blocks?:Record<string,{file:string;type:string;sound?:string}>;
  recording?:{name:string;duration:number;gain:number};
  source:string;from:number;to:number;duration:number;pick:number;
  cues?:number[];wave?:number[];direction?:{reason:string;review:string};
  title:string;sub:string;notes:string[];cta:string;
};

export default function cut(c:Cut) {
  arrangeDialogue(c, JSON.parse(readFileSync(new URL('./dialogue-plan.json',import.meta.url),'utf8')));
}

export function arrangeDialogue(c:Cut,p:DialogueCut) {
  const src=c.p.sources[p.source];
  const length=+(p.to-p.from).toFixed(6);
  const w=Math.min(1,.47*1920/1080*src.width/src.height);
  const h=w*1080/1920*src.height/src.width;
  c.p.meta.background='#f9f7ef';
  c.fx('fx/dialogue.js');
  const id=c.clip(p.source,{from:p.from,len:length,frame:[(1-w)/2,.467-h/2,w,h],crop:{x:.5,y:.5,zoom:1},sound:false});
  const video=c.p.tracks.find(t=>t.kind==='video')!;
  const clip=video.items.find(v=>v.id===id)!;
  clip.end=p.duration;
  clip.freezeAt=Math.max(0,length-1/c.p.meta.fps);
  c.audio(p.source,{from:p.from,len:length,at:0,gain:0,fadeIn:.045,fadeOut:.065});
  c.duck(false);
  if(p.recording){
    c.p.media.underscore={path:'media/underscore.wav',duration:p.recording.duration};
    c.music('underscore',{gain:p.recording.gain,fadeIn:.55,fadeOut:Math.min(1.65,p.duration/4)});
    if(length>15)c.level([[0,.92],[5,.63],[length-8,.58],[length-1,.28],[length+.6,1.32]]);
  }else c.score('window-keys',{tone:'classic',bpm:80,seed:Math.round(p.from*100)+1,gain:-25,
    fadeIn:Math.min(.9,length/4),fadeOut:Math.min(2.8,p.duration/3)});
  const stamp=Math.floor(p.to);
  const time=[Math.floor(stamp/60),stamp%60].map(v=>String(v).padStart(2,'0')).join(':');
  c.effect('fx.dialogue',{at:0,len:p.duration,params:{title:p.title,sub:p.sub,
    ...(p.blocks?{external:true}:{}),
    one:p.notes[0],two:p.notes[1],three:p.notes[2],four:p.notes[3],cta:p.cta,atCode:time,until:length,
    cues:p.cues?.join(',')??'',wave:p.wave?.join(',')??''}});
  if(p.blocks){
    const cues=[...(p.cues??p.notes.map((_,i)=>i*length/4)),length,p.duration];
    for(const [i,text] of [...p.notes,p.cta].entries()){
      const role=i===4?'end':'line',block=p.blocks[i+'-'+role];
      const at=cues[i],len=Math.min(7,cues[i+1]-at);
      if(len<.1)continue;
      c.fx(block.file);
      c.effect(block.type,{at,len,text,role,part:i+1,total:5,look:'dialogue',anchor:1370,top:false});
      if(i===4&&len>1&&block.sound)c.sfx('common.'+block.sound,{at:at+.1,len:.86,gain:-20});
    }
  }
}
