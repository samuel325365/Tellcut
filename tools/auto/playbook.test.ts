import { test, expect, vi } from 'vitest';
import { direct, rhythm } from './playbook.ts';
import { inspect } from './evidence.ts';
import { cueTimes } from './dialogue.ts';
import { setupRange } from './ending.ts';
import { options } from './options.ts';
import { edit, type Receipt } from './plan.ts';
import { Cut } from '../cut/cut.ts';
import { base,inv } from '../cut/cut-test-kit.ts';
import { arrange } from './fresh-cut.ts';
import { resolveTimes } from '@tellcut/engine';

const cells=Array.from({length:34},(_,i)=>({id:'v',image:false,span:12,start:i*12}));
const job={cells,style:'diary' as const,key:'0123456',duration:96,evidence:cells.map(()=>({left:3.25,right:3.5,db:-20,motion:5}))};
const beats=['hook','build','breath','rise','turn','open'].map((purpose,i)=>({
  purpose,evidence:'source',line:'故事'+i,top:false,hero:i*5+2,accent:i===2?'dissolve':'cut',
  picks:Array.from({length:5},(_,k)=>i*5+k+1),
}));
const value={premise:'故事',title:'怎麼選？',cta:'到長片找答案',beats,focus:[],review:'檢查過'};
test('the open ending keeps the preceding continuous shot and rejects tiny or absent setups',()=>{
  const seq=Buffer.concat([Buffer.alloc(38*1024,30),Buffer.alloc(42*1024,200),Buffer.alloc(25*1024,45)]);
  const selected=setupRange(seq,10,20.5,5)!;
  expect(selected.cut).toBe(18);
  expect(selected.from).toBeGreaterThan(13.8);
  expect(selected.from+5*selected.speed).toBeCloseTo(17.82);
  expect(selected.speed).toBeLessThan(1);
  expect(setupRange(seq,10,20.5,8)).toBeUndefined();
  expect(setupRange(Buffer.alloc(64*1024,150),0,6.4,3)).toBeUndefined();
});
test('local reuse never silently accepts new writing instructions or a different source',()=>{
  expect(options(['--source-project','test','--reuse-plan']).reusePlan).toBe(true);
  expect(()=>options(['--input','.','--reuse-plan'])).toThrow(/reuse-plan/);
  expect(()=>options(['--source-project','test','--reuse-plan','--brief','new'])).toThrow(/reuse-plan/);
});
test('a directed cut hits the final beat and never reaches outside a source cell',()=>{
  const story=direct(job,value,'window-keys');
  const shots=story.sections.flatMap(s=>s.shots);
  expect(shots[0].len).toBeLessThan(3);
  expect(story.sections[2].len).toBeGreaterThan(story.sections[3].len);
  expect(new Set(shots.map(x=>x.len)).size).toBeGreaterThan(3);
  for(const [i,x] of shots.entries()){
    expect(x.from).toBeGreaterThanOrEqual(cells[i].start);
    expect(x.from+x.len*x.speed).toBeLessThanOrEqual(cells[i].start+12);
  }
  const p=base();p.meta.width=1080;p.meta.height=1920;p.sources.v.duration=450;
  const c=new Cut(p,inv(''),'');
  arrange(c,story);
  const times=resolveTimes(p);
  const video=p.tracks.find(t=>t.kind==='video')!;
  expect(times.get(video.items.at(-1)!.id)?.end).toBeCloseTo(96,4);
  expect(p.tracks.find(t=>t.kind==='overlay')?.items).toHaveLength(6);
});
test('the director rejects unsupported heroes, duplicate shots and captions',()=>{
  const run=(index:number,edit:object)=>()=>direct(job,{...value,beats:beats.map((b,i)=>index===i?{...b,...edit}:b)},'window-keys');
  expect(run(0,{hero:27})).toThrow(/hero/);
  expect(run(1,{picks:[1,6,7,8,9]})).toThrow(/重複/);
  expect(run(1,{line:'故事2'})).toThrow(/重複/);
  expect(()=>rhythm([1,1],[2,2],5)).toThrow();
});
test('a scene boundary trims the evidence window and cue references use the actual sentence onset',()=>{
  const r=inspect(Buffer.concat([Buffer.alloc(10*1024,40),Buffer.alloc(14*1024,210)]),4,-33);
  expect(r.left).toBeLessThan(.3);expect(r.right).toBe(2);
  const lines=[10,19,21,54,83].map(start=>({start}));
  expect(cueTimes(lines,[1,3,4,5],9,90)).toEqual([1,12,45,74]);
  expect(()=>cueTimes(lines,[1,1,3,4],9,90)).toThrow();
});
test.each([100000,8000])('creative review honors a shared %i token budget',async tokenBudget=>{
  const req={prompt:'test',schema:{}};
  const invoke=vi.fn(async()=>({text:'{}',usage:{input:3900,cacheRead:0,cacheWrite:0,output:99,cost:.009}}));
  let receipts:Receipt[]=[];
  await edit({limits:{model:'gpt-6.2-sol',engine:'codex',budgetUsd:.1,tokenBudget,retries:0,repairModel:'gpt-6.1-terra'},
    request:req,invoke,event:()=>{},apply:async()=>true,save:m=>{receipts=m;},review:()=>req});
  expect(receipts.map(x=>x.stage)).toEqual(tokenBudget===8000?['plan']:['plan','review']);
});
