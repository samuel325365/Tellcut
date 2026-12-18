import {expect,test} from 'vitest';
import {choosePitch,tighten,verifyAnchors} from './pitches.ts';
import {screenDialogue} from './dialogue.ts';
import {quoteOptions} from './location-audio.ts';
import {restoreTimes} from './context-speech.ts';
import {scoreStory} from './story-score.ts';
import {direct} from './playbook.ts';
import {missingFollowup} from './continuity.ts';
import {speechRisk} from './screen.ts';

test('either local speech pass vetoes a supposed sound effect',()=>{
  expect(speechRisk('I thought carbs would',[],100,104)).toBe(true);
  expect(speechRisk('',[{start:103,end:105}],100,104)).toBe(true);
  expect(speechRisk('',[{start:90,end:92}],100,104)).toBe(false);
});

test('the final rewrite may not invent an unseen next stop',()=>{
  expect(missingFollowup('晚餐後還去哪？','看長片接飯後行程','none',0)).toBe(true);
  expect(missingFollowup('從邊走邊吃到自己做','回長片看完整晚餐','none',0)).toBe(false);
  expect(missingFollowup('然後去哪？','回長片看下一站','moment',2)).toBe(false);
});

const cells=Array.from({length:30},(_,i)=>({start:i*10,span:10,id:'cam',image:false}));
const job={cells,duration:48,style:'film' as const,key:'fee123',evidence:cells.map(()=>({left:3.4,right:3.4,motion:2,db:-17}))};
const idea=(n:number)=>({
  setup:n,response:n+3,reserve:n+4,angle:'觀點'+n,question:'問題'+n,discovery:'現場說法',unresolved:'未解問題',
  rating:{before:n+1,turn:n+2,thread:2,progress:2,contrast:2,reaction:2,loop:2,answer:2,proof:'前後出現落差'}
});
const ideas=[idea(1),{...idea(6),rating:{...idea(6).rating,reaction:1}},{...idea(11),response:12,rating:{...idea(11).rating,before:14}}];
const coverage=[{core:[1,1,2,3,4,5,91],bridge:[]},{core:[6,7,8,9,11,12,13,14,15,16,17,18],bridge:[12,17]},{core:[11,12,13,14,15,16,17,18,19,20],bridge:[]}];
test('adequate coverage outranks a high self rating and backwards reactions',()=>{
  const result=choosePitch({ideas,coverage},30,job);
  expect(result.selected).toBe(2);
  expect(result.entries[0].core).toEqual([1,2,3,4]);
  expect(result.entries[1].bridge).toEqual([]);
  expect(result.entries[2].reasons.join()).toContain('逆序');
  expect(choosePitch({ideas,coverage:coverage.map(()=>({core:[],bridge:[]}))},30,job).fallback).toBe(true);
});
test('pruning keeps the opener, hero, anchor order, duration and source boundaries',()=>{
  const winner=choosePitch({ideas,coverage},30,job).entries[1];
  const beats=[[6,7],[8,9,14,12,13,11],[15,16,17,18,19,20]].map((picks,i)=>({
    picks,hero:picks[0],line:'段落'+i,top:true,purpose:['hook','build','open'][i],accent:'cut',evidence:'轉折'
  }));
  const raw={title:'標題',cta:'回長片看',premise:'主線',review:'通過',focus:[],reserve:10,beats};
  const {cut,removed,reordered}=tighten(job,raw,winner);
  expect(removed).toEqual([19,20]);
  expect(reordered).toEqual([2]);
  expect(beats[1].picks[2]).toBe(14);
  verifyAnchors(winner.idea,cut);
  expect(direct(job,cut,'').sections.reduce((s,b)=>s+b.len,0)).toBeCloseTo(48);
});
test('when all options are weak prefer a filmable process over a short comparison',()=>{
  const broad={...ideas[1],rating:{...ideas[1].rating,answer:0}};
  const result=choosePitch({ideas:[ideas[0],broad,ideas[2]],coverage},30,{...job,duration:66});
  expect(result.fallback).toBe(true);
  expect(result.selected).toBe(2);
  expect(result.entries[0].score.total).toBeGreaterThan(result.entries[1].score.total);
});
test('a dialogue turn and its continuation must be quoted from the correct lines',()=>{
  const score=scoreStory(idea(1).rating,{order:[1,2,3],continuation:true});
  const transcript={lines:['這個問題','原本以為','後來發現真相'],after:'那天他改變主意'};
  const proof={turnQuote:'後來發現',afterQuote:'改變主意'};
  const result=screenDialogue([score,score],1,[{...proof,turnQuote:'原本以為'},proof],[transcript,transcript]);
  expect(result.result.selected).toBe(2);
  expect(result.reasons[0].join()).toContain('引文');
  expect(screenDialogue([score],1,[{...proof,afterQuote:'杜撰原文'}],[transcript]).fallback).toBe(true);
});
test('time mapping rejects truncated edges and restores source clocks after separators',()=>{
  const lines=restoreTimes({language:'zh',segments:[{start:.02,end:1,text:'切頭'},{start:8,end:9.3,text:'切尾'},{start:10,end:12,text:'第二鏡'}]},cells.slice(0,2));
  expect(lines).toHaveLength(1);
  expect(lines[0].start).toBeCloseTo(10.9);
  expect(lines[0].end).toBeCloseTo(12.9);
});
const shot={id:'cam',number:1,image:false,start:14,from:3,len:4,overlap:0,speed:1,x:.5,y:.5};
test('an unbroken sentence can prelap the cut but cannot bleed past the shot or into another cell',()=>{
  const line={start:2.6,end:5.5,text:'我本來想轉系'};
  const [q]=quoteOptions(shot,[line],cells[0]);
  expect(q.from).toBeLessThan(shot.from);
  expect(q.to).toBeGreaterThan(line.end);
  expect(quoteOptions(shot,[line],{...cells[0],start:3})).toEqual([]);
  expect(quoteOptions(shot,[{...line,end:7.2}],cells[0])).toEqual([]);
  expect(quoteOptions({...shot,speed:.85},[line],cells[0])).toEqual([]);
});
test('skip short fragments, dangling clauses and speech with no boundary',()=>{
  for(const text of ['就是','這件事是因為','We should go to','按讚訂閱本頻道']){
    expect(quoteOptions(shot,[{start:3,end:5,text}],cells[0])).toEqual([]);
  }
  expect(quoteOptions(shot,[{start:1,end:3.5,text:'前面那句'},{start:3.51,end:5,text:'從中間開始'}],cells[0])).toEqual([]);
});
