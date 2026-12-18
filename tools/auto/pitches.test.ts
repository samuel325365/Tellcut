import {expect,test,vi} from 'vitest';
import {choosePitch,pitchRequest,verifyAnchors,type Idea} from './pitches.ts';
import {edit,type PlanOpts} from './plan.ts';
import {bedGain,bindCues,soundCues} from './soundtrack.ts';
import {detailSound} from './screen.ts';
import {unsupportedClaim} from './story-score.ts';
import {arrange,type StoryCut} from './fresh-cut.ts';
import {Cut} from '../cut/cut.ts';
import {base,inv} from '../cut/cut-test-kit.ts';

function idea(n:number):Idea{
  return {angle:'重看'+n,question:'問題'+n,unresolved:'後續',discovery:'小發現',
    setup:n+2,response:n+4,reserve:n+5,
    rating:{before:n+3,turn:n+1,thread:2,progress:2,contrast:2,reaction:1,answer:2,loop:2,proof:'觀點改變'}};
}
test('disjoint story ideas compete on evidence before any detailed cut',()=>{
  const a=idea(0),b=idea(5),c=idea(10);
  a.rating.answer=0;c.rating.reaction=0;
  const result=choosePitch({ideas:[a,b,c]},15);
  expect(result.selected).toBe(2);
  expect(result.entries[0].score.loop).toBe(0);
  expect(result.entries[2].score.total).toBeLessThan(result.entries[1].score.total);
});
test('duplicate angles and unavailable shots do not inflate the selection',()=>{
  const a=idea(0),b=idea(5),c=idea(10);
  a.question=b.question+'？';a.rating.contrast=1;
  const slate=choosePitch({ideas:[a,b,c]},10);
  expect(slate.entries[0].duplicateOf).toBe(2);
  expect(slate.entries[2].invalid).toBe(true);
  expect(choosePitch({ideas:[a,b,c]},3).selected).toBe(0);
});
test('selected anchors preserve narrative order and never show the withheld clip',()=>{
  const check=(picks:number[],reserve=5)=>()=>verifyAnchors(idea(0),{beats:[{picks}],reserve});
  expect(check([2,8,3,1,4])).not.toThrow();
  for(const picks of [[8,2,3,1,4],[2,3,4],[2,1,3,4],[2,3,1,4,5]])expect(check(picks)).toThrow();
  expect(check([2,3,1,4],8)).toThrow();
});
test('sparse projects do not trigger an extra model pass',()=>{
  expect(pitchRequest({duration:96,style:'diary',key:'a',cells:[],evidence:[]},'',[],()=>{})).toBeUndefined();
});
test.each([7400,42000])('the pitch phase shares the receipt and protects the edit budget of %i',async tokenBudget=>{
  const events:string[]=[],save=vi.fn(),invoke=vi.fn(async()=>({text:'{}',usage:{input:21,output:11,cacheRead:0,cacheWrite:0,cost:.000152}}));
  const request={prompt:'script',schema:{}};
  const o:PlanOpts<unknown>={request,save,invoke,apply:async x=>x,event:e=>events.push(e),
    limits:{engine:'codex',model:'gpt-6.2-sol',repairModel:'gpt-6.2-sol',budgetUsd:1,tokenBudget,retries:0},
    pitches:{request,select:()=>({instruction:'theme',validate:()=>{}})}};
  const result=await edit(o);
  expect(result.spent.calls).toBe(tokenBudget===7400?1:2);
  expect(events[0]).toBe(tokenBudget===7400?'pitchSkipped':'pitch');
  expect(result.spent.tokens).toBe(result.spent.calls*32);
});
test('a generic comparison cannot promise a winner',()=>{
  expect(unsupportedClaim(['哪款輸了？'],{kind:'moment',quote:'pizza number'},'pizza number')).toBe(true);
});
test('measured stereo music respects headroom, dialogue and silence',()=>{
  expect(bedGain(-14,.3,false)).toBe(-6);
  expect(bedGain(-14,.3,true)).toBe(-25);
  expect(bedGain(-28,-2,false)).toBe(-1);
  expect(()=>bedGain(-70,-55,true)).toThrow();
});
test('sustained noise is skipped while a short original sound stays inside its shot',()=>{
  const pcm=Buffer.alloc(32000);
  expect(detailSound(pcm,false)).toBeUndefined();
  for(let i=12800;i<13440;i+=2)pcm.writeInt16LE(4400,i);
  const cue=detailSound(pcm,true)!;
  expect(cue.offset).toBeCloseTo(.22);expect(cue.offset+cue.len).toBeLessThan(1);
});
test('a real recording suppresses canned accents and a short lead preserves sync',()=>{
  const shot={number:4,id:'v',image:false,start:1,from:3,len:5,overlap:0,speed:1,x:.5,y:.5};
  const plan:StoryCut={style:'film',title:'看見什麼',cta:'接著看',duration:6,seed:1,music:'new.wav',bpm:96,
    direction:{version:2,premise:'a',review:'b'},recording:{name:'new.wav',duration:6,gain:-7},
    sections:[{at:1,len:5,text:'看見什麼',top:true,accent:'shutter',shots:[shot]}]};
  const cue=soundCues.parse([{shot:4,offset:-.25,len:3,kind:'voice'}]);
  const [{from,start}]=bindCues(plan,cue);
  expect([from,start]).toEqual([2.75,.75]);
  expect(()=>bindCues(plan,[...cue,...cue])).toThrow();
  expect(()=>bindCues(plan,[{...cue[0],len:6}])).toThrow();
  expect(()=>bindCues(plan,[{...cue[0],shot:47}])).toThrow();
  Object.assign(shot,{detail:{...cue[0],gain:-3}});
  const project=base();project.sources.v.duration=10;
  const c=new Cut(project,inv(''),'');
  arrange(c,plan);
  expect(c.p.tracks.find(t=>t.id==='orig')?.items[0]).toMatchObject({start,in:from,gain:-3});
  expect(c.p.tracks.find(t=>t.id==='sfx')?.items??[]).toHaveLength(0);
  expect(c.p.media.underscore.path).toBe('media/underscore.wav');
});
