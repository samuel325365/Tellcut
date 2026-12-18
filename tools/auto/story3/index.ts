import {copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {libraryRoot,projectHash} from '@tellcut/media-node';
import {Cut} from '../../cut/cut.ts';
import {PROJECTS_DIR} from '../../project-arg.ts';
import {json,runTool} from '../local.ts';
import {edit,LocalFailure,totals,type Receipt} from '../plan.ts';
import {prepareRecording,recordings,recentBeds} from '../soundtrack.ts';
import {quiet} from '../dialogue.ts';
import type {Options} from '../options.ts';
import {round,type Line} from './analysis.ts';
import {pitches,remaining,type Job} from './director.ts';
import {scriptSchema,scriptRequest,validateScript,type Script} from './script.ts';
import {protectQuestion,refineAudio,safeFrames,polishWords,wordEdges,withWordEdges,type Anchor} from './polish.ts';
import {applyReview,reactionRequest,reviewSet} from './reaction.ts';
import {pickAccent} from './accent.ts';
import {arrangeVoice,type VoicePlan} from './voice-cut.ts';

const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'));
const folder=dirname(fileURLToPath(import.meta.url));
export function stamp(t:number){
  return [Math.floor(t/60),Math.floor(t%60)].map(x=>String(x).padStart(2,'0')).join(':');
}
export async function timeline(job:Job,source:string,lines:Line[],script:Script,covers:Record<string,number>={},anchors:Anchor[]=[]){
  const {dir,style,signal,duration,project}=job;
  const src=project.sources[source],file=resolve(dir,src.path);
  const spans:VoicePlan['spans']=[],cards:VoicePlan['cards']=[];
  let cursor=0;
  for(const [i,b] of script.beats.entries()){
    const a=lines[b.first-1].start,z=lines[b.last-1].end;
    const wide=style==='dialogue'||b.view!=='portrait',medium=style!=='dialogue'&&b.view==='medium',x=b.x/100;
    const picture=covers[b.first];
    const prev=script.beats[i-1],s=spans.at(-1);
    const continuous=prev&&s&&!anchors.some(e=>(e.side==='start'&&e.n===b.first)||(e.side==='end'&&e.n===prev.last))&&prev.last+1===b.first&&Math.abs(a-lines[prev.last-1].end)<.45&&
      s.wide===wide&&s.medium===medium&&s.x===x&&picture===undefined&&s.picture===undefined;
    // A pause before a word-level cut may belong to a discarded clause.
    const fixedIn=anchors.some(e=>e.n===b.first&&e.side==='start');
    const fixedOut=anchors.some(e=>e.n===b.last&&e.side==='end');
    const from=continuous?s.from:fixedIn?a:await quiet(file,a,src.duration,signal,[Math.max(lines[b.first-2]?.end??0,a-.19),a+.04]);
    const to=fixedOut?z:await quiet(file,z,src.duration,signal,[z-.03,Math.min(lines[b.last]?.start??src.duration,z+.19)]);
    const at=continuous?s.at:cursor,len=round(to-from);
    if(picture!==undefined&&(!Number.isFinite(picture)||picture<0||picture+len>src.duration))throw new LocalFailure('替代畫面超出原片');
    if(continuous)s.len=len;
    else spans.push({from,at,len,wide,medium,x,gain:0,picture});
    for(const cue of b.cues){
      const time=cue.n===b.first&&!continuous?at:round(at+lines[cue.n-1].start-from);
      cards.push({at:time,len:0,part:i+1,point:b.point,text:cue.text,wide});
    }
    cursor=round(at+len);
  }
  for(const [i,c] of cards.entries()){
    c.len=round((cards[i+1]?.at??cursor)-c.at);
    if(c.len<.05)throw new LocalFailure('字幕時間重疊，請檢查第 '+c.part+' 段');
  }
  const hold=duration-cursor;
  const length=hold>=2.1&&hold<=5.5?duration:Math.ceil((cursor+3.6)*30)/30;
  return {style,source,headline:script.headline,sub:script.sub,cta:script.cta,
    stamp:stamp(lines[script.listenFrom-1].start),spans,cards,speechEnd:cursor,duration:length};
}
// Replay can correct local ASR word boundaries without rewriting the transcript.
export function adjusted(lines:Line[],edits:Record<string,number>){
  const fixed=lines.map(l=>({...l}));
  for(const [field,time] of Object.entries(edits)){
    const m=/^([1-9]\d*)\.(start|end)$/.exec(field);
    const l=m&&fixed[Number(m[1])-1],side=m?.[2]==='start'?'start':'end';
    if(!l||!Number.isFinite(time)||time<0||Math.abs(l[side]-time)>1.5)
      throw new LocalFailure('剪點校正限原時間前後 1.5 秒');
    l[side]=time;
  }
  if(fixed.some((l,i)=>l.start>=l.end||i>0&&l.start<fixed[i-1].end-.12&&
    (l.start!==lines[i].start||fixed[i-1].end!==lines[i-1].end)))
    throw new LocalFailure('校正後的剪點重疊');
  return fixed;
}
export async function assembleStory(o:Options,job:Job){
  const {dir,style,event,signal,limits,duration}=job;
  const auto=join(dir,'auto'),version=()=>projectHash(readFileSync(join(dir,'project.json'),'utf8'));
  const before=version();
  let messages:Receipt[]=[];
  function save(r:Receipt[]){
    messages=r;
    json(join(auto,'usage.json'),{messages:r,totals:totals(r)});
  }
  save([]);
  const reuse=o.storyScript&&dirname(o.storyScript);
  if(reuse&&!existsSync(join(reuse,'story-candidates.json')))throw new LocalFailure('缺少同目錄 story-candidates.json');
  const {source,lines,result,transcript}=await pitches(job,save,reuse?join(reuse,'story-candidates.json'):o.storyCandidates);
  const {story}=result.best,key=read(join(auto,'story-candidates.json')).key;
  let anchors:Anchor[]=[];
  let script:Script,covers:Record<string,number>={},edits:Record<string,number>={},timed=lines;
  if(o.storyScript&&reuse){
    const data=read(o.storyScript);
    if(data.key!==key)throw new LocalFailure('腳本與候選版本不符');
    script=scriptSchema.parse(data.script);
    anchors=data.anchors??[];
    edits=data.edits??{};
    timed=adjusted(withWordEdges(lines,wordEdges(transcript,lines,script,anchors)),edits);
    if(timed.at(-1)!.end>job.project.sources[source].duration)throw new LocalFailure('剪點超出影片');
    script=validateScript(data.script,story,timed,duration);
    covers=data.covers??{};
    const sheet=join(reuse,'sequence-talk.jpg');
    if(existsSync(sheet))copyFileSync(sheet,join(auto,'sequence-talk.jpg'));
  }else{
    const request=await scriptRequest(job,source,story,lines,transcript),prior=[...messages];
    const review=await edit({request,limits:remaining(limits,prior),signal,stage:'review',
      event:(phase,info)=>event(phase,phase==='meter'?totals(messages):info),
      save:r=>save([...prior,...r]),apply:async plan=>{
        const result=plan as ReturnType<typeof request.finish>;
        const {script,anchors}=result;
        const words=withWordEdges(lines,wordEdges(transcript,lines,script,anchors));
        const edits=await refineAudio(job,source,transcript,script,words);
        const timed=adjusted(words,edits);
        validateScript(script,story,timed,duration);
        return {result,timed,edits};
      }});
    const decision=review.summary.result;
    anchors=decision.anchors;
    script=structuredClone(decision.script);
    covers=decision.covers;
    json(join(auto,'story-first-draft.json'),{key,...decision});
    ({timed,edits}=review.summary);
  }
  if(!o.storyScript||o.polishDraft){
    const question=protectQuestion(script,story,timed);
    const captions=polishWords(script,timed);
    const frames=await safeFrames(job,source,script,timed,covers);
    validateScript(script,story,timed,duration);
    json(join(auto,'polish.json'),{version:1,captions,edits,covers,frames,anchors,question});
  }
  json(join(auto,'story-script.json'),{key,script,covers,edits,anchors});
  const body=await timeline(job,source,timed,script,covers,anchors);
  let review:ReturnType<typeof applyReview>|undefined;
  if(body.spans.some(s=>s.picture!==undefined)){
    const set=reviewSet(body,story,timed,job.project.sources[source].duration,script.listenFrom);
    const past=reuse&&join(reuse,'reaction-plan.json');
    if(!reuse||o.reactionReview){
      const request=await reactionRequest(job,source,set),prior=[...messages];
      const check=await edit({request,limits:remaining(limits,prior),signal,stage:'review',
        event:(phase,info)=>event(phase,phase==='meter'?totals(messages):info),
        save:r=>save([...prior,...r]),apply:async raw=>applyReview(body,set,raw)});
      review=check.summary;
    }else if(past&&existsSync(past)){
      const cached=read(past);
      if(cached.signature!==set.signature)throw new LocalFailure('剪點或候選畫面已改變，請用 --reaction-review 重新評估');
      review=applyReview(body,set,{rows:cached.rows});
    }
    if(review)json(join(auto,'reaction-plan.json'),review);
  }
  const files=o.soundtrack?[o.soundtrack]:o.personal?recordings(libraryRoot(PROJECTS_DIR),style,recentBeds(PROJECTS_DIR,style)):[];
  const recording=await prepareRecording(dir,files,body.duration,true,!!o.soundtrack,signal);
  if(recording)json(join(auto,'soundtrack.json'),recording);
  const accent=o.personal?await pickAccent(libraryRoot(PROJECTS_DIR),dir,style,key,body.duration-body.speechEnd-.15,signal):undefined;
  const plan:VoicePlan={...body,recording,accent,pictures:review?.pictures};
  if(version()!==before)throw new LocalFailure('專案在分析期間已變動，保留現況');
  mkdirSync(join(dir,'fx'),{recursive:true});
  copyFileSync(join(folder,'voice.js'),join(dir,'fx','voice.js'));
  writeFileSync(join(dir,'cut.ts'),readFileSync(join(folder,'voice-cut.ts'),'utf8').replace('../../cut/cut.ts','../../tools/cut/cut.ts'));
  json(join(dir,'voice-plan.json'),plan);
  writeFileSync(join(auto,'storyboard.md'),['# '+script.headline,story.premise,story.turn,story.takeaway,
    ...script.beats.map((b,i)=>'## '+stamp(plan.cards.find(c=>c.part===i+1)!.at)+' '+b.point+'（原片 '+stamp(lines[b.first-1].start)+'）\n\n'+b.cues.map(x=>x.text).join(' / ')),
    '## '+script.cta+'　'+plan.stamp,script.why,script.warning].join('\n\n'));
  const c=await Cut.open(dir,{preselected:true});
  arrangeVoice(c,plan);
  await c.save();
  const summary={storyEngine:3,style,checked:version(),duration:plan.duration,selected:result.selected,beats:script.beats.length,
    title:script.headline,headlines:script.beats.map(b=>b.point),headline:script.headline,takeaway:story.takeaway,speechEnd:plan.speechEnd,cta:plan.cta,stamp:plan.stamp,replay:!!reuse};
  json(join(auto,'checkpoint.json'),{summary,plan});
  event('check');
  const report=await runTool(dir,'check',[o.id,'--sheet'],signal);
  if(version()!==summary.checked)throw new LocalFailure('檢查期間專案已變更');
  json(join(auto,'plan.json'),plan);
  json(join(auto,'memory.json'),{...summary,report});
  event('checked',{report});
  return {summary,spent:totals(messages)};
}
