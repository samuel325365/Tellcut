import { expect,test,vi } from 'vitest';
import { options } from './options.ts';
import { edit } from './plan.ts';
import { scoreStory,rankStories,unsupportedClaim,storyResult } from './story-score.ts';
import { direct } from './playbook.ts';
import { contextWindows } from './context-speech.ts';

const strong={before:7,turn:2,thread:2,progress:2,contrast:2,reaction:2,loop:2,answer:2,proof:'想練英文，追劇卻只關心劇情，該怎麼練？'};
const media={order:[7,2,10],continuation:true};
test('anchors must exist in playback order, not in increasing source order',()=>{
  expect(scoreStory(strong,media).total).toBe(100);
  for(const patch of [{turn:0},{before:1},{before:10},{turn:7},{proof:''},{contrast:0}]){
    expect(scoreStory({...strong,...patch},media).turn).toBe(0);
  }
});
test('an unrelated question or disclosed ending cannot win on drama alone',()=>{
  const safe=scoreStory({...strong,thread:1,progress:1,reaction:0,contrast:0},media);
  const unsafe=[scoreStory({...strong,loop:0},media),scoreStory({...strong,answer:0},media),
    scoreStory({...strong,thread:0},media),scoreStory(strong,{...media,disclosed:true}),
    scoreStory(strong,{...media,continuation:false}),scoreStory(strong,{...media,unsupported:true})];
  expect(unsafe.every(s=>s.loop===0)).toBe(true);
  expect(rankStories([...unsafe,safe]).selected).toBe(unsafe.length+1);
  expect(rankStories([safe,safe],1).selected).toBe(2);
  expect(storyResult.safeParse({...rankStories([safe]),selected:2}).success).toBe(false);
});
test('avoid repeated questions and generic invitations',()=>{
  const s=scoreStory(strong,{...media,copy:['什麼？','誰？','哪裡？','點開長片接著看']});
  expect(s.main).toBe(75);expect(s.loop).toBe(75);
});
test('repeating two subjects through most captions reduces the progression score',()=>{
  const copy=['提魚後手往哪','手先停在魚頭','紅桶先接住魚','手退了，魚還在盤裡','','魚沒換位置，手又靠近','魚留在砧板，手先移開','看紅桶邊另一隻手'];
  expect(scoreStory(strong,{...media,copy}).main).toBe(75);
  expect(scoreStory(strong,{...media,copy:['開場','手握車票','手心冒汗','手指停在門口','手一揮就道別','看下去']}).main).toBe(100);
});
test('additional speech stays within the held-out clip',()=>{
  const cell={id:'a',span:9,start:100,image:false};
  expect(contextWindows(cell).map(c=>[c.start,c.span])).toEqual([[100,3],[103,3],[106,3]]);
  expect(contextWindows({...cell,image:true})).toEqual([]);
  expect(contextWindows({...cell,span:3})).toEqual([]);
});
test('a mention is not a demonstration, a quote must be from the withheld source',()=>{
  const audio='不用動因為它現在心跳在跳';
  expect(unsupportedClaim(['怎麼看心跳'],{kind:'reason',quote:'心跳在跳'},audio)).toBe(true);
  expect(unsupportedClaim(['怎麼看心跳'],{kind:'method',quote:'先看魚鰓'},audio)).toBe(true);
  expect(unsupportedClaim(['為什麼不用動'],{kind:'reason',quote:'因為它現在心跳在跳'},audio)).toBe(false);
  expect(unsupportedClaim(['哪款更好吃'],{kind:'comparison',quote:'this one was better'},'This one was better than that')).toBe(false);
  expect(unsupportedClaim(['看完整過程'],{kind:'none',quote:''},'')).toBe(false);
});
test('reserved footage cannot also appear on the timeline',()=>{
  const cells=Array.from({length:10},(_,i)=>({id:'a',image:false,span:7,start:i*7}));
  const job={cells,key:'12345',duration:24,style:'film' as const,evidence:cells.map(()=>({left:3,right:3,db:-15,motion:4}))};
  const beats=['hook','turn','open'].map((purpose,i)=>({purpose,picks:[3*i+1,3*i+2,3*i+3],hero:3*i+2,top:true,
    line:'',accent:'cut',evidence:'seen'}));
  const draft={title:'追劇',cta:'長片',review:'',premise:'戲',beats,focus:[],reserve:10};
  expect(direct(job,draft,'').sections).toHaveLength(3);
  expect(()=>direct(job,{...draft,reserve:8},'')).toThrow(/reserve/);
});
test('rescore requires a source and cannot turn a free local replay into a model request',()=>{
  expect(()=>options(['--input','.','--rescore'])).toThrow(/rescore/);
  expect(()=>options(['--source-project','old','--reuse-plan','--rescore'])).toThrow(/rescore/);
  expect(options(['--source-project','old','--rescore','--media-context']).rescore).toBe(true);
});
test('standalone review validates the response and charges only a review',async()=>{
  const save=vi.fn();
  const result=await edit({stage:'review',request:{prompt:'test',schema:{},finish:v=>({accepted:v})},
    limits:{engine:'codex',model:'gpt-6.2-sol',repairModel:'gpt-6.2-sol',budgetUsd:.1,tokenBudget:30000,retries:0},
    apply:async p=>p,save,event:()=>{},invoke:async()=>({text:'42',usage:{input:20,output:4,cacheRead:0,cacheWrite:0,cost:.00008}})});
  expect(result.summary).toEqual({accepted:42});
  expect(result.spent.calls).toBe(1);
  expect(save.mock.calls[0][0][0].stage).toBe('review');
});
