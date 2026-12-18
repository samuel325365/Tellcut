import {describe,expect,it,vi} from 'vitest';
import {applyReview,windowsOf,reviewSet} from './reaction.ts';
import {arrangeVoice,type VoicePlan} from './voice-cut.ts';
import type {Cut} from '../../cut/cut.ts';
import type {Idea} from './analysis.ts';
import {options} from '../options.ts';

const plan:VoicePlan={
  style:'dialogue',source:'raw',headline:'a',sub:'b',cta:'c',stamp:'01:00',speechEnd:12,duration:15,
  spans:[{at:0,from:3,len:12,picture:60,wide:true,x:.5,gain:0}],
  cards:[0,2.8,6,9.1].map(at=>({at,len:3,text:'ok',wide:true,part:1,point:'topic'}))
};
const lines=Array.from({length:30},(_,i)=>({n:i+1,start:i*4,end:i*4+3,text:'x'}));
const set=reviewSet(plan,{more:28,ranges:[{first:1,last:5}]} as Idea,lines,120,24);
const rows=['face','gesture','avoid','avoid'].map((sync,i)=>({id:i+1,sync,picks:[5,6],why:'test'}));

describe('picture review',()=>{
  it('follows nearby cues, keeps real reactions and never cuts the voice',()=>{
    const review=applyReview(plan,set,{rows});
    expect(set.cells.map(c=>c.at)).toEqual([0,2.8,6,9.1]);
    expect(review.pictures[0]).toMatchObject({from:3,at:0,len:6});
    expect(review.pictures[0].picture).toBeUndefined();
    expect(review.after.covered).toBe(6);
    expect(review.decisions.map(d=>d.chosen)).toEqual([null,null,5,6]);
    const items:{id:string}[]=[],audio=vi.fn();
    const cut={p:{sources:{raw:{width:1920,height:1080}},meta:{fps:30},tracks:[{kind:'video',id:'v1',items}]},
      at(){return this;},clip(){const id=String(items.length);items.push({id});return id;},
      fx:vi.fn(),effect:vi.fn(),audio,duck:vi.fn(),sfx:vi.fn()};
    arrangeVoice(cut as unknown as Cut,{...plan,pictures:review.pictures});
    expect(items).toHaveLength(3);
    expect(audio).toHaveBeenCalledTimes(1);
    expect(audio).toHaveBeenCalledWith('raw',expect.objectContaining({from:3,len:12,at:0}));
  });
  it('keeps an approved closeup in sync without merging it into a wide shot',()=>{
    const result=applyReview(plan,set,{rows:rows.map(r=>r.id===2?{...r,sync:'detail'}:r)});
    expect(result.pictures[1]).toMatchObject({from:5.8,at:2.8,len:3.2,detail:true});
    expect(result.pictures[1].picture).toBeUndefined();
    expect(plan.spans[0].picture).toBe(60);
  });
  it('uses a reviewed adjacent tail for a silent insert and never crosses its end',()=>{
    const pool=set.pool.map(b=>b.id===1?{...b,len:3.3}:b.id===2?{...b,from:63.3,len:2.5}:b);
    const result=applyReview(plan,{...set,pool},{rows:rows.map(r=>({...r,picks:[r.id-2].filter(n=>n>0)}))});
    const last=result.pictures.at(-1)!;
    expect(last.picture).toBe(63.1);
    expect(last.speed).toBeCloseTo(2.7/2.9);
    expect(last.picture!+last.speed!*last.len).toBeLessThanOrEqual(65.8);
    expect(plan.spans[0].speed).toBeUndefined();
  });
  it('avoids duplicate, short, out of range and reserved inserts',()=>{
    const bad=rows.map(r=>({...r,picks:[999,4]}));
    const review=applyReview(plan,set,{rows:bad});
    expect(review.decisions[2].chosen).toBe(3);
    expect(review.decisions[3].chosen).toBe(4);
    expect(review.after.longest).toBe(6);
    expect(()=>applyReview(plan,set,{rows:[rows[0],...rows.slice(0,3)]})).toThrow();
    expect(()=>applyReview(plan,set,{rows:rows.slice(1)})).toThrow();
    for(const b of set.pool.slice(4))expect(b.from+b.len<=92||b.from>=111).toBeTruthy();
  });
  it('does not generate extra cuts for uncovered material or leave a short tail',()=>{
    expect(windowsOf({...plan,spans:[{...plan.spans[0],picture:undefined}]})).toEqual([]);
    for(let t=381;t<=9600;t+=7){
      const cells=windowsOf({...plan,spans:[{...plan.spans[0],len:t/100}]});
      expect(cells.every(c=>c.len>=1.65&&c.len<=3.4)).toBeTruthy();
      expect(cells.reduce((s,c)=>s+Math.round(c.len*1000),0)).toBe(t*10);
    }
  });
  it('keeps cached replays offline unless explicitly enabled',()=>{
    const args=['--source-project','raw','--story-engine','3'];
    expect(()=>options([...args,'--reaction-review'])).toThrow();
    args.push('--story-script',import.meta.filename);
    expect(options(args).reactionReview).toBe(false);
    expect(options([...args,'--reaction-review']).reactionReview).toBe(true);
  });
});
