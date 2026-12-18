import { test,expect } from 'vitest';
import { spans,timelineStrips } from './sequence.ts';
import { distribute } from './context-speech.ts';
import { freshTopics } from './dialogue.ts';
import { direct } from './playbook.ts';
import { protectEnding } from './ending.ts';
import { edit } from './plan.ts';
import { options } from './options.ts';
import { base } from '../cut/cut-test-kit.ts';

const cells=Array.from({length:10},(_,i)=>({id:'v',image:false,start:i*8,span:8}));
const evidence=cells.map(()=>({left:2,right:3,motion:1,db:-18}));
const job={duration:24,style:'film' as const,key:'f00d123',cells,evidence};
const beats=['hook','turn','open'].map((purpose,i)=>({purpose,picks:[i*3+1,i*3+2,i*3+3],hero:i*3+1,accent:'cut',line:'story',top:false,evidence:'draft'}));
const plan={title:'從哪裡開始',cta:'完整版見',premise:'story',review:'',focus:[],beats,
  continuity:{beats:beats.map((b,i)=>({hero:b.hero+1,frame:4,change:'changes',line:'scene '+i,top:true})),
    track:[{id:1,left:24,right:95}],keepThrough:3,ending:'before'}};

test('action samples stay inside the scene and use only the photo for still images',()=>{
  const rows=spans([...cells,{...cells[0],image:true,span:0}],[...evidence,evidence[0]]);
  expect(rows[0]).toMatchObject({from:2,to:6.4,number:1});
  expect(rows.at(-1)).toMatchObject({photo:true,from:0,to:0});
});
test('review is bound to actual picks and media times, with bounded subject follow',()=>{
  const cut=direct(job,plan,'');
  expect(cut.sections[0]).toMatchObject({hero:2,frame:4,top:true});
  expect(cut.sections[0].shots[0]).toMatchObject({x:.24,xEnd:.62});
  const raw=direct(job,{...plan,continuity:undefined},'');
  expect(timelineStrips(cut).map(({from,to})=>[from,to])).toEqual(timelineStrips(raw).map(({from,to})=>[from,to]));
  const invalid=structuredClone(plan);
  invalid.continuity.beats[0].hero=7;
  expect(()=>direct(job,invalid,'')).toThrow(/主鏡頭/);
});
test('an unsafe final frame moves the out point without changing film duration or escaping the cell',async()=>{
  const cut=direct(job,plan,'');
  const section=cut.sections.at(-1)!;
  const end=section.shots.find(x=>x.number===section.hero)!;
  const before={...end};
  const guard=await protectEnding(cut,cells,base(),'');
  expect(guard?.number).toBe(8);
  expect(section.shots.at(-1)).toBe(end);
  expect(end.start+end.len).toBeCloseTo(job.duration,4);
  expect(end.len).toBe(before.len);
  expect(end.from).toBeGreaterThanOrEqual(cells[7].start);
  expect(end.from+end.len*end.speed).toBeCloseTo(before.from+before.len*.5,4);
  cut.endingFrame=5;
  expect(await protectEnding(cut,cells,base(),'')).toBeUndefined();
});
test('sampled words crossing a clip separator are not assigned to a different shot',()=>{
  expect(distribute([{start:.1,end:2,word:'你好'},{start:3.9,end:4.7,word:'x'},{start:4.61,end:5,word:' hello'}],2)).toEqual(['你好','hello']);
});
test('avoid an already delivered excerpt only if the remaining selection is meaningful',()=>{
  const pool=[0,50,100,200].map(from=>({from,to:from+94}));
  expect(freshTopics(pool,[pool[0]])).toEqual(pool.slice(2));
  expect(freshTopics(pool.slice(0,3),[pool[0]])).toHaveLength(3);
});
test('sending additional context is opt in, and replay stays local',()=>{
  expect(options(['--input','.']).mediaContext).toBe(false);
  expect(options(['--input','.','--media-context']).mediaContext).toBe(true);
  expect(()=>options(['--source-project','old','--media-context','--reuse-plan'])).toThrow(/media-context/);
});
test('a failed structured review keeps the validated draft and still meters both calls',async()=>{
  const request={prompt:'x',schema:{}};
  let calls=0;
  const r=await edit({request,apply:async x=>x,save:()=>{},event:()=>{},
    review:async()=>({...request,finish:()=>{throw Error('wrong ID');}}),
    limits:{engine:'codex',model:'gpt-6.2-sol',repairModel:'gpt-6.1-terra',budgetUsd:.1,tokenBudget:50000,retries:0},
    invoke:async()=>({text:JSON.stringify({n:++calls}),usage:{input:2,output:2,cacheRead:0,cacheWrite:0,cost:.001}})});
  expect(r.plan).toEqual({n:1});
  expect(r.spent.calls).toBe(2);
});
