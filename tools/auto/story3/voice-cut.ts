// Copied as cut.ts into every Story Engine 3 project. All times are seconds.
import {readFileSync} from 'node:fs';
import {addItem} from '@tellcut/engine';
import type {Cut} from '../../cut/cut.ts';

export type VoiceSpan={from:number;speed?:number;detail?:boolean;picture?:number;medium?:boolean;len:number;at:number;gain:number;wide:boolean;x:number};
export type VoicePlan={
  style:string;source:string;headline:string;sub:string;cta:string;stamp:string;
  duration:number;speechEnd:number;recording?:{name:string;gain:number;duration:number};
  spans:VoiceSpan[];pictures?:VoiceSpan[];accent?:string;
  cards:{at:number;len:number;part:number;point:string;text:string;wide:boolean}[];
};
export default function cut(c:Cut){
  arrangeVoice(c,JSON.parse(readFileSync(new URL('./voice-plan.json',import.meta.url),'utf8')));
}
export function arrangeVoice(c:Cut,p:VoicePlan){
  c.fx('fx/voice.js');
  const src=c.p.sources[p.source],talk=p.style==='dialogue',film=p.style==='film';
  c.p.meta.background=talk?'#f9f7ee':'#111917';
  const ratio=src.width/src.height*1920/1080;
  const w=Math.min(1,ratio*.44);
  const main=c.p.tracks.find(t=>t.kind==='video'&&t.id==='v1');
  if(!main||main.kind!=='video')throw Error('缺少主影片軌');
  if(!talk&&p.spans.some(s=>s.wide))c.p.tracks.splice(c.p.tracks.indexOf(main),0,{id:'bgv',kind:'video',name:'原片柔焦',items:[]});
  const pictures=p.pictures??p.spans;
  for(const [i,s] of pictures.entries()){
    const wide=talk||s.wide;
    const h=s.medium?Math.max(.43,w/ratio):w/ratio;
    const last=i===pictures.length-1;
    const crop=s.detail?{x:.46,y:0,zoom:2}:s.picture!==undefined?{x:.5,y:.47,zoom:1.32}:wide?{x:s.medium?s.x:.5,y:.5,zoom:1}:c.view(p.source,{at:[s.x,.5],zoom:1.01,burned:false});
    const id=c.at(s.at).clip(p.source,{from:s.picture??s.from,len:s.len,speed:s.speed,sound:false,crop,
      frame:wide?[(1-w)/2,.47-h/2,w,h]:[0,0,1,1]});
    const v=main.items.find(x=>x.id===id)!;
    if(last){
      v.end=+(p.duration).toFixed(6);
      v.freezeAt=Math.max(.01,s.len-1/c.p.meta.fps);
    }
    if(wide&&!talk){
      const fill={x:.5,y:.5,zoom:1};
      addItem(c.p,{track:'bgv',item:{parent:id,start:0,end:last?p.duration-s.at:s.len,source:p.source,in:s.picture??s.from,
        speed:s.speed??1,frame:[0,0,1,1],crop:{from:fill,to:fill},opacity:film?.28:.39,
        ...(last?{freezeAt:v.freezeAt}:{}),defocus:{from:0,to:0,px:48,px0:48}}});
    }
  }
  // Picture-only edits must never restart a syllable or add a dip to the dialogue.
  for(const [i,s] of p.spans.entries()){
    const last=i===p.spans.length-1;
    c.audio(p.source,{from:s.from,len:s.len,at:s.at,gain:s.gain,fadeIn:.018,fadeOut:last?.07:.028});
  }
  c.duck(false);
  if(p.recording){
    c.p.media.underscore={path:'media/underscore.wav',duration:p.recording.duration};
    c.music('underscore',{gain:p.recording.gain,fadeIn:.48,fadeOut:Math.min(1.25,p.duration*.15)});
    c.level([[0,.95],[Math.min(3,p.speechEnd*.35),.72],[p.speechEnd-.4,.7],[p.speechEnd+.65,1.45]]);
  }
  const count=p.cards.at(-1)!.part;
  const base={look:p.style,title:p.headline,sub:p.sub,total:count};
  for(const r of p.cards){
    c.effect('fx.voiceStory',{at:r.at,len:r.len,params:{...base,part:r.part,point:r.point,text:r.text,
      wide:r.wide,ending:false,stamp:'',first:r.at===0}});
  }
  c.effect('fx.voiceStory',{at:p.speechEnd,len:+(p.duration-p.speechEnd).toFixed(6),
    params:{...base,part:count,point:'',text:p.cta,wide:p.spans.at(-1)!.wide,ending:true,stamp:p.stamp,first:false}});
  if(p.accent)c.sfxFile('media/sfx/'+p.accent,{at:p.speechEnd+.08,gain:-15});
  else c.sfx('common.feltKey',{at:p.speechEnd+.08,len:.23,gain:-21,take:3});
}
