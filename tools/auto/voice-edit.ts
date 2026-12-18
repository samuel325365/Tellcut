import {ffmpeg,inFile} from '@tellcut/media-node';
import type {SpeechLine} from './context-speech.ts';
import type {Quote} from './location-audio.ts';
import type {Direction} from './direction.ts';
import {matchedQuote} from './story-map.ts';
import {recurring,reversal} from './thread.ts';

const round=(t:number)=>Math.round(t*1000)/1000;
export function storyVoices(quotes:Quote[],nominees:number[],direction?:Direction){
  const order=[...new Set(nominees.filter(id=>quotes[id-1]))];
  const withheld=(q:Quote)=>!!direction?.evidence&&matchedQuote(direction.evidence.line,q.text);
  const picked=order.map(id=>quotes[id-1]).filter(q=>!withheld(q));
  if(!direction?.pivot)return picked;
  const focus=quotes.filter(q=>matchedQuote(direction.pivot,q.text)&&!q.text.includes('…')&&!withheld(q));
  const strongest=focus.sort((a,b)=>Number(b.shot===direction.turn)-Number(a.shot===direction.turn)||b.pause-a.pause)[0];
  if(!strongest)return picked;
  return [strongest,...picked.filter(q=>q.shot!==strongest.shot)];
}
export function relevance(q:Quote,hint=''){
  const natural=/\b(?:thought|used to|wanted|expected|feel|felt|realized|afraid|decided)\b|改變|以為|沒想到|不敢|原本|覺得|對了/iu.test(q.text)||reversal.test(q.text);
  return (hint&&matchedQuote(hint,q.text)?9:0)+recurring(hint,q.text).length+Number(natural)*2+
    q.pause+Math.min(4,q.to-q.from)*.25;
}

// Use 30 ms RMS windows on a 5 ms grid. The distance term stops a distant
// musical rest from winning over a natural breath next to the last syllable.
export function quietPoint(pcm:Buffer,origin:number,at:number,min:number,max:number){
  let target=at,cost=Infinity;
  for(let i=0;i+480<=pcm.length;i+=80){
    const t=round(origin+(i+240)/16000);
    if(t<min||t>max)continue;
    let power=0;
    for(let j=i;j<i+480;j+=2)power+=pcm.readInt16LE(j)**2;
    const score=Math.log1p(power/240)+Math.abs(t-at)*12;
    if(score<cost){target=t;cost=score;}
  }
  return round(Math.max(min,Math.min(max,target)));
}
export async function voiceEdges(file:string,q:Quote,lines:SpeechLine[],signal?:AbortSignal){
  const inside=lines.filter(s=>s.start>=q.from-.001&&s.end<=q.to+.001);
  if(!inside.length)return q;
  const first=inside[0],last=inside.at(-1)!;
  const prior=lines.filter(s=>s.end<=first.start&&s!==first).at(-1);
  const next=lines.find(s=>s.start>=last.end&&s!==last);
  const lo=Math.max(q.from,(prior?.end??0)+.005);
  const hi=Math.min(q.to,(next?.start??Infinity)-.005);
  if(hi<=lo||hi<last.end-.03||lo>first.start+.03)return q;
  const {stdout}=await ffmpeg(['-ss',String(q.from),'-t',String(q.to-q.from),...inFile(file),
    '-vn','-ac','1','-ar','8000','-f','s16le','pipe:1'],{stdout:true,signal});
  if(stdout.length<16000*(q.to-q.from-.08))throw Error('原音長度不足');
  const from=quietPoint(stdout,q.from,first.start-.075,lo,Math.max(lo,first.start));
  const to=quietPoint(stdout,q.from,last.end+.055,Math.min(hi,last.end),hi);
  return {...q,from:Math.max(q.from,from),to:Math.min(q.to,to)};
}
