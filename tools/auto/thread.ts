// Lexical recurrence only breaks ties. A repeated word cannot prove causality.
const filler=/就是|其實|那個|這個|你知道|我覺得|他們|我們|你們|所以|然後|一個|的話|這樣|好像|可以|真的|對不對|有沒有|可能|還是|一樣|不是|什麼|時候|比較|因為|但是|怎麼/g;
export const reversal=/(原本|原來|沒想到|結果|反而|其實|後來|但是|不過|才發現|卻|本來|直到|後悔|竟然|居然|改變|差別|相反|\b(?:but|instead|actually|until|turns out|changed|expected|thought|surprised|however)\b)/iu;
const weak=/^(?:that|there|this|these|just|because|what|with|have|like|were|which|they|will|then|would|about|from|going|really|want|when|than|your|some|here|very|been|into|dont|think)$/;
function tokens(text:string){
  const terms=new Set<string>();
  for(const w of text.toLowerCase().replace(filler,' ').match(/[\p{Script=Han}]{2,}|[a-z]{4,}|[0-9]+[a-z]+/gu)??[]){
    if(/[a-z]/.test(w)){if(!weak.test(w))terms.add(w);continue;}
    for(let i=1;i<w.length;i++){
      const token=w.slice(i-1,i+1);
      if(!/[的了個那這嗎呢啊他她它你我有是在也就都很]/.test(token))terms.add(token);
    }
  }
  return terms;
}
export function recurring(a:string,b:string){
  const other=tokens(b);
  return [...tokens(a)].filter(t=>other.has(t)).slice(0,4);
}
export function threadSignals(parts:string[],next:string){
  const intro=parts[0],middle=parts.slice(1,-1).join(' '),end=parts.at(-1)!;
  const returnTo=recurring(intro,end),follow=recurring(end,next);
  const turn=reversal.test(middle);
  const generic=/(?:是不是|有沒有|對不對|好不好|是嗎|是不是這樣)[？?。！!]*$/.test(end.trim());
  return {returnTo,follow,turn,generic,bonus:Math.min(2,returnTo.length)+Math.min(1.5,follow.length*.75)+Number(turn)-3*Number(generic)};
}
