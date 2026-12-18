import { expect,test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { projectHash, updateProjectFile } from '@tellcut/media-node';
import { readTimeline } from './remake.ts';
import { visibleRegion } from '@tellcut/engine';
import { base, inv } from '../cut/cut-test-kit.ts';
import { Cut } from '../cut/cut.ts';
import { fxChecks } from '../check/rules.ts';
import { dialoguePlan, useDialogue, windows } from './dialogue.ts';
import { arrangeDialogue } from './dialogue-cut.ts';
import { captionLimits,fixFraming } from './fresh.ts';
import { arrange } from './fresh-cut.ts';
import { options } from './options.ts';
import { labelRisk, safeAnchor } from './face-layout.ts';

const spoken=Array.from({length:500},(_,i)=>({start:i*2+.2,end:i*2+1.82,text:i%46===45?'你會怎麼選？':'在馬路的另一頭。'}));
const choices=windows({segments:spoken,language:'zh'},96,1000);
const value={pick:1,title:'你會',sub:'怎麼選？',notes:['起點','下一步','走過去','留給你選'],cta:'點開長片繼續聽'};
const job={duration:96,source:'v',choices};

test('speech is opt-in or detected for rotate, preserving explicit montage styles',()=>{
  const p=base();
  expect(options(['--input','.','--style','dialogue']).style).toBe('dialogue');
  expect(useDialogue('rotate','',p)).toBe(false);
  p.sources.v.path='../sources/input_podcast1/012.mp4';
  expect(useDialogue('rotate','',p)).toBe(true);
  expect(useDialogue('film','',p)).toBe(false);
  expect(useDialogue('dialogue','',p)).toBe(true);
});
test('numbered windows are bounded, spread out, end on questions and reject long silences',()=>{
  expect(choices.length).toBe(6);
  for(const c of choices){
    expect(c.parts[3]).toContain('你會怎麼選？');
    expect(c.to-c.from).toBeGreaterThanOrEqual(90);
    expect(c.to-c.from).toBeLessThan(95);
    expect(c.to).toBeLessThanOrEqual(1000);
  }
  expect(windows({segments:spoken.filter((_,i)=>i%5===0),language:'zh'},96,1000)).toEqual([]);
  expect(()=>dialoguePlan(job,{...value,pick:7})).toThrow();
  expect(()=>dialoguePlan(job,{...value,from:23})).toThrow();
  expect(()=>dialoguePlan(job,{...value,cta:'多'.repeat(16)})).toThrow();
});
test('dialogue keeps one original sound strip and fits the full source, with an exact held tail',()=>{
  const p=base();
  p.sources.v.duration=1000;p.meta.width=1080;p.meta.height=1920;
  const c=new Cut(p,inv(''),'');
  const plan=dialoguePlan(job,value);
  arrangeDialogue(c,plan);
  const v=c.p.tracks.find(t=>t.kind==='video')!.items[0];
  const a=c.p.tracks.find(t=>t.id==='orig')!.items;
  expect(a).toHaveLength(1);
  expect(a[0]).toMatchObject({start:0,in:plan.from,source:'v'});
  expect(a[0].end).toBeCloseTo(plan.to-plan.from);
  expect(v.end).toBe(96);
  expect(v.freezeAt).toBeCloseTo(a[0].end-1/30);
  expect(v.frame[2]*1080/(v.frame[3]*1920)).toBeCloseTo(16/9);
  const plugin=readFileSync(new URL('./dialogue-overlay.js',import.meta.url),'utf8');
  expect(fxChecks({'dialogue.js':plugin}).filter(f=>f.level==='error')).toEqual([]);
});
test('consistent source text changes framing, isolated marks do not',()=>{
  const cut=captionLimits([{id:'v',y:.91},{id:'v',y:.9},{id:'v'},{id:'x',y:.88}]);
  expect(cut.v).toBeCloseTo(.828);
  expect(cut.x).toBeUndefined();
});
test.each(['diary','film','editorial'] as const)('safe source framing and measured original audio in %s',style=>{
  const p=base();p.meta.width=1080;p.meta.height=1920;
  const c=new Cut(p,inv(''),'');
  arrange(c,{style,title:'片名',cta:'看長片',duration:9,music:'window-keys',bpm:80,seed:1,
    sections:[{at:0,len:9,text:'段落',top:false,shots:[{id:'v',number:1,start:0,from:0,len:9,speed:1,overlap:0,image:false,x:.7,y:.6,limitY:.8,gain:-13}]}]});
  const v=c.p.tracks.find(t=>t.kind==='video')!.items[0];
  for(const x of [v.crop.from,v.crop.to]){
    const r=visibleRegion(1920,1080,1080,1920,x);
    expect(r.y0+r.h).toBeLessThanOrEqual(.8);
  }
  expect(c.p.tracks.find(t=>t.id==='orig')!.items[0]).toMatchObject({gain:-13});
});
test('one feedback pass fits an affected shot with a blurred copy, keeping title and timing',()=>{
  const p=base();p.meta.width=1080;p.meta.height=1920;
  const c=new Cut(p,inv(''),'');
  arrange(c,{style:'film',title:'主題',cta:'繼續看',duration:9,music:'window-keys',bpm:80,seed:1,
    sections:[{at:0,len:9,text:'第一段',top:false,shots:[{id:'v',number:1,start:0,from:0,len:9,speed:1,overlap:0,image:false,x:.7,y:.6}]}]});
  const v=c.p.tracks.find(t=>t.kind==='video')!.items[0];
  expect(fixFraming(c.p,['unknown'],[])).toEqual([]);
  expect(fixFraming(c.p,[v.id],[])).toEqual([0]);
  expect(v.frame[2]*1080/(v.frame[3]*1920)).toBeCloseTo(16/9);
  expect(c.p.tracks.find(t=>t.id==='bgv')?.items[0]).toMatchObject({parent:v.id,source:'v',end:9,defocus:{px:40}});
  expect(c.p.tracks.find(t=>t.kind==='overlay')!.items[0].params.anchor).toBe(252);
  expect(fixFraming(c.p,[v.id],[0])).toEqual([]);
  const dir=mkdtempSync(join(tmpdir(),'tc-guard-'));
  try{
    const file=join(dir,'project.json');
    writeFileSync(file,JSON.stringify(p));
    const saved=updateProjectFile(dir,()=>c.p,'fit');
    expect(JSON.stringify(readTimeline(dir))).toBe(JSON.stringify(saved.project));
    expect(projectHash(readFileSync(file,'utf8'))).toBe(saved.hash);
    writeFileSync(file,JSON.stringify({...p,meta:{...p.meta,name:'edited'}}));
    expect(projectHash(readFileSync(file,'utf8'))).not.toBe(saved.hash);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('another safe line clears faces at both default heights',()=>{
  const boxes:[number,number,number,number][]=[[.3,.12,.25,.18],[.3,.62,.3,.14]];
  const anchor=safeAnchor('film',true,boxes);
  expect(anchor).toBeGreaterThan(0);
  expect(labelRisk('film',true,boxes,anchor)).toBe(0);
  expect(safeAnchor('diary',false,[])).toBe(0);
});
