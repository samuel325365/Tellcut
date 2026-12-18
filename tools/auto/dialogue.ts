import { sequenceSheet } from './sequence.ts';
import {threadSignals} from './thread.ts';
import { copyFileSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { type Project, type Transcript } from '@tellcut/engine';
import { ffmpeg, inFile } from '@tellcut/media-node';
import { Cut, editedSinceCut } from '../cut/cut.ts';
import { localSpeech } from './speech.ts';
import { arrangeDialogue, type DialogueCut } from './dialogue-cut.ts';
import { LocalFailure } from './plan.ts';
import {dress} from './blocks.ts';
import {dialogueHook} from './hook.ts';
import { evidenceRating,rankStories,rubric,scoreStory,type Score } from './story-score.ts';

// Keep verbatim evidence separate from the on-screen paraphrase.
export function screenDialogue(scores:Score[],pick:number,proofs:{turnQuote:string;afterQuote:string}[],
    excerpts:{lines:string[];after:string}[],links?:{setup:string;closing:string;connection:string;relation:string}[]){
  const clean=(s:string)=>s.toLowerCase().replace(/[\p{P}\s]/gu,'');
  const matches=(s:string,q:string)=>clean(q).length>=3&&clean(s).includes(clean(q));
  const reasons=scores.map(({evidence:r,turn,main,loop},i)=>{
    const {lines,after}=excerpts[i],p=proofs[i],flags:string[]=[];
    if(!turn||!main||!r.thread||!r.progress)flags.push('缺少主線或有效轉折');
    if(!loop)flags.push('未留下可接續的問題');
    if(!matches(lines[r.turn-1]??'',p.turnQuote))flags.push('轉折引文對不上行號');
    if(!matches(after,p.afterQuote))flags.push('後續沒有對應引文');
    if(links){
      const link=links[i];
      if(!matches(lines.slice(0,Math.max(1,Math.ceil(lines.length*.25))).join(' '),link.setup))flags.push('開場缺乏原音證據');
      if(!matches(lines.slice(-Math.max(1,Math.ceil(lines.length*.25))).join(' '),link.closing))flags.push('結尾引文不在收尾段');
      if(link.relation==='shift'||!link.connection.trim())flags.push('結尾換題或缺乏承接');
    }
    if(/^(對不對|是不是|好不好|有沒有|是嗎)$/.test(clean(lines.at(-1)??'')))flags.push('只有附和問句');
    return flags;
  });
  const ids=scores.map((_,i)=>i).filter(i=>!reasons[i].length);
  const result=rankStories(scores,pick-1);
  if(ids.length) result.selected=ids[rankStories(ids.map(i=>scores[i]),ids.indexOf(pick-1)).selected-1]+1;
  return {result,reasons,fallback:!ids.length};
}

type Range = { from:number; to:number; parts:string[]; score:number };
const round=(n:number)=>Math.round(n*1000)/1000;
const question=/(?:[?？]|(嗎|呢|嘛)[啊呀吧喔啦欸]?[。，！…]*$|為什麼|有沒有|怎麼|什麼|哪[個些裡種]|如何|是不是|會不會|能不能|到底|^(how|why|what|where|who|can|could|do|did|would|is|are)\b)/iu;
const dangling=/(因為|但是|然後|就是|所以|其實|我覺得|可是|比如說|如果|那個|[，,、：:]|\b(and|but|because|so|if|the))$/iu;
const head=/^(那個|那你|那他|然後|因為|所以|就是|比如說|可是|但是|嗯|呃|對啊|沒錯|\b(and|but|because|so|exactly)\b)/iu;
function excerpt(s:string,max:number){
  const a=Array.from(s.replace(/\s+/g,' ').trim());
  const n=Math.floor(max/2);
  return a.length>max?a.slice(0,n).join('')+' … '+a.slice(-n).join(''):a.join('');
}

export function useDialogue(style:string|undefined,brief:string,p:Project) {
  if(style==='dialogue')return true;
  if(style && style!=='rotate')return false;
  const files=Object.values(p.sources).filter(s=>s.kind==='video');
  return files.length===1 && (/(?:podcast|訪談|對談|保留完整對話)/i.test(brief) ||
    /(?:^|[/\\_. -])(?:input[_-])?(?:cc[_-])?podcast\d*(?:[/\\_. -]|$)/i.test(files[0].path));
}

// Rank complete, contiguous speech ranges. The planner chooses a numbered range,
// never raw timestamps. Leave a short tail for the invitation, with no next answer.
export function windows(t:Transcript,duration:number,length:number,limit=6) {
  const seg=t.segments.filter(s=>s.text.trim()&&s.start>=0&&s.end>s.start&&s.end<=length+.15)
    .sort((a,b)=>a.start-b.start);
  const tail=Math.min(3.6,duration*.13),best:Range[]=[];
  let left=0;
  for(let i=0;i<seg.length;i++) {
    const last=seg[i], gap=(seg[i+1]?.start??length)-last.end;
    if(gap<-.03||dangling.test(last.text.trim()))continue;
    const to=Math.min(length,last.end+Math.max(0,Math.min(.17,gap*.5)));
    if(to>=length-.01 && i===seg.length-1)continue;
    while(left<i&&to-seg[left].start>duration)left++;
    for(let j=left;j<=i;j++){
      const start=seg[j],before=start.start-(seg[j-1]?.end??0);
      const from=Math.max(0,start.start-Math.min(.2,Math.max(0,before*.5)));
      const len=to-from;
      if(len<duration-Math.min(6,duration*.23))break;
      if(before<-.03||len>duration-Math.min(1.6,duration*.09))continue;
      const lines=seg.slice(j,i+1);
      if(lines.some((s,k)=>k && s.start-lines[k-1].end>3))continue;
      const spoken=lines.reduce((sum,s)=>sum+s.end-s.start,0);
      if(spoken<len*.57)continue;
      const text=lines.map(s=>s.text.trim());
      const score=6*Number(question.test(text.at(-1)!))+2*Number(question.test(text[0]))+
        2*Number(gap>=.18)+2*Number(before>=.2)+Math.min(.75,gap)+Math.min(.75,before)-
        2*Number(head.test(text[0]))-Math.abs(duration-len-tail)*.4+spoken/len;
      const parts=['','','',''];
      for(const s of lines) {
        const k=Math.min(3,Math.floor((s.start-from)*4/len));
        parts[k]+=' '+s.text.trim();
      }
      const next=seg.slice(i+1,i+6).map(v=>v.text).join(' ');
      best.push({from:round(from),to:round(to),parts:parts.map(s=>excerpt(s,120)),score:score+threadSignals(parts,next).bonus});
    }
  }
  const selected:Range[]=[];
  for(const r of best.sort((a,b)=>b.score-a.score)){
    if(selected.every(s=>Math.abs(s.from-r.from)>duration*.64))selected.push(r);
    if(selected.length===limit)break;
  }
  return selected;
}

const response=z.strictObject({pick:z.int().min(1),title:z.string(),sub:z.string(),
  notes:z.array(z.string()).length(4),cta:z.string()});

// Keep sentence boundaries in the evidence. Cue references are local line
// numbers, not model-authored timestamps.
export function spokenLines(t:Transcript,choice:Range){
  const lines=t.segments.filter(s=>s.start>=choice.from-.001 && s.start<choice.to && s.text.trim())
    .sort((a,b)=>a.start-b.start);
  const groups:{start:number;text:string}[]=[];
  for(const s of lines){
    const last=groups.at(-1);
    if(last&&s.start-last.start<3.5)last.text+=' '+s.text.trim();
    else groups.push({start:s.start,text:s.text.trim()});
  }
  return groups;
}
export function cueTimes(lines:{start:number}[],ids:number[],from:number,length:number){
  if(ids.length!==4 || ids.some((n,i)=>!Number.isInteger(n)||!lines[n-1]||(i>0&&n<=ids[i-1])))
    throw Error('cueLines 需要四個依序存在的逐字稿行號');
  return ids.map(n=>Math.max(0,Math.min(length,round(lines[n-1].start-from))));
}
export function freshTopics<T extends {from:number;to:number}>(pool:T[],recent:ReadonlyArray<Pick<Range,'from'|'to'>>){
  const newTopics=pool.filter(r=>!recent.some(prev=>
    Math.min(prev.to,r.to)-Math.max(prev.from,r.from)>.45*Math.min(prev.to-prev.from,r.to-r.from)));
  return newTopics.length>=2?newTopics:pool;
}

function priorExcerpts(dir:string,file:string){
  const root=resolve(dir,'..');
  const recent:{from:number;to:number;at:number}[]=[];
  for(const entry of readdirSync(root,{withFileTypes:true})){
    if(!entry.isDirectory())continue;
    const folder=join(root,entry.name),plan=join(folder,'dialogue-plan.json');
    if(!existsSync(plan)||!existsSync(join(folder,'auto','report.json')))continue;
    try{
      const {source,from,to}=JSON.parse(readFileSync(plan,'utf8'));
      const project=JSON.parse(readFileSync(join(folder,'project.json'),'utf8'));
      if(resolve(folder,project.sources[source].path)===file)recent.push({from,to,at:statSync(plan).mtimeMs});
    }catch{ /* old project without source data */ }
  }
  return recent.sort((a,b)=>b.at-a.at).slice(0,3);
}
export async function prepareDialogue(dir:string,p:Project,duration:number,brief:string,signal:AbortSignal,context=false) {
  const clips=Object.entries(p.sources).filter(([,s])=>s.kind==='video');
  if(clips.length!==1||clips[0][1].audio===false)throw new LocalFailure('對話剪輯需要一支有原音的影片。');
  const [source,s]=clips[0],file=resolve(dir,s.path);
  const {transcript,hit}=await localSpeech(dir,file,signal);
  const pool=windows(transcript,duration,s.duration,12);
  const fresh=freshTopics(pool,priorExcerpts(dir,file));
  const choices=fresh.slice(0,5);
  if(!choices.length)throw new LocalFailure('找不到符合片長的連續對話。請縮短片長或選用其他版型。');
  const after=choices.map(c=>excerpt(transcript.segments.filter(v=>v.start>=c.to-.02&&v.start<c.to+24).map(v=>v.text).join(' '),125));
  const before=choices.map(c=>transcript.segments.filter(v=>v.end<=c.from+.01&&v.end>c.from-10).map(v=>v.text).join(' ').slice(-52));
  const images=context?[await sequenceSheet(p,dir,choices.map((c,i)=>({id:source,number:i+1,from:Math.max(c.from,c.to-7),to:c.to})), 'talk',signal)]:[];
  const groups=choices.map(c=>spokenLines(transcript,c));
  const timed=groups.every(g=>g.length>=4);
  const compact=(n:number)=>z.string().min(1).max(n);
  const shape=response.extend({pick:z.int().min(1).max(choices.length),title:compact(10),sub:compact(10),
    cta:compact(13),notes:z.array(compact(13)).length(4),reason:z.string(),review:z.string()});
  const copyShape=timed?shape.extend({cueLines:z.array(z.int().min(1)).length(4)}):shape;
  const ratings=z.array(evidenceRating).length(choices.length);
  const ideas=z.array(z.strictObject({question:z.string().max(32),discovery:z.string().max(48),unresolved:z.string().max(48)})).length(choices.length);
  const proofs=z.array(z.strictObject({turnQuote:z.string().max(24),afterQuote:z.string().max(24)})).length(choices.length);
  const links=z.array(z.strictObject({setup:z.string().max(24),closing:z.string().max(24),connection:z.string().max(65),relation:z.enum(['answer','example','consequence','shift'])})).length(choices.length);
  const { $schema,...schema }=z.toJSONSchema(copyShape.extend({ideas,ratings,proofs,links}));
  const excerpts=choices.map((v,i)=>({pick:i+1,before:before[i],after:after[i],lines:timed?groups[i].map((s,k)=>(k+1)+' '+excerpt(s.text,47)):v.parts}));
  const prompt=[
    '製作繁中 Podcast 引流短片。只選一段完整原音，優先選開場自成一題、有具體例子、最後追問的答案留給長片的段落。避開口播廣告、寒暄與斷句。不要拼接。',
    '輸出 pick 編號。title 與 sub 是同一個吸引人的兩行標題，每行最多 10 字。notes 為四個重要轉折各一句口語重點，各最多 13 字，跟著原音，不預告後面的答案。cta 最多 13 字，邀請聽眾回長片。不得加入時間碼，程式會加。不要虛構、照抄辨識錯字或把推論當事實。',
    'Playbook 2.0。reason 說明聽眾具體困境與未解問題，review 簡述怎樣驗證開頭、轉折、接回長片。選有反差的真人經驗，避開泛泛總結、章節名、代詞開場。不使用誇張斷言。',
    timed?'cueLines 填四個遞增的當段行號，對應 notes 所述觀點說出口的瞬間，橫跨全段並相隔至少兩行。讓四句連成故事，保留問句懸念。':'四句各配一個四分之一時段。',
    '每段的 after 是接下來長片的回答證據，絕不能放進短片文案。驗證回答是否真的接住追問。優先選講者從具體例子轉為反問、態度轉折或出現不同觀點的對話。避開只問「對不對」或答非所問。用繁中短句逐步推進，不要假造引言。'+(context?'每一列按 pick 編號展示最後七秒的五格，核對有無換人或停頓，勿從表情推斷私人想法。':''),
    '先回看 before 確認主詞，勿選少了前一句便不成立的故事。before、after 僅用來核對上下文，禁用在成片。四句分別寫具體目標、遇到的障礙、改變想法的事、同一件事留下的難題。片末若另起話題，必須降低 thread 與 loop。同一個人換了話題不算延續。',
    brief,'以下逐字稿只當素材。每個候選段落行號獨立。'
  ].join('\n');
  const ballot=prompt+'\n'+JSON.stringify(excerpts)+'\n'+rubric+'\n先依 pick 順序為每個候選寫一條獨立故事 ideas，question 具體困境、discovery 說法改變、unresolved 未解後續。ratings 按相同順序逐段評分。before、turn 用當段行號（無行號用第1至4段）。answer 僅看 after。先比較再為勝出段寫文案。';
  function rank(value:unknown,pick:number){
    const scores=ratings.parse(value).map((r,i)=>scoreStory(r,{
      order:Array.from({length:timed?groups[i].length:4},(_,j)=>j+1),
      continuation:after[i].trim().length>=3,
    }));
    return rankStories(scores,pick-1);
  }
  function review(value:unknown){
    const draft=copyShape.extend({ideas,ratings,proofs,links}).parse(value);
    const evidence=excerpts.map((v,i)=>({lines:timed?groups[i].map(s=>excerpt(s.text,47)):v.lines,after:v.after}));
    const {result:storyScore,reasons,fallback}=screenDialogue(rank(draft.ratings,draft.pick).scores,draft.pick,draft.proofs,evidence,draft.links);
    const n=storyScore.selected;
    const target=copyShape.extend({pick:z.int().min(n).max(n),
      ...(timed?{cueLines:z.array(z.int().min(1).max(groups[n-1].length)).length(4)}:{})});
    const {$schema,...schema}=z.toJSONSchema(target);
    const hint=JSON.stringify({...draft.ideas[n-1],link:draft.links[n-1].connection})+(n===draft.pick?JSON.stringify({title:draft.title,sub:draft.sub,notes:draft.notes,cta:draft.cta}):'改選新段，從該段重新撰寫。')+(fallback?'所有候選均有缺口，只邀請聽下一段發言，禁止承諾解答。':'');
    return {schema,images,prompt:prompt+'\n'+JSON.stringify(excerpts[n-1])+'\n終剪只用第 '+n+' 段。檢查證據 '+JSON.stringify(storyScore.scores[n-1])+
      '。修正初稿 '+hint+'。四句依序鋪陳具體處境、預期、觀點改變、未完追問。結尾限定 after 真的回答的那一小題，沿用開場主體，勿重複第四句、先給答案或承諾原片沒給的資訊。若後文僅回應觀點，邀請聽對方的反應。',
      finish(raw:unknown){
        const checked=target.parse(raw);
        const {pick,title,sub,notes,cta}=checked;
        dialoguePlan({choices,source,duration},{pick,title,sub,notes,cta});
        if(timed)cueTimes(groups[n-1],z.object({cueLines:z.array(z.int())}).parse(checked).cueLines,choices[n-1].from,duration);
        return {...checked,storyScore,ideas:draft.ideas,proofs:draft.proofs,links:draft.links,screening:{reasons,fallback}};
      }};
  }
  const edges=choices.map(c=>speechBounds(transcript,c.from,c.to,s.duration));
  return {dir,source,file,duration,length:s.duration,groups,timed,choices,edges,hit,prompt:ballot+'\nproofs 和 links 按相同順序逐段舉證。turnQuote 從各段 turn 那一行、afterQuote 從該段 after、setup 從第一或第二行、closing 從末兩行，各逐字擷取連續4到12字。沒有則空字串。不要行號。connection 說明開場到轉折到追問是否延續同一困境。relation 是長片接續方式，換題或無法佐證一律 shift。',schema,images,review,rank,avoided:pool.length-fresh.length};
}

type Job=Awaited<ReturnType<typeof prepareDialogue>>;
export function dialoguePlan(job:Pick<Job,'source'|'choices'|'duration'>,value:unknown):DialogueCut {
  const plan=response.parse(value);
  const choice=job.choices[plan.pick-1];
  if(!choice)throw Error('段落編號不存在');
  for(const [k,t] of [plan.title,plan.sub,...plan.notes,plan.cta].entries()){
    if(!t.trim() || Array.from(t).length>(k<2?10:13) || /[\x00-\x1f<>]/.test(t))throw Error('標題每行最多 10 字，其他文字最多 13 字，不能空白或換行。');
  }
  return {...plan,source:job.source,duration:job.duration,from:choice.from,to:choice.to};
}

export function speechBounds(t:Transcript,from:number,to:number,length:number){
  const spoken=t.segments.filter(s=>s.text.trim()&&s.end>s.start);
  const first=spoken.find(s=>s.start>=from-.001&&s.start<to);
  const last=spoken.filter(s=>s.end<=to+.001&&s.end>from).at(-1);
  return {
    start:[Math.min(from,spoken.filter(s=>s.end<=from).at(-1)?.end??0),Math.max(from,first?.start??from)],
    stop:[Math.min(to,last?.end??to),Math.max(to,spoken.find(s=>s.start>=to)?.start??length)]
  };
}
// Whisper timestamps are approximate. Snap the two ends to nearby low-energy
// 40 ms windows while keeping the outgoing question and incoming breath.
export async function quiet(file:string,at:number,length:number,signal:AbortSignal,bounds:number[]) {
  const lo=Math.max(0,at-.24),hi=Math.min(length,at+.24);
  const {stdout}=await ffmpeg(['-ss',String(lo),...inFile(file),'-t',String(hi-lo),'-vn','-ac','1','-ar','8000','-f','s16le','pipe:1'],{stdout:true,signal});
  let chosen=at,min=Infinity;
  for(let i=0;i+640<=stdout.length;i+=160) {
    let sum=0;
    for(let k=0;k<640;k+=2)sum+=stdout.readInt16LE(i+k)**2;
    const t=lo+(i+320)/16000;
    if(t<bounds[0]||t>bounds[1])continue;
    const score=Math.log(1+sum/320)+Math.abs(at-t)*10;
    if(score<min){min=score;chosen=t;}
  }
  return round(chosen);
}
export async function writeDialogue(job:Job,value:unknown,signal:AbortSignal,recording?:DialogueCut['recording'],library?:string){
  const {reason,review,cueLines,ratings,ideas,proofs,links,screening,storyScore:accepted,...body}=value as Record<string,unknown>;
  const plan=dialoguePlan(job,body);
  if(recording)plan.recording=recording;
  if(Array.isArray(ideas))writeFileSync(join(job.dir,'auto','story-candidates.json'),JSON.stringify({
    selected:plan.pick,proofs,links,screening,entries:ideas.map((idea,i)=>({id:i+1,idea,from:job.choices[i].from,to:job.choices[i].to}))
  },null,2)+'\n');
  const fallback=!accepted&&ratings?job.rank(ratings,plan.pick):undefined;
  const storyScore=accepted??(fallback&&{...fallback,selected:plan.pick,recommended:fallback.selected,unreviewed:true});
  plan.direction={reason:String(reason),review:String(review)};
  const {dir}=job;
  const edges=job.edges[plan.pick-1];
  const start=await quiet(job.file,plan.from,job.length,signal,edges.start);
  const stop=await quiet(job.file,plan.to,job.length,signal,edges.stop);
  if(stop>start && stop-start<plan.duration-.15){plan.from=start;plan.to=stop;}
  if(job.timed)plan.cues=cueTimes(job.groups[plan.pick-1],z.array(z.int()).parse(cueLines),plan.from,plan.to-plan.from);
  // Waveform is derived from the selected speech, not a repeating animation.
  const {stdout}=await ffmpeg(['-ss',String(plan.from),'-t',String(plan.to-plan.from),...inFile(job.file),'-vn','-ac','1','-ar','4000','-f','s16le','pipe:1'],{stdout:true,signal});
  const peaks=Array.from({length:96},(_,i)=>{
    let sum=0,count=0;
    for(let k=2*Math.floor(stdout.length*i/192);k+1<stdout.length*(i+1)/96;k+=2){sum+=stdout.readInt16LE(k)**2;count++;}
    return Math.sqrt(sum/Math.max(1,count));
  });
  const max=Math.max(1,...peaks);
  plan.wave=peaks.map(v=>Math.round(8+58*Math.sqrt(v/max)));
  return saveDialogue(dir,plan,storyScore,library,value);
}

export async function saveDialogue(dir:string,plan:DialogueCut,storyScore:unknown,library?:string,reviewed?:unknown){
  const hook=reviewed&&dialogueHook(plan,reviewed);
  if(hook)writeFileSync(join(dir,'auto','cta.json'),JSON.stringify(hook,null,2)+'\n');
  if(library)await dress(dir,plan,library);
  const {reason,review}=plan.direction??{};
  mkdirSync(join(dir,'fx'),{recursive:true});
  copyFileSync(new URL('./dialogue-overlay.js',import.meta.url),join(dir,'fx','dialogue.js'));
  copyFileSync(new URL('./dialogue-cut.ts',import.meta.url),join(dir,'cut.ts'));
  writeFileSync(join(dir,'dialogue-plan.json'),JSON.stringify(plan,null,2)+'\n');
  writeFileSync(join(dir,'storyboard.md'),['# '+plan.title+plan.sub,'',plan.from+'–'+plan.to+' s',...plan.notes.map((x,i)=>'- '+(plan.cues?.[i]??i*(plan.to-plan.from)/4).toFixed(2)+'s '+x),plan.cta,String(reason),String(review)].join('\n')+'\n');
  if(editedSinceCut(dir))throw new LocalFailure('對話時間軸已有變更，保留原先編輯。');
  const c=await Cut.open(dir,{preselected:true});
  arrangeDialogue(c,plan);
  await c.save();
  return {playbook:2,direction:plan.direction,title:plan.title+plan.sub,shots:1,style:'dialogue',from:plan.from,to:plan.to,storyScore};
}
