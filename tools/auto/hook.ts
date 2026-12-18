import type {StoryCut} from './fresh-cut.ts';
import type {DialogueCut} from './dialogue-cut.ts';

type Review={
  reserve?:number; support?:{kind:string;quote?:string};
  storyScore?:{selected:number;scores:{evidence?:{proof?:string}}[]};
  continuity?:{quotes?:{text:string;shot:number}[]};
};
const normalize=(s:string)=>s.toLowerCase().replace(/[\p{P}\s]/gu,'');
const time=(t:number)=>[Math.floor(t/60),Math.floor(t%60)].map(x=>String(x).padStart(2,'0')).join(':');
const topic=(s:string)=>s.match(/[\p{Script=Han}]{2,6}(?=的本質|的代價|的關鍵|的原因)/u)?.[0].replace(/^.*(?:但|是|而|說|其實)/,'');
const hasAnswer=(s:string,quote:string)=>normalize(quote).length>=3&&normalize(s).includes(normalize(quote));
export function availableWindow(plan:StoryCut,cell:{id:string;start:number;span:number}){
  return !plan.sections.some(s=>s.shots.some(v=>{
    if(v.id!==cell.id)return false;
    const a=Math.min(v.from,v.from+(v.detail?.offset??0));
    const b=Math.max(v.from+v.len*v.speed,v.from+(v.detail?.offset??0)+(v.detail?.len??0));
    return a<cell.start+cell.span&&b>cell.start;
  }));
}

// Only attach a source time to an unused, transcribed interval. The reasoning
// stored with the ballot remains the original review, never a self-awarded score.
export function storyHook(plan:StoryCut,value:unknown,held:string,at:number,oneSource:boolean){
  const v=value as Review,last=plan.sections.at(-1);
  if(!held||!v.reserve||!last||last.purpose!=='open')return;
  const shown=plan.sections.slice(0,-1).map(s=>s.text).join(' ');
  const spoken=plan.sections.flatMap(s=>s.shots.filter(x=>x.detail?.kind==='voice').map(x=>x.number));
  const heard=v.continuity?.quotes?.filter(q=>spoken.includes(q.shot)).map(q=>q.text).join(' ')??'';
  const evidence=v.storyScore?.scores[v.storyScore.selected-1]?.evidence;
  const pending=evidence?.proof?.split(/→|->/).at(-1)?.trim()??'';
  const proof=v.support?.quote??'';
  const options:{question:string;answer:string;kind:string;lead?:string}[]=[];
  if(v.support?.kind!=='none'&&hasAnswer(held,proof)&&!hasAnswer(heard+' '+shown,proof)){
    // Prefer a still-open, reviewed question over a summary of the destination.
    if(/嗎|呢|哪|誰|幾|是否|什麼/.test(pending)&&pending.length<=14){
      const actor=plan.cta.match(/聽(他們|她們|他|她)/)?.[1]??'';
      const q=pending.replace(/[？?。]+$/,'').replace(/^還分(.{2,5})(好壞|高低|對錯)嗎$/,actor+'還會把$1分$2嗎')+'？';
      if(!/(如何|怎麼|為何|為什麼)/.test(q)||(['method','reason'].includes(v.support?.kind??'')))
        options.push({question:q,answer:proof,kind:'reviewed'});
    }
  }
  const subject=topic(held);
  const def=held.match(/的(本質|代價|關鍵|原因)(?:就)?(?:是|在於)([^，。？！\s]{2,12})/);
  if(subject&&def&&!hasAnswer(shown+' '+heard,def[2])){
    const anchor=plan.title.match(/^(.{2,5}?)(?:變成了?|成了|成為|變為|到)(.{2,5})$/);
    const related=shown.includes(subject)||!!anchor&&[...subject].some(x=>anchor[2].includes(x)&&!/[一的是了]/.test(x));
    if(related){
      const cost=/(掠奪|犧牲|失去|付出|代價|傷害|耗費)/.test(def[2]);
      const question=cost&&anchor?'從'+anchor[1]+'到'+subject+'，代價是什麼？':subject+'的'+def[1]+'是什麼？';
      const lead=anchor&&shown.includes(anchor[1])&&shown.includes(anchor[2])?anchor[1]+'何時成了'+anchor[2]+'？':undefined;
      options.push({question,answer:subject+def[0],kind:'definition',lead});
    }
  }
  const pick=options.find(o=>o.question.length<=16&&!shown.includes(o.question)&&!o.question.includes(o.answer));
  if(!pick)return;
  const before=plan.cta,opening=plan.title;
  if(pick.lead&&pick.lead.length<=13)plan.sections[0].text=plan.title=pick.lead;
  const stamp=oneSource?time(at):'';
  plan.continueAt=stamp;
  last.text=plan.cta=pick.question;
  return {before,after:plan.cta,opening,title:plan.title,kind:pick.kind,answer:pick.answer,reserve:v.reserve,at,stamp};
}

export function dialogueHook(plan:DialogueCut,value:unknown){
  const v=value as {proofs?:{afterQuote:string}[];links?:{relation:string}[];ideas?:{unresolved:string}[];screening?:{fallback:boolean;reasons?:string[][]}};
  const index=plan.pick-1,answer=v.proofs?.[index]?.afterQuote??'',pending=v.ideas?.[index]?.unresolved??'';
  if(v.screening?.fallback||v.screening?.reasons?.[index]?.length)return;
  if(v.links?.[index]?.relation!=='answer'||!answer||!pending||hasAnswer(plan.notes.join(' '),answer))return;
  const before=plan.cta;
  let question='';
  if(/歸納|分類|分成|分[為類]/.test(answer)){
    const noun=pending.match(/題型|問題|考題|題目|選項|需求|材料|客人|產品|工作|症狀|資料/)?.[0];
    if(noun)question=(noun==='題型'?'考題':noun)+'該怎麼分類？';
  }
  if(!question){
    const first=pending.split(/[、，,；？?]/).find(q=>q.length>=5&&q.length<=13&&/哪|什麼|幾|誰|嗎/.test(q)&&q.split('').some(c=>answer.includes(c)&&!/的了是個他她我你/.test(c)));
    if(first)question=first+'？';
  }
  if(!question||plan.notes.includes(question))return;
  plan.cta=question;
  return {before,after:question,answer,kind:'dialogue',at:plan.to,stamp:time(plan.to)};
}
