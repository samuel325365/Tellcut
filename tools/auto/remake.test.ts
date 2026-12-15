import { expect, it } from 'vitest';
import type { Project } from '@tellcut/engine';
import { copySlots, remakeBrief, rewrite } from './remake.ts';
import { options } from './options.ts';
import { shiftLastShot } from './index.ts';

function example() {
  return {meta:{name:'舊片'},tracks:[{kind:'overlay',items:[
    {type:'fx.mintNotice',params:{items:'0-2|work|工作群組||週末上班嗎？|tone=light\n1-2|msg|我||收到|tone=dark'}},
    {type:'fx.mintNotice',params:{items:'0-2|moon|民間趣談||第九誡|tone=light'}},
    {type:'fx.mintHeading',params:{text:'午安',sub:'你好'}},
    {type:'fx.mintCaption',params:{text:'這句要與原聲同步'}},
    {type:'fx.autoStory',params:{text:'旅行時光',role:'title'}}
  ]}]} as unknown as Project;
}
const plan={title:'放假',copy:['要不要加班？','下週見','休息【一下】','再來上班','週末去海邊']};

it('only rewrites editable copy, including multiple related notices, without mutating the source',()=>{
  const old=example();
  const before=JSON.stringify(old);
  const {p,changes}=rewrite(old,plan);
  expect(changes).toBe(5);
  expect(copySlots(p).slots.map(s=>s.before)).toEqual(plan.copy);
  expect(copySlots(p).dialogue).toEqual(['這句要與原聲同步']);
  expect(JSON.stringify(p)).toContain('0-2|moon|民間趣談||第九誡|tone=light');
  expect(JSON.stringify(p)).toContain('0-2|work|工作群組||要不要加班？|tone=light');
  expect(JSON.stringify(old)).toBe(before);
  expect(remakeBrief(old,'test').schema.properties.copy.maxItems).toBe(5);
});
it('refuses incomplete, unchanged or syntactically unsafe notice data',()=>{
  for (const bad of ['a|b','a\nb','【z】','', '1'.repeat(50)]) {
    expect(()=>rewrite(example(),{...plan,copy:[bad,...plan.copy.slice(1)]})).toThrow();
  }
  expect(()=>rewrite(example(),{...plan,copy:[]})).toThrow();
  expect(()=>rewrite(example(),{...plan,copy:copySlots(example()).slots.map(s=>s.before)})).toThrow();
});
it('accepts a fresh local project, auto defaults, a remake and resume without a model',()=>{
  expect(options(['--input','.']).limits).toMatchObject({engine:'codex',model:'gpt-6.3-astra',repairModel:'gpt-6.1-terra'});
  expect(options(['--remake','abc','--duration','96','--aspect','9:16','--auto-check','--auto-render','--library','personal']).personal).toBe(true);
  expect(options(['--resume','only-local']).id).toBe('only-local');
});
it('routes editorial correction and local layout independently',()=>{
  expect(options(['--fix','old','--brief','改第一句']).limits.model).toBe('gpt-6.1-terra');
  expect(()=>options(['--fix','old'])).toThrow();
  expect(options(['--source-project','old']).sourceProject).toBe('old');
  expect(options(['--layout','old','--shift-last','-1.8'])).toMatchObject({layout:true,remake:'old',shiftLast:-1.8});
  expect(()=>options(['--remake','old','--shift-last','1'])).toThrow();
  expect(()=>options(['--layout','old','--brief','text'])).toThrow();
});
it('moves only the final source window and preserves the timeline length',()=>{
  const first={source:'a',start:0,end:3,in:1,speed:1};
  const last={source:'a',start:3,end:5,in:6,speed:2};
  const p={sources:{a:{kind:'video',duration:10}},tracks:[{kind:'video',items:[first,last]}]} as unknown as Project;
  expect(()=>shiftLastShot(p,1)).toThrow();
  expect(()=>shiftLastShot(p,-7)).toThrow();
  shiftLastShot(p,-1.8);
  expect(last).toMatchObject({in:4.2,start:3,end:5});
  expect(first.in).toBe(1);
});
it('rejects malformed, overbroad and ambiguous commands before creating a project',()=>{
  const cases=[['--id','../x'],['--resume','xyz'],['--budget-usd','0'],['--token-budget','NaN'],['--retries','4'],
    ['--model','unknown-model'],['--draft-only','--auto-render'],['--output','abc.jpg'],['--input','.']];
  for (const flags of cases) expect(()=>options(['--remake','demo',...flags])).toThrow();
  expect(()=>options(['--input','https://example.org/film.mp4'])).toThrow();
  expect(()=>options(['--resume','demo','--id','new'])).toThrow();
});
