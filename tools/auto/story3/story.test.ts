import {expect,test,vi} from 'vitest';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {Project,Transcript} from '@tellcut/engine';
import * as model from '../model.ts';
import * as speech from '../speech.ts';
import * as local from '../local.ts';
import * as sequence from '../sequence.ts';
import * as dialogue from '../dialogue.ts';
import * as voice from './voice-cut.ts';
import {Cut} from '../../cut/cut.ts';
import {assembleStory,timeline} from './index.ts';
import {choose,scoreIdea,weights,type Idea} from './analysis.ts';
import {remaining} from './director.ts';
import {validateScript,type Script} from './script.ts';
import {adjusted,stamp} from './index.ts';
import {options} from '../options.ts';

const lines=Array.from({length:14},(_,i)=>({n:i+1,start:i*4,end:i*4+3.9,text:'這是第'+(i+1)+'個例子'}));
const idea:Idea={topic:'準備面試',premise:'開口就卡住',turn:'換個方式練',takeaway:'每類各準備一個例子',
  quote:5,payoff:8,more:12,next:'何時報名？',weakness:'沒有更多反例',
  ranges:[{first:5,last:6,adds:'開場反差'},{first:1,last:2,adds:'練習的情境'},{first:7,last:8,adds:'實際示範'}],
  ratings:{value:4,structure:4,density:4,emotion:3,voice:4,opening:3,invitation:2}};
const script:Script={headline:'如何開口',sub:'從動機開始',cta:'何時報名才來得及？',listenFrom:11,why:'',warning:'',
  beats:idea.ranges.map((r,i)=>({first:r.first,last:r.last,point:r.adds,view:'wide',x:50,
    purpose:i===0?'hook':i===1?'turn':'payoff',cues:[{n:r.first,text:'這是示範'}]}))};

test('a quiet window cannot add an excluded word to an anchored clause',async()=>{
  const silence=vi.spyOn(dialogue,'quiet').mockImplementation(async(_,t)=>t-.15);
  try{
    const project={sources:{clip:{kind:'video',path:'clip.mp4',duration:56}}} as unknown as Project;
    const {limits}=options(['--source-project','raw']);
    const v=await timeline({project,limits,dir:'.',signal:new AbortController().signal,style:'diary',duration:27,event:vi.fn(),brief:''},
      'clip',lines,script,{},[{n:5,side:'start',phrase:'we ran'},{n:6,side:'end',phrase:'we left'}]);
    expect(v.spans[0].from).toBe(lines[4].start);
    expect(v.spans[0].len).toBeCloseTo(lines[5].end-lines[4].start);
  }finally{silence.mockRestore()}
});
test('caption rows retain English dish names as whole words',async()=>{
  const file='./voice.js';
  const [plugin]=(await import(file)).default;
  const box=()=>({style:{},appendChild:vi.fn()});
  vi.stubGlobal('document',{createElement:box});
  try{
    const params={look:'diary',wide:true,part:1,total:1,title:'旅行',sub:'食物',text:'我點了 La Inferno，真的好好吃'};
    const state=plugin.build({root:box(),W:1080,H:1920,params});
    expect(state.labels.some((el:{textContent:string})=>el.textContent.includes('Inferno'))).toBe(true);
  }finally{vi.unstubAllGlobals()}
});
test('fresh edit meters both requests, then replays without sending another prompt',async()=>{
  const base=mkdtempSync(join(tmpdir(),'story-engine-'));
  try{
    const project={sources:{clip:{kind:'video',path:'clip.mp4',duration:56}}} as unknown as Project;
    const usage={input:290,output:100,cacheRead:10,cacheWrite:0,cost:.01};
    const invoke=vi.spyOn(model,'runModel').mockRejectedValue(new Error('unexpected request'))
      .mockResolvedValueOnce({usage,text:JSON.stringify({stories:[idea,{...idea,quote:9},{...idea,more:8}]})})
      .mockResolvedValueOnce({usage,text:JSON.stringify({...script,inserts:[],anchors:[]})});
    vi.spyOn(sequence,'sequenceSheet').mockResolvedValue('sheet.jpg');
    vi.spyOn(speech,'localSpeech').mockResolvedValue({transcript:{language:'zh',segments:lines} as unknown as Transcript,hit:true});
    vi.spyOn(dialogue,'quiet').mockImplementation(async(_,t)=>t);
    vi.spyOn(Cut,'open').mockResolvedValue({save:async()=>project} as unknown as Cut);
    vi.spyOn(voice,'arrangeVoice').mockImplementation(()=>{});
    vi.spyOn(local,'runTool').mockResolvedValue('ok');
    const o=options(['--source-project','raw','--story-engine','3','--library','project','--duration','27']);
    const event=vi.fn();
    const run=async(id:string,storyScript?:string,brief='')=>{
      const dir=join(base,id);
      mkdirSync(join(dir,'auto'),{recursive:true});
      writeFileSync(join(dir,'project.json'),JSON.stringify(project));
      return assembleStory({...o,id,storyScript,polishDraft:id==='third'},{dir,project,duration:27,brief,style:'film',limits:o.limits,event,signal:new AbortController().signal});
    };
    const result=await run('first');
    expect(result.spent).toEqual({tokens:800,usd:.02,calls:2,missing:0});
    expect(event).toHaveBeenCalledWith('meter',result.spent);
    expect(invoke.mock.calls[0][0].prompt).toContain(lines.at(-1)!.text);
    expect(invoke.mock.calls[1][0].images).toEqual(['sheet.jpg']);
    const path=join(base,'first','auto','story-script.json');
    expect((await run('second',path)).spent.calls).toBe(0);
    expect(readFileSync(join(base,'first','voice-plan.json'),'utf8')).toBe(readFileSync(join(base,'second','voice-plan.json'),'utf8'));
    const refreshed=await run('third',path);
    expect(refreshed.spent.tokens).toBe(0);
    await expect(run('changed',path,'新指示')).rejects.toThrow(/已變更/);
    expect(invoke).toHaveBeenCalledTimes(2);
  }finally{
    vi.restoreAllMocks();
    rmSync(base,{recursive:true,force:true});
  }
});

test('rejects the strongest numerical pitch if it gives away the long answer',()=>{
  const spoiler={...idea,more:6,ratings:{...idea.ratings,opening:4,invitation:4}};
  const weak={...idea,ratings:{...idea.ratings,value:1}};
  expect(Object.values(weights).reduce((a,b)=>a+b)).toBe(100);
  expect(choose({stories:[spoiler,weak,idea]},lines,27).selected).toBe(3);
  expect(()=>choose({stories:[spoiler,weak,{...idea,payoff:11}]},lines,27)).toThrow(/沒有可剪/);
  expect(scoreIdea(idea,lines,96).flags).toContain('原音不足，建議縮短');
});
test('validates time, off-screen evidence, actual payoff and captions after a flashback',()=>{
  expect(validateScript(script,idea,lines,27)).toEqual(script);
  expect(()=>validateScript({...script,listenFrom:7},idea,lines,27)).toThrow(/保留/);
  expect(()=>validateScript(script,idea,lines,33)).toThrow(/整句/);
  const missing=structuredClone(script);
  missing.beats[2].last=7;
  expect(()=>validateScript(missing,idea,lines,27)).toThrow(/收穫/);
  const dup=structuredClone(script);
  dup.beats[2].cues.push({n:7,text:'重複'});
  expect(()=>validateScript(dup,idea,lines,27)).toThrow(/依序/);
});
test('bounded word boundary refinements leave transcript evidence untouched',()=>{
  expect(adjusted(lines,{'2.start':4.1})[1].start).toEqual(4.1);
  expect(lines[1].start).toBe(4);
  expect(()=>adjusted(lines,{'2.start':3})).toThrow(/重疊/);
  expect(()=>adjusted(lines,{'2.end':10})).toThrow(/1.5/);
  expect(stamp(1547.9)).toBe('25:47');
});
test('replay only applies to Story Engine 3 and both model stages share limits',()=>{
  const base=['--source-project','raw'];
  expect(options(base).story3).toBe(false);
  expect(()=>options([...base,'--story-engine','3','--polish-draft'])).toThrow(/story-script/);
  expect(()=>options([...base,'--story-engine','3','--story-candidates','x','--story-script','y'])).toThrow(/併用/);
  expect(()=>options([...base,'--story-script','story.json'])).toThrow(/版本 3/);
  const o=options([...base,'--story-engine','3']);
  expect(o.story3).toBe(true);
  expect(()=>options([...base,'--story-engine','3','--reuse-plan'])).toThrow(/新剪/);
  expect(()=>remaining(o.limits,[{role:'assistant',time:0,model:o.limits.model,engine:'codex'}])).toThrow(/用量/);
});
