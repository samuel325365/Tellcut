import {expect,test} from 'vitest';
import {availableWindow,dialogueHook,storyHook} from './hook.ts';
import type {StoryCut} from './fresh-cut.ts';
import type {DialogueCut} from './dialogue-cut.ts';
import {fixFraming} from './fresh.ts';
import {parseProject} from '@tellcut/engine';

function example(){
  return {title:'木頭成了家具',cta:'回長片看後續',sections:[
    {text:'木頭成了家具',shots:[{id:'x',from:10,len:5,speed:1,number:1,detail:{kind:'voice',offset:0,len:4}}]},
    {purpose:'open',text:'回長片看後續',shots:[]}
  ]} as StoryCut;
}
test('held-out material cannot overlap the final video, even at a different speed',()=>{
  const plan=example();
  expect(availableWindow(plan,{id:'x',start:15,span:6})).toBe(true);
  plan.sections[0].shots[0].speed=2;
  expect(availableWindow(plan,{id:'x',start:15,span:6})).toBe(false);
  expect(availableWindow(plan,{id:'y',start:15,span:6})).toBe(true);
});
test('a related definition invites a question, not a spoiler or an unrelated claim',()=>{
  const plan=example();
  const value={reserve:3,support:{kind:'none'}};
  expect(storyHook(plan,value,'交通的關鍵是速度',88,true)).toBeUndefined();
  const rec=storyHook(plan,value,'家具的關鍵是榫卯',88,true);
  expect(rec?.after).toBe('家具的關鍵是什麼？');
  expect(plan.continueAt).toBe('01:28');
  expect(plan.sections.at(-1)?.text).not.toContain('榫卯');
});
test('unmatched quotes and answers already played cannot generate a new hook',()=>{
  const plan=example();
  const v={reserve:5,support:{kind:'moment',quote:'只有這個適合'},storyScore:{selected:1,scores:[{evidence:{proof:'木頭→桌椅→哪個適合？'}}]}};
  expect(storyHook(plan,v,'這段不包含解答',6,true)).toBeUndefined();
  expect(storyHook(plan,{...v,continuity:{quotes:[{shot:1,text:'只有這個適合'}]}},'只有這個適合',6,true)).toBeUndefined();
});
test('dialogue uses the selected continuation and rejects a change of topic',()=>{
  const p={pick:1,notes:['先看題目'],cta:'接著聽',to:69} as DialogueCut;
  const v={links:[{relation:'shift'}],ideas:[{unresolved:'題型很多，怎麼辦？'}],proofs:[{afterQuote:'先歸納出幾大類'}]};
  expect(dialogueHook(p,v)).toBeUndefined();
  v.links[0].relation='answer';
  expect(dialogueHook(p,{...v,screening:{fallback:true}})).toBeUndefined();
  expect(dialogueHook(p,v)?.stamp).toBe('01:09');
  expect(p.cta).toBe('考題該怎麼分類？');
});
test('an obstructed 2.0 overlay triggers the same second pass as legacy labels',()=>{
  const crop={from:{x:.5,y:.5,zoom:1},to:{x:.5,y:.5,zoom:1}};
  const p=parseProject({version:1,meta:{name:'test',width:1080,height:1920,fps:30,duration:6,plugins:[],
    mix:{master:.9,compressor:{threshold:-14,ratio:3,attack:.01,release:.2},reverb:{seconds:1.6,send:.35}}},
    sources:{a:{path:'a.mp4',width:1920,height:1080,kind:'video',duration:18}},media:{},grids:[],
    tracks:[{id:'v1',kind:'video',magnetic:true,items:[0,3].map(start=>({id:'a'+start,start,end:start+3,source:'a',in:start,speed:1,crop}))},
      {id:'text',kind:'overlay',items:[{id:'t',start:4,end:5,type:'fx.b2Marker',params:{look:'diary',anchor:0,top:false}}]}]});
  expect(fixFraming(p,[],[4])).toEqual([1]);
  expect(p.tracks.find(t=>t.id==='bgv')?.items).toHaveLength(1);
  expect(p.tracks.find(t=>t.kind==='overlay')!.items[0].params.anchor).toBe(252);
});
