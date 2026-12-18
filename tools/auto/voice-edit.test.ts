import {test,expect} from 'vitest';
import {speechBounds} from './dialogue.ts';
import {restoreTimes,phraseLines} from './context-speech.ts';
import {quoteOptions} from './location-audio.ts';
import {quietPoint,storyVoices} from './voice-edit.ts';
import {directEvidence} from './direction.ts';
import {choosePitch} from './pitches.ts';
import {locateQuote,resolveQuotes} from './voice-range.ts';

const cell={start:10,span:9,image:false,id:'v'};
const shot={number:1,start:6,from:12,len:5,speed:1,overlap:0,x:.5,y:.5,id:'v',image:false};
const words=[{start:0,end:1.2,word:'cut in'},{start:1.6,end:2.5,word:'I really'},
 {start:2.55,end:3.4,word:' enjoyed it.'},{start:3.53,end:4.3,word:' Next'},
 {start:6,end:8.97,word:'unfinished'},{start:9.9,end:11,word:'Other scene.'}];

test('continuous speech recovery accepts only complete consecutive words inside the usable shot',()=>{
 const passage={shot:4,lo:1.25,hi:4.2,words};
 const q=locateQuote(passage,'I REALLY enjoyed it')!;
 expect(q).toMatchObject({shot:4,wordAligned:true,text:'I really enjoyed it.'});
 expect(q.from).toBeGreaterThan(1.25);
 expect(q.to).toBeLessThan(3.53);
 for(const line of ['really enjoyed it','I enjoyed it','I really enjoyed it. Next','cut in I really','Other scene.'])
   expect(locateQuote(passage,line)).toBeUndefined();
 expect(resolveQuotes([passage],[{shot:9,verbatim:q.text}])).toEqual([]);
 expect(locateQuote({...passage,lo:1.8},q.text)).toBeUndefined();
});

test('words across a sampling join never become a sentence and only complete clauses can play',()=>{
 const lines=restoreTimes({language:'en',segments:[{start:0,end:11,text:'joined',words}]},[cell,{...cell,start:38}]);
 expect(lines.at(-1)!.start).toBeCloseTo(38.3);
 expect(lines[0].text).toBe('cut in');
 const options=quoteOptions(shot,lines,cell);
 expect(options.some(q=>q.text==='I really enjoyed it.'&&q.to<=13.53)).toBe(true);
 expect(options.some(q=>/cut in|unfinished|Other scene/.test(q.text))).toBe(false);
 expect(phraseLines(words,6,9)[0].cutOut).toBe(true);
});
test('quiet cut seeks a local dip without crossing into the following speech',()=>{
 const pcm=Buffer.alloc(16000);
 for(let i=0;i<8000;i++)pcm.writeInt16LE(i>4200&&i<4600||i>=5000?0:12000,2*i);
 expect(quietPoint(pcm,0,.59,.45,.6)).toBeCloseTo(.56,2);
 expect(quietPoint(pcm,0,.7,.60,.61)).toBeLessThanOrEqual(.61);
});
test('dialogue edges never borrow an answer or drop spoken time',()=>{
 const segments=[{start:0,end:4,text:'之前'},{start:4.1,end:7,text:'為什麼'},{start:7.08,end:8,text:'答案'}];
 expect(speechBounds({language:'zh',segments},4.05,7.04,9)).toEqual({start:[4,4.1],stop:[7,7.08]});
});
const job={cells:Array(6).fill(cell),evidence:Array(6).fill({motion:3,db:-25,left:4,right:4}),
  style:'film' as const,duration:20,key:'123456',lines:['我原本不敢上台','我終於敢上台了','第一場表演','','','']};
const idea={setup:1,response:4,reserve:5,angle:'第一次',question:'會上台嗎',discovery:'改變了',unresolved:'後來呢',
 rating:{before:2,turn:3,thread:2,progress:2,contrast:2,reaction:2,loop:2,answer:2,proof:'改變'}};
const entry=choosePitch({ideas:[idea,idea,idea]},6,job).entries[0];
test('distinguish a new reason or evaluation from a payoff already in the edit',()=>{
 expect(directEvidence(job,entry,'我終於敢上台了').evidence).toBeUndefined();
 expect(directEvidence(job,entry,'因為家人也在台下').evidence?.kind).toBe('reason');
 expect(directEvidence(job,entry,'It was the best night of the trip.').evidence?.kind).toBe('opinion');
});
test('a verified turning point comes first, without fabricating cues from the withheld quote',()=>{
 const d={...directEvidence(job,entry,'我最喜歡最後的掌聲'),pivot:'終於上台表演'};
 const q={shot:1,from:2,to:4,text:'今天出發',pause:.3};
 const q2={...q,shot:3,text:'後來我終於上台表演'};
 expect(storyVoices([q,q2],[1,1,0,12],d)).toEqual([q2,q]);
 expect(storyVoices([q,q2],[1],{...d,pivot:'沒有在原音中'})).toEqual([q]);
 expect(storyVoices([q,q2],[1,2],{...d,evidence:{line:q2.text,rank:4,known:false,kind:'moment'}})).toEqual([q]);
});
