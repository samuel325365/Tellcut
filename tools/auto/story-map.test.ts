import {test,expect} from 'vitest';
import {focusFor,subdivide,remap,highlights,matchedQuote,grounding} from './story-map.ts';
import {choosePitch,anchors,tighten,verifyAnchors,pitchRequest,replayBallot} from './pitches.ts';
import {options} from './options.ts';
import {missingFollowup} from './continuity.ts';
import {soundCues} from './soundtrack.ts';
import {quoteOptions} from './location-audio.ts';
import {threadSignals} from './thread.ts';
import {screenDialogue} from './dialogue.ts';
import {contextWindows} from './context-speech.ts';
import {scoreStory} from './story-score.ts';
import {edit} from './plan.ts';
import {direct} from './playbook.ts';

const cells=Array.from({length:20},(_,i)=>({id:'v',start:20*i,span:20,image:false}));
const evidence=cells.map(()=>({motion:6,db:-21,left:3.5,right:3.5}));
const job={style:'film' as const,key:'abc234',duration:96,cells,evidence,lines:cells.map(()=>'一開始期待什麼'),overview:cells.map((_,i)=>i===4?'原來不是我想的那樣':'最後還有一個新發現')};
const idea={question:'本來怎麼想',setup:10,response:8,reserve:11,angle:'兩種看法',discovery:'後來想法變了',unresolved:'還有什麼意外',
  rating:{before:2,turn:5,thread:2,progress:2,contrast:2,reaction:2,loop:2,answer:2,proof:'舊觀點改變'}};
const story={expectation:'第一個觀點',reversal:'第二個觀點',consequence:'觀點改變',pivotQuote:'不是我想的',nextQuote:'還有一個新發現',
  stages:[{why:'原本的看法',shots:[1,2,3,4]},{why:'觀點改變',shots:[5,6,7]},{why:'還有疑問',shots:[8,9,10]}]};
const rep=<T>(v:T)=>[v,v,v];
const slate=choosePitch({ideas:rep(idea),coverage:rep({core:[1,2,3,4,5,6,7,8,9,10],bridge:[12,13]}),stories:rep(story)},20,job);
const winner=slate.entries[slate.selected-1];

test('local speech map prefers a reversal over filler without mixing neighbours',()=>{
 const result=highlights(cells[0],[{start:-2,end:0,text:'前一段'},{start:4,end:8,text:'途中經過城市'},
   {start:15,end:17,text:'我原本很擔心'},{start:19,end:20,text:'但我改變了想法'},{start:20,end:23,text:'下一段'}]);
 expect(result).toBe('我原本很擔心 但我改變了想法');
 expect(highlights({...cells[0],image:true},[{start:0,end:2,text:'無關內容'}])).toBe('');
});
test('only the referenced shot can verify a quotation',()=>{
 expect(matchedQuote('A real change','A real, change')).toBe(true);
 expect(matchedQuote('一切都變了','一切','都變了')).toBe(false);
 const good=grounding(job,idea,story);
 const swapped=grounding(job,idea,{...story,pivotQuote:story.nextQuote,nextQuote:story.pivotQuote});
 expect(good).toMatchObject({pivot:true,after:true,advanced:3});
 expect(swapped).toMatchObject({pivot:false,after:false});
 expect(good.bonus).toBeGreaterThan(swapped.bonus);
});
test('focus expands useful intervals but keeps the long-only interval intact',()=>{
 const spec=winner.focus!;
 expect(spec.split).not.toContain(11);
 const rows=subdivide(cells,spec);
 expect(rows.length).toBeGreaterThanOrEqual(25);
 expect(rows.filter(r=>r.parent===11)).toHaveLength(1);
 for(const [i,{parent,cell}] of rows.entries()){
   const prior=cells[parent-1];
   expect(cell.start).toBeGreaterThanOrEqual(prior.start);
   expect(cell.start+cell.span).toBeLessThanOrEqual(prior.start+prior.span+1e-6);
   if(i)expect(cell.start).toBeGreaterThanOrEqual(rows[i-1].cell.start+rows[i-1].cell.span-1e-6);
 }
 const next=remap(winner,rows);
 expect(anchors(next.idea).map(n=>rows[n-1].parent)).toEqual(anchors(idea));
 expect(anchors(next.idea).every(n=>!rows[n-1].side)).toBe(true);
 expect(next.core).not.toContain(next.idea.reserve);
 expect(rows[next.idea.reserve-1].parent).toBe(11);
});
test('reject invalid replay indices, duplicates and retiming on short footage',()=>{
 const spec=winner.focus!;
 expect(()=>subdivide(cells,{...spec,parents:[1,2,2,5]})).toThrow();
 expect(()=>subdivide(cells,{...spec,split:[100]})).toThrow();
 expect(()=>subdivide(cells,{...spec,split:[2,2]})).toThrow();
 expect(focusFor({...job,cells:cells.map(c=>({...c,span:7}))},winner)).toBeUndefined();
});
test('a missing shot can be restored locally in its original narrative stage',()=>{
 const rows=subdivide(cells,winner.focus!);
 const entry=remap(winner,rows);
 const ids=[...entry.core].sort((a,b)=>a-b);
 const [setup,before,turn,response]=anchors(entry.idea);
 const pool=new Set([before,turn,response]);
 for(const id of ids)if(id!==setup&&pool.size<19)pool.add(id);
 const body=[...pool].sort((a,b)=>a-b);
 const raw={title:'開頭',cta:'去長片聽下去',premise:'題目',reserve:entry.idea.reserve,review:'自查',focus:[],
  beats:[[setup],body.slice(0,6),body.slice(6,12),body.slice(12,18),body.slice(18)].map((picks,i)=>({
    picks,hero:picks[0],purpose:['hook','build','turn','rise','open'][i],top:false,line:'細節'+i,evidence:'原音',accent:'cut'}))};
 const subjob={...job,cells:rows.map(r=>r.cell),evidence:rows.map(()=>evidence[0])};
 const {cut,inserted}=tighten(subjob,raw,entry);
 expect(inserted.length).toBe(1);
 verifyAnchors(entry.idea,cut);
 expect(direct(subjob,cut,'').duration).toBe(96);
});
test('the longer evidence pass stays in bounds and exposes both edges',()=>{
 const ranges=contextWindows({...cells[1],span:26},true);
 expect(ranges).toHaveLength(5);
 expect(ranges[0].start).toBe(20);
 expect(ranges.at(-1)!.start+ranges.at(-1)!.span).toBe(46);
});
test('a topic switch loses to a sustained question even when the quoted words match',()=>{
 const score=scoreStory(idea.rating,{order:[1,2,3,4,5],continuation:true});
 const links={setup:'到底怎麼做',closing:'還有哪一題',connection:'同一類題目',relation:'answer'};
 const proof={turnQuote:'真實情況',afterQuote:'從這裡開始'};
 const evidence={lines:['到底怎麼做','期待','例子','步驟','真實情況','還有哪一題'],after:'從這裡開始'};
 const screened=screenDialogue([score,score],1,[proof,proof],[evidence,evidence],[{...links,relation:'shift'},links]);
 expect(screened.result.selected).toBe(2);
 expect(screened.reasons[0].join()).toContain('換題');
 expect(threadSignals(['英文面試','我原本想','英文面試題庫'],'面試題庫').bonus)
 .toBeGreaterThan(threadSignals(['英文面試','日常','對不對'],'換人').bonus);
});
test('after the pitch the planner sees the new numbered sheet, not the original grid',async()=>{
 const calls:string[]=[];
 const result=await edit({request:{prompt:'original',schema:{}},pitches:{request:{prompt:'coarse',schema:{}},select:async()=>({
   request:{prompt:'zoom',images:['focus.jpg'],schema:{}},instruction:' with context',validate:()=>{}})},
   limits:{engine:'codex',model:'gpt-6.2-sol',repairModel:'gpt-6.2-sol',budgetUsd:1,tokenBudget:60000,retries:0},
   event:()=>{},save:()=>{},apply:async()=>true,invoke:async r=>{
     calls.push(r.prompt+' '+(r.images?.[0]??''));return {text:'{}',usage:{input:10,output:4,cost:.0001,cacheRead:0,cacheWrite:0}};
   }});
 expect(calls).toEqual(['coarse ','zoom with context focus.jpg']);
 expect(result.spent.calls).toBe(2);
});
test('reuse-pitch keeps the selected story but still plans and reviews the focused sheet',async()=>{
 const args=['--source-project','prior','--reuse-pitch','--media-context'];
 expect(options(args)).toMatchObject({reusePitch:true,reusePlan:false});
 expect(()=>options(args.slice(0,-1))).toThrow();
 for(const flags of [['--reuse-plan'],['--rescore'],['--style','film'],['--duration','96']])
   expect(()=>options([...args,...flags])).toThrow();
 const saved=replayBallot({...slate,selected:2});
 let selected=0;
 const pitches=pitchRequest({...job,duration:64},'',[],s=>{selected=s.selected;},async()=>({
   focused:job,request:{prompt:'dense',schema:{},images:['sequence-focus.jpg']}
 }),saved.selected)!;
 const replay=await pitches.select(saved.raw);
 expect(selected).toBe(2);
 expect(replay?.request?.images).toEqual(['sequence-focus.jpg']);
 const calls:string[]=[];
 const result=await edit({request:{prompt:'original',schema:{}},pitches,
   replay:{request:replay!.request,validate:()=>{},instruction:''},review:async()=>({prompt:'check',schema:{}}),
   limits:{engine:'codex',model:'gpt-6.2-sol',repairModel:'gpt-6.2-sol',budgetUsd:1,tokenBudget:60000,retries:0},
   event:()=>{},save:()=>{},apply:async()=>true,invoke:async r=>{
     calls.push(r.prompt);return {text:'{}',usage:{input:10,output:4,cost:.0001,cacheRead:0,cacheWrite:0}};
   }});
 expect(calls).toEqual(['dense','check']);
 expect(result.spent.calls).toBe(2);
});
test('a question about the current action does not promise a future reveal',()=>{
 expect(missingFollowup('還在動，沒做對嗎？','看完整示範','moment',0)).toBe(false);
 expect(missingFollowup('接著還會去哪？','看完整示範','moment',0)).toBe(true);
});
test('a short audio lead-in must stay in the source interval',()=>{
 const cue={shot:1,offset:-1.2,len:3,kind:'voice'};
 expect(soundCues.parse([cue])).toEqual([cue]);
 expect(()=>soundCues.parse([{...cue,offset:-1.6}])).toThrow();
 const shot={number:1,start:5,from:3,len:4,overlap:0,speed:1,image:false} as Parameters<typeof quoteOptions>[0];
 const lines=[{start:1.85,end:4,text:'這趟吃得很自在'}];
 const [q]=quoteOptions(shot,lines,cells[0]);
 expect(q.from).toBeLessThan(2);
 expect(quoteOptions(shot,lines,{...cells[0],start:2})).toEqual([]);
});
