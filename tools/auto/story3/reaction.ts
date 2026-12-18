import {createHash} from 'node:crypto';
import {z} from 'zod';
import {sequenceSheet} from '../sequence.ts';
import {round,type Line,type Idea} from './analysis.ts';
import type {Job} from './director.ts';
import type {VoiceSpan,VoicePlan} from './voice-cut.ts';

type Cell={id:number;span:number;at:number;from:number;len:number;approved:number;text:string};
type Choice={id:number;from:number;len:number};
type Plan=Pick<VoicePlan,'spans'|'cards'>;
const row=z.strictObject({id:z.int().positive(),sync:z.enum(['face','gesture','scene','detail','avoid']),
  picks:z.array(z.int().positive()).max(4),why:z.string().min(1).max(80)});
const response=z.strictObject({rows:z.array(row)});
const cap=3.4;

// Split picture time only. Prefer nearby cue changes, without a flash at the tail.
export function windowsOf(plan:Plan){
  const cells:Cell[]=[];
  for(const [span,s] of plan.spans.entries()){
    if(s.picture===undefined)continue;
    const n=Math.ceil(s.len/cap);
    let t=0;
    for(let i=0;i<n;i++){
      const left=n-1-i,ideal=round(t+(s.len-t)/(left+1));
      const cuts=plan.cards.map(c=>round(c.at-s.at)).filter(v=>left>0&&Math.abs(v-ideal)<=.65&&
        v-t>=1.65&&round(v-t)<=cap&&round(s.len-v)<=round(left*cap)&&round(s.len-v)>=left*1.65);
      const end=left?(cuts.sort((a,b)=>Math.abs(a-ideal)-Math.abs(b-ideal))[0]??ideal):s.len;
      const at=round(s.at+t),len=round(end-t);
      const text=plan.cards.filter(c=>round(c.at+c.len)>at&&c.at<round(at+len)).map(c=>c.text).join('／');
      cells.push({id:cells.length+1,span,at,from:round(s.from+t),approved:round(s.picture+t),len,text});
      t=end;
    }
  }
  return cells;
}

export function reviewSet(plan:Plan,idea:Idea,lines:Line[],duration:number,listenFrom:number){
  const cells=windowsOf(plan);
  const pool:Choice[]=cells.map(c=>({id:c.id,from:c.approved,len:c.len}));
  const blocked=plan.spans.map(s=>({from:s.from,len:s.len}));
  const start=lines[listenFrom-1].start;
  blocked.push({from:start,len:lines[idea.more-1].end-start});
  // Look across the entire unused context, including short pauses and scene exits.
  // The earlier script pass only saw a few long shots near the head of each gap.
  const gaps=[];
  let cursor=.25;
  for(const b of [...blocked,...pool,{from:duration,len:0}].sort((a,b)=>a.from-b.from)){
    const to=b.from-.25;
    if(to-cursor>=cap)gaps.push({from:cursor,to});
    cursor=Math.max(cursor,round(b.from+b.len+.25));
  }
  const limit=Math.min(15,cells.length+6);
  const candidates=gaps.flatMap(g=>{
    const count=Math.min(9,Math.floor((g.to-g.from)/cap));
    return Array.from({length:count},(_,i)=>round(g.from+(g.to-g.from-cap)*(count===1?0:i/(count-1))));
  });
  // Interleave starts, ends and interiors, preferring footage leading up to the covered moment.
  const before=Math.max(...cells.map(c=>c.from));
  const earlier=candidates.filter(t=>t<before),later=candidates.filter(t=>t>=before);
  const evenly=(list:number[],n:number)=>list.length<=n?list:Array.from({length:n},(_,i)=>list[Math.round(i*(list.length-1)/Math.max(1,n-1))]);
  const selected=evenly(earlier,Math.max(limit-later.length,Math.ceil(limit*.8)));
  for(const from of [...selected,...evenly(later,limit-selected.length)])pool.push({id:pool.length+1,from,len:cap});
  const signature=createHash('sha256').update(JSON.stringify([2,cells,pool])).digest('hex');
  return {cells,pool,signature};
}
type SetOfShots=ReturnType<typeof reviewSet>;

export async function reactionRequest(job:Job,source:string,set:SetOfShots){
  const {project,dir,signal,brief}=job,{cells,pool}=set;
  const images:string[]=[];
  for(const [stage,rows] of [['sync',cells],['alt',pool],['detail',cells]] as const){
    images.push(await sequenceSheet(project,dir,rows.map(r=>({
      id:source,number:r.id,label:(stage==='sync'?'S':stage==='detail'?'D':'B')+r.id+' / '+r.len+'s',from:r.from,to:round(r.from+r.len)
    })),stage,signal));
  }
  const {$schema,...schema}=z.toJSONSchema(response);
  const prompt=[
    '複查短片的替代鏡頭。需求 '+brief,
    '圖一 S 是原話當時的連續取樣，每行一段。圖二 B 是無聲候選，只有 B1 到 B'+cells.length+' 是原先排給同號 S 的畫面。依 S 編號每行都回傳一筆。',
    'sync 只根據 S。安全的真實臉部表情、發言和聆聽停頓選 face，手勢、猶豫、身體反應選 gesture，切合原話的安全現場畫面選 scene。這三種都會完整保留，picks 填 []。不可因為有原字幕就遮掉反應。正常開箱、場景介紹可保留，原音是旁白時無須每字都對上動作。',
    '若 S 有不適或操作細節，先看圖三同號 D。D 僅放大當時畫面的上半中央。如果 D 避開不適與教學細節且保留真實的停頓、鬆手、指向、肩膀或表情反應，請用 detail，picks 留空。不可用 D 的其他編號。不要連續多段用看不出動作的局部。',
    '當 S 和 D 都不宜用，選 avoid。審視整列。',
    'avoid 的 picks 依優先順序給最多四個足長、合乎語意與時序且整段安全的 B 數字。可取同場景道具與環境，不挪用別人表情、不冒充當下動作、同場地環境優先於無關工具，尤其不應連續保留舊版同一場景。可挑之前的包裝、場地轉場及相關物件作為回顧。B 會裁掉上下緣的字幕。避免連續選同一構圖、避免重複。無其他合適鏡頭留空沿用原選。why 用繁中簡述看見的動作與判斷。',
    ...cells.map(c=>'S'+c.id+' '+c.len+'s '+c.text)
  ].join('\n');
  return {prompt,schema,images};
}

// No timestamps are accepted from the reviewer. A replay can only reference this gallery.
export function applyReview(plan:Plan,set:SetOfShots,raw:unknown){
  const {cells,pool,signature}=set,{rows}=response.parse(raw);
  const byId=new Map(rows.map(r=>[r.id,r]));
  if(rows.length!==cells.length||cells.some(c=>!byId.has(c.id)))throw Error('須逐一評估每個 S 編號，不能重複或遺漏');
  const pictures:VoiceSpan[]=[],used=new Set<number>();
  const reserved=new Set(rows.filter(r=>r.sync==='avoid').map(r=>r.id));
  const decisions:(Cell&z.infer<typeof row>&{chosen:number|null;rate:number})[]=[];
  const add=(s:VoiceSpan)=>{
    const prev=pictures.at(-1);
    if(prev&&prev.picture===undefined&&s.picture===undefined&&prev.x===s.x&&prev.wide===s.wide&&
       prev.detail===s.detail&&prev.medium===s.medium&&round(prev.from+prev.len)===s.from&&round(prev.at+prev.len)===s.at)
      prev.len=round(prev.len+s.len);
    else pictures.push(s);
  };
  for(const [index,s] of plan.spans.entries()){
    if(s.picture===undefined){add({...s});continue;}
    for(const c of cells.filter(c=>c.span===index)){
      const r=byId.get(c.id)!;
      const {picture:_,...part}=s;
      let choice:Choice|undefined;
      let start=0,speed=1;
      if(r.sync==='avoid'){
        reserved.delete(c.id);
        const last=pictures.at(-1);
        const options=r.picks.map(i=>pool[i-1]).filter(b=>b&&!reserved.has(b.id)&&!used.has(b.id)&&b.len>=c.len*.8);
        const full=options.filter(b=>b.len>=c.len);
        const previous=decisions.at(-1);
        const prior=previous?.chosen?pool[previous.chosen-1]:undefined;
        // Adjacent picks can share the unused tail of the preceding selection.
        // Retiming is restricted to reviewed, silent inserts. Never slow a reaction.
        const joinable=prior&&last?.picture!==undefined&&last.speed===undefined&&previous?.span===index&&
          prior.len>=last.len&&last.picture===prior.from
          ?r.picks.map(i=>pool[i-1]).find(b=>b&&!reserved.has(b.id)&&!used.has(b.id)&&
            b.from===round(prior.from+prior.len)&&b.len<c.len&&prior.len-last.len+b.len>=c.len*.85):undefined;
        choice=full.find(b=>last?.picture===undefined||Math.abs(last.picture+last.len-b.from)>.3)
          ??full[0]??joinable??options[0]??pool[c.id-1];
        start=choice===joinable?round(last!.picture!+last!.len):choice.from;
        speed=Math.min(1,Math.floor(round(choice.from+choice.len-start)/c.len*1e6)/1e6);
        used.add(choice.id);
      }
      add({...part,at:c.at,from:c.from,len:c.len,...(choice?{picture:start,...(speed<1?{speed}:{})}:r.sync==='detail'?{detail:true}:{})});
      decisions.push({...c,...r,chosen:choice?.id??null,rate:speed});
    }
  }
  const stats=(spans:VoiceSpan[])=>{
    let covered=0,longest=0,run=0,prev:VoiceSpan|undefined;
    for(const s of spans){
      if(s.picture!==undefined){
        covered+=s.len;
        run=prev?.picture!==undefined&&round(prev.picture+prev.len*(prev.speed??1))===s.picture?run+s.len:s.len;
        longest=Math.max(longest,run);
      }
      prev=s;
    }
    return {covered:round(covered),longest:round(longest)};
  };
  return {signature,rows,pool,decisions,pictures,before:stats(plan.spans),after:stats(pictures)};
}
