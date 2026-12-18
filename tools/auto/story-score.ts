import { z } from 'zod';

// Each rating is a judgment about the supplied evidence. Anchor order, actual
// availability of the answer and copy constraints are checked independently.
const level=z.int().min(0).max(2);
export const evidenceRating=z.strictObject({
  before:z.int().min(0),turn:z.int().min(0),
  thread:level,progress:level,contrast:level,reaction:level,loop:level,answer:level,
  proof:z.string().max(90),
});
export type Rating=z.infer<typeof evidenceRating>;
export const rubric=[
  '各案獨立評。before、turn 填轉折前與轉折發生處的先後編號，無證據填0。proof 40字內列出「原期待→哪個細節改變理解→未解什麼」，勿臆測情緒。',
  '六項各0缺失、1間接或局部、2有直接證據。thread 首尾圍繞同一具體處境，progress 中段每步增加相關線索，contrast 同一人事物的期待落差或觀點反轉，reaction 轉折後可見反應或明說的感受，loop 留下與開頭相扣且片中未解的具體問題，answer 長片有對應解答。換地點或加速不算反轉，換話題的問句、已揭曉或通用邀請 loop=0，猜測答案 answer=0。'
].join('\n');

export type Constraints={
  order:number[]; continuation:boolean; disclosed?:boolean; copy?:string[]; unsupported?:boolean;
};
export function repetitiveCopy(lines:string[]){
  const middle=lines.slice(1,-1).filter(x=>x.trim());
  if(middle.length<4)return false;
  const counts=new Map<string,number>();
  for(const text of middle){
    const words=text.toLowerCase().replace(/[他她你我它牠們了的得地有這還和與在個不就也卻都過又是再很那會能沒更要著先才已]/gu,'')
      .match(/[\p{Script=Han}]|[a-z]{3,}/gu)??[];
    for(const word of new Set(words))counts.set(word,(counts.get(word)??0)+1);
  }
  // One recurring motif is fine. Flag two or more dominating most captions.
  return [...counts.values()].filter(n=>n>=Math.ceil(.75*middle.length)).length>=2;
}
export const answerProof=z.strictObject({
  kind:z.enum(['method','reason','comparison','moment','none']),quote:z.string().max(40),
});
// A mention is insufficient evidence for a tutorial. Require an explicit
// instruction in the held-out audio before promising how to do something.
export function unsupportedClaim(lines:string[],proof:z.infer<typeof answerProof>,spoken:string){
  const clean=(s:string)=>s.toLowerCase().replace(/[\p{P}\s]/gu,'');
  const quote=clean(proof.quote);
  const matched=quote.length>=3&&clean(spoken).includes(quote);
  const claim=lines.join(' ');
  if(/怎麼|如何|教你|教學|辨認|判斷|判讀|步驟|訣竅|方法/.test(claim))
    return proof.kind!=='method'||!matched||!/(先|再|接著|然後|可以用|只要|第一步|做法|first|then|using)/i.test(quote);
  if(/為什麼|為何|原因|為啥/.test(claim))return proof.kind!=='reason'||!matched;
  if(/比較|更好|最好|哪.+[贏輸]|勝出|輸贏|改了評價/.test(claim))return proof.kind!=='comparison'||!matched;
  return false;
}
export function scoreStory(r:Rating,c:Constraints){
  const flags:string[]=[];
  const i=c.order.indexOf(r.before),j=c.order.indexOf(r.turn);
  const anchored=i>=0&&j>i&&!!r.proof.trim();
  if(!anchored)flags.push('缺少依序出現的轉折證據');
  const lines=c.copy?.map(s=>s.trim())??[];
  const repeated=lines.filter(s=>/[?？]/.test(s)).length>2;
  const redundant=repetitiveCopy(lines);
  if(redundant)flags.push('中段多次重述相同主體，檢查有無新線索');
  const generic=/^(?:請|快|點開|去|回|到|看|聽|繼續|接著|往下|長片|完整版|影片|正片|找|答案|揭曉|吧|下去|[！!。\s])+$/u.test(lines.at(-1)??'');
  if(repeated)flags.push('過多問句');
  if(generic)flags.push('片尾只有通用邀請');
  if(!c.continuation||!r.answer)flags.push('缺少長片解答線索');
  if(c.disclosed)flags.push('片中可能已揭曉');
  if(c.unsupported)flags.push('長片證據無法支持這項承諾');
  if(!r.thread||!r.loop)flags.push('未解問題與主線脫節');
  const main=Math.max(0,25*(r.thread+r.progress)-(repeated?25:0)-(redundant?25:0));
  const turn=anchored?25*(r.contrast+Math.min(r.contrast,r.reaction)):0;
  const loop=!c.continuation||c.disclosed||c.unsupported||!r.thread||!r.loop||!r.answer?0:
    Math.max(0,25*(Math.min(r.thread,r.loop)+r.answer)-(generic?25:0));
  return {main,turn,loop,total:Math.round(.35*main+.30*turn+.35*loop),flags,evidence:r};
}
export type Score=ReturnType<typeof scoreStory>;
const points=z.int().min(0).max(100);
export const storyResult=z.strictObject({
  version:z.literal(1),selected:z.int().positive(),
  scores:z.array(z.strictObject({main:points,turn:points,loop:points,total:points,flags:z.array(z.string()),evidence:evidenceRating})).min(1)
}).refine(s=>s.selected<=s.scores.length);
export function rankStories(scores:Score[],preferred=0){
  if(!scores.length)throw Error('缺少評分候選');
  const best=scores.map((s,i)=>({s,i})).sort((a,b)=>
    Number(b.s.loop>0)-Number(a.s.loop>0)||b.s.total-a.s.total||b.s.loop-a.s.loop||
    Number(b.i===preferred)-Number(a.i===preferred))[0].i;
  return {version:1 as const,selected:best+1,scores};
}
