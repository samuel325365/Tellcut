// Copied into each new project as cut.ts. The adjacent file is data only.
import { readFileSync } from 'node:fs';
import { addItem, resolveTimes, type Project } from '@tellcut/engine';
import type { Cut } from '../../tools/cut/cut.ts';

export type StoryCut = {
  continueAt?:string;
  placements?:Record<string,{anchor:number;top:boolean}>;
  blocks?:Record<string,{file:string;type:string;sound?:string}>;
  recording?:{name:string;duration:number;gain:number};
  style: 'editorial' | 'diary' | 'film'; title: string; cta: string; duration: number;
  transition?: 'dissolve'|'whip'|'push'; musicGain?: number; accent?: 'slide'|'page'|'shutter'; variation?: number;
  music: string; seed: number; bpm: number;
  fitShots?: number[]; endingFrame?:number;
  direction?:{version:2;premise:string;review:string};
  sections: Array<{ at: number; len: number; text: string; top: boolean;
    purpose?:'hook'|'build'|'breath'|'rise'|'turn'|'open'; hero?:number; frame?:number; evidence?:string;
    accent?:'cut'|'slide'|'page'|'shutter'|'dissolve'; shots: Array<{
    id: string; number: number; image: boolean; start: number; from: number; len: number;
    limitY?: number; gain?: number | null; speed: number; overlap: number; x: number; xEnd?:number; y: number;
      detail?:{offset:number;len:number;gain:number;kind?:'voice'|'foley'|'room'};
    }> }>;
};

export default function cut(c: Cut) {
  const p: StoryCut = JSON.parse(readFileSync(new URL('./fresh-plan.json', import.meta.url), 'utf8'));
  arrange(c, p);
}

export function arrange(c: Cut, p: StoryCut) {
  const diary = p.style === 'diary', film = p.style === 'film';
  c.fx('fx/autoStory.js');
  const transition=p.transition??(diary?'dissolve':film?'whip':'push');
  const arranged = ['linen-club', 'window-keys', 'flour-waltz', 'coast-nylon'].includes(p.music);
  if(p.recording){
    c.p.media.underscore={path:'media/underscore.wav',duration:p.recording.duration};
    c.music('underscore',{gain:p.recording.gain,fadeIn:.18,fadeOut:Math.min(2.15,p.duration/5)});
  }else c.score(p.music, { tone: arranged ? 'classic' : 'soft', bpm: p.bpm, seed: p.seed, gain: p.musicGain ?? -4, fadeIn: .06, fadeOut: Math.min(1.25, p.duration / 6) });
  c.duck(false);
  if(p.direction){
    const levels=p.recording?{hook:.92,build:.94,breath:.78,rise:1,turn:.86,open:.83}:{hook:.86,build:.91,breath:.54,rise:1.1,turn:.79,open:.74};
    const curve:Array<[number,number]>=[];
    for(const s of p.sections){
      const volume=levels[s.purpose??'build'];
      const edge=Math.min(p.recording?1.1:.46,s.len*.24);
      curve.push([s.at+edge,volume],[s.at+s.len-edge,volume]);
    }
    const voices=p.sections.flatMap(s=>s.shots).flatMap(v=>v.detail?.kind==='voice'?
      [{at:v.start+v.detail.offset,end:v.start+v.detail.offset+v.detail.len}]:[]);
    if(voices.length){
      const keys=new Set(curve.map(pt=>pt[0]));
      for(const {at,end} of voices)for(const t of [Math.max(0,at-.6),at,end,Math.min(p.duration,end+.85)])keys.add(t);
      c.level([...keys].sort((a,b)=>a-b).map(t=>{
        const level=curve.filter(pt=>pt[0]<=t).at(-1)?.[1]??.9;
        const duck=Math.min(...voices.map(({at,end})=>Math.min(1,.2+.8*Math.max(0,(at-t)/.6,(t-end)/.85))));
        return [t,level*duck] as [number,number];
      }));
    }else c.level(curve);
  }
  let take = p.variation ?? 0;
  let lastCue=-20;
  const protectedSound=p.sections.flatMap(s=>s.shots.filter(v=>v.detail).map(v=>({
    start:v.start+v.detail!.offset,end:v.start+v.detail!.offset+v.detail!.len
  })));
  const soft = () => ({ texture: 'soft', take: 1 + (p.seed + take++ * 7) % 16 });
  for (const [i, s] of p.sections.entries()) {
    for (const [j, v] of s.shots.entries()) {
      // Center on the visual target, not the uncropped frame's origin. Photographs move on the beat.
      const view = (zoom: number,x=v.x) => c.view(v.id, v.limitY
        ? { at: [x, 0], zoom: zoom / v.limitY, burned: false }
        : { at: [x, v.y], zoom, burned: false });
      const wide = view(1.01), tight = view(v.image ? (diary ? 1.12 : 1.17) : 1.045);
      const crop = v.xEnd!=null?{from:wide,to:view(1.03,v.xEnd)}:(i + j) % 2 ? { from: tight, to: wide } : { from: wide, to: tight };
      const style = p.direction ? 'dissolve' : transition;
      const move = v.overlap ? { transition: {
        type: style,
        ...(style==='dissolve' ? {} : { dir: 'l' as const }), dur: v.overlap,
      } } : {};
      const sound = v.speed === 1 && !v.image && typeof v.gain === 'number';
      c.at(v.start).clip(v.id, { from: v.from, speed: v.speed, len: v.len, crop, sound, gain: v.gain ?? -22, ...move });
      if(v.detail&&!v.image&&v.speed===1){
        const d=v.detail;
        c.audio(v.id,{from:v.from+d.offset,at:v.start+d.offset,len:d.len,gain:d.gain,
          fadeIn:Math.min(d.kind==='voice'?.035:.095,d.len*.25),fadeOut:Math.min(d.kind==='voice'?.095:.29,d.len*.32)});
      }
      if (!p.blocks&&!p.recording&&!film && v.image && j === 2 && i % 2 === 0) c.sfx('common.shutter', { at: v.start, len: .26, gain: -17, ...soft() });
    }
    const count = p.sections.length;
    const label = (at: number, len: number, text: string, role: string) => {
      const block=p.blocks?.[i+'-'+role];
      if(block)c.fx(block.file);
      const closing=role==='end'&&p.continueAt!==undefined;
      const resume=closing&&block?{resume:p.continueAt||'完整版'}:{};
      c.effect(block?.type??'fx.autoStory', { at, len, text:closing&&!block?text+' 看長片':text, role, ...resume, ...(p.direction?{directed:true}:{}), anchor: 0, top: s.top, look: p.style, part: i + 1, total: count });
      if(block?.sound && s.purpose!=='breath' && at-lastCue>14 && at+.9<=p.duration &&
        !protectedSound.some(v=>v.start<at+1.05 && v.end>at-.3)){
        c.sfx('common.'+block.sound,{at,len:.86,gain:film?-16:-14,take:1+(take++%16)});
        lastCue=at;
      }
    };
    if(p.direction){
      const hero=s.shots.find(v=>v.number===s.hero)??s.shots[0];
      const last=i===count-1;
      const role=i===0?'title':last?'end':'line';
      const target=Math.max(last&&p.continueAt!==undefined?4.5:2,Math.min(4.25,.62+Array.from(s.text).length*.24));
      const len=Math.min(s.len,target);
      const moment=s.frame?Math.max(0,(s.frame-.5)/5*(hero.len-hero.overlap)-len*.45):0;
      const at=i===0?s.at:last?s.at+s.len-len:Math.min(hero.start+moment,s.at+s.len-len);
      if(s.text&&len>=1.1)label(+at.toFixed(6),+len.toFixed(6),s.text,role);
      if(!p.blocks&&!p.recording&&s.accent && s.accent!=='dissolve' && s.accent!=='cut'){
        const span={page:.42,shutter:.18,slide:.95}[s.accent];
        c.sfx('common.'+s.accent,{at:Math.max(0,s.at-.08),len:Math.min(s.len,span),gain:-17,...soft()});
      }
      continue;
    }
    const hold = Math.min(4.2, s.len * .43);
    if (!i) label(0, hold, p.title, 'title');
    const show = i ? 0 : hold + .1;
    if (count > 1 || s.len >= 9) {
      const len = count === 1 ? s.len - hold * 2 - .2 : Math.min(4.5, s.len * .44);
      if (len >= 1.5) label(s.at + show, len, s.text, 'line');
    }
    if (i === count - 1) {
      label(p.duration - hold, hold, p.cta, 'end');
      if(!p.blocks&&!p.recording)c.sfx('common.pop', { at: p.duration - hold, len: .25, gain: -13, ...soft() });
    }
    // Leave space for the music between chapter accents. The ending has its own sound.
    if (!p.blocks&&!p.recording&&(!i || (i < count - 1 && (i === 1 || i % 3 === 0 || i === Math.floor(count / 2))))) {
      const gain = (diary ? -12 : -15) - [0, 2, 1, 3][i % 4];
      const accent = p.accent ?? (diary ? 'page' : film ? 'shutter' : 'slide');
      c.sfx('common.' + accent,
        { at: Math.max(0, s.at - (accent==='shutter' ? .035 : .13)), len: accent==='page' ? .42 : accent==='shutter' ? .18 : 1.1, gain, ...soft() });
    }
  }
  if(p.fitShots?.length) fitShots(c.p,p.fitShots);
  if(p.placements)for(const track of c.p.tracks)if(track.kind==='overlay')for(const item of track.items){
    if(item.type!=='fx.autoStory'&&!item.type.startsWith('fx.b2'))continue;
    const saved=p.placements[item.params.part+'-'+item.params.role];
    if(saved)Object.assign(item.params,saved);
  }
}

// Preserve the original proportions, including signs along the edges.
// A dim, blurred copy of the same footage fills the unused frame.
export function fitShots(project:Project,indices:number[]) {
  const main=project.tracks.find(t=>t.kind==='video' && t.id==='v1');
  if(!main || main.kind!=='video' || project.tracks.some(t=>t.id==='bgv'))return 0;
  const shots=main.items.filter((v,i)=>indices.includes(i)&&project.sources[v.source]);
  if(!shots.length)return 0;
  project.tracks.splice(project.tracks.indexOf(main),0,{id:'bgv',kind:'video',name:'Blurred fill',items:[]});
  for(const v of shots){
    const s=project.sources[v.source];
    const ratio=(s.width/s.height)/(project.meta.width/project.meta.height);
    const width=Math.min(1,.64*ratio),height=width/ratio;
    const full={x:.5,y:.5,zoom:1};
    addItem(project,{track:'bgv',item:{source:v.source,in:v.in,speed:v.speed,parent:v.id,start:0,end:+(v.end-v.start).toFixed(6),
      frame:[0,0,1,1],crop:v.crop,defocus:{from:0,to:0,px:40,px0:40},opacity:.55}});
    v.frame=[(1-width)/2,.55-height/2,width,height];
    v.crop={from:full,to:full};
  }
  const times=resolveTimes(project);
  for(const track of project.tracks)if(track.kind==='overlay')for(const item of track.items) {
    if(item.type!=='fx.autoStory'&&!item.type.startsWith('fx.b2'))continue;
    const label=times.get(item.id)!;
    if(shots.some(clip=>{
      const v=times.get(clip.id)!;
      return v.start<label.end&&v.end>label.start;
    })) {
      item.params.top=true;
      item.params.anchor=252;
    }
  }
  return shots.length;
}
