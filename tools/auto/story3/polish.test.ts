import {expect,test} from 'vitest';
import type {Transcript} from '@tellcut/engine';
import type {Idea} from './analysis.ts';
import {fitsDuration} from './script.ts';
import type {Script} from './script.ts';
import {protectQuestion,wordEdges,withWordEdges,englishTail,insertOptions,polishWords,selectCovers} from './polish.ts';

const lines=Array.from({length:90},(_,i)=>({n:i+1,start:i*2,end:i*2+1.9,text:'第'+i+'行'}));
const idea={ranges:[{first:9,last:12},{first:25,last:27},{first:56,last:61}],more:42} as Idea;
function script():Script{
  return {listenFrom:39,beats:[{first:9,last:12,cues:[{n:9,text:'「他們剛端出來」'},{n:10,text:'好好吃！！'},{n:12,text:'等一下我也想點這一份'}]}]} as Script;
}
test('a subframe rounding difference should not trigger a paid repair',()=>{
  expect(fitsDuration(86.39,96)).toBe(true);
  expect(fitsDuration(86.35,96)).toBe(false);
  expect(fitsDuration(94.11,96)).toBe(true);
  expect(fitsDuration(94.14,96)).toBe(false);
});
test('alternate pictures are sourced outside the original selects and reserved answer',()=>{
  const samples=insertOptions(idea,lines,180);
  expect(samples.length).toBeGreaterThan(0);
  for(const c of samples){
    expect(c.from).toBeGreaterThanOrEqual(0);
    expect(c.to).toBeLessThanOrEqual(180);
    for(const [lo,hi] of [[16,23.9],[48,53.9],[68,89.9],[110,121.9]])
      expect(c.to<=lo||c.from>=hi).toBe(true);
  }
  const i=samples.findIndex(s=>s.to-s.from>9);
  expect(selectCovers([{first:9,option:i+1}],samples,script(),lines,42)).toEqual({9:samples[i].from});
});
test('reject a cutaway outside the contact sheet, too short, overlapping or reused',()=>{
  const item={first:9,option:1};
  for(const options of [[],[{from:0,to:6}],[{from:18,to:40}],[{from:72,to:100}]])
    expect(()=>selectCovers([item],options,script(),lines,42)).toThrow();
  expect(()=>selectCovers([item,item],[{from:0,to:12}],script(),lines,42)).toThrow();
});
test('trim an English connector only when the transcript and word clocks agree',()=>{
  const line={n:1,start:10,end:14,text:'it was lovely also'};
  const word={word:' also',start:13.32,end:14};
  expect(englishTail(line,[word])).toBe(13.32);
  expect(englishTail({...line,text:'it was lovely also.'},[word])).toBeUndefined();
  expect(englishTail(line,[{...word,end:13.8}])).toBeUndefined();
  expect(englishTail(line,[])).toBeUndefined();
  expect(englishTail({...line,text:'我要點餐'},[word])).toBeUndefined();
});
test('word anchors keep a complete clause and reject invented or ambiguous fragments',()=>{
  const transcript={segments:[{words:['and','then','we','ran','and','we','left'].map((word,i)=>({
    word,start:16+i*.25,end:16+(i+1)*.25
  }))}]} as unknown as Transcript;
  const start={n:9,side:'start' as const,phrase:'we ran'};
  const edges=wordEdges(transcript,lines,script(),[start]);
  expect(edges).toEqual({'9.start':16.5});
  expect(withWordEdges(lines,edges)[8].start).toBe(16.5);
  expect(lines[8].start).toBe(16);
  for(const phrase of ['we','we walked','then ran'])expect(()=>wordEdges(transcript,lines,script(),[{...start,phrase}])).toThrow();
  expect(()=>wordEdges(transcript,lines,script(),[{...start,n:10}])).toThrow();
  expect(()=>withWordEdges(lines,{'9.start':15})).toThrow();
});
test('a generic reference to a business cannot justify promising its name',()=>{
  const plan={...script(),cta:'她喜歡哪家餐廳？'};
  const linesWithFood=structuredClone(lines);
  linesWithFood[40].text='we came back to this restaurant';
  const story={...idea,next:'旅行期間，她喜歡哪種料理？'};
  expect(protectQuestion(plan,story,linesWithFood)?.previous).toBe('她喜歡哪家餐廳？');
  expect(plan.cta).toEqual(story.next);
  expect(protectQuestion(plan,story,linesWithFood)).toBeUndefined();
});
test('short translated bursts merge without moving their first cue or crossing a beat',()=>{
  const plan=script(),timed=structuredClone(lines);
  timed[8].start=17.65;
  expect(polishWords(plan,timed)).toHaveLength(1);
  expect(plan.beats[0].cues).toEqual([{n:9,text:'他們剛端出來，好好吃！'},{n:12,text:'等一下我也想點這一份'}]);
});
