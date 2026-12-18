import { rng, type SfxType } from '@tellcut/engine';
import { play, TAU, LONG } from './synth.ts';

// Each event excites a resonant body and a band of friction noise independently.
// [entrance, length, strength, resonance Hz, noise cutoff Hz, friction fraction]
type Event = [number,number,number,number,number,number];
const sounds: Record<string,[string,Event[]]> = {
  feltKey:['毛氈鍵落下',[[0,.14,1,293,970,.52],[.067,.115,.4,202,670,.66]]],
  corkTap:['軟木輕叩',[[0,.19,1,346,1240,.37],[.105,.14,.22,318,920,.42]]],
  albumSlip:['抽出相片',[[0,.32,.59,130,2230,.99],[.22,.16,.32,208,870,.78],[.345,.15,.65,178,1460,.52]]],
  silkPass:['布料掠過',[[0,.58,.88,97,1420,1],[.11,.51,.67,135,780,.98]]],
  roomFall:['低頻落點',[[0,.84,1,87,380,.35],[.038,.46,.33,130,540,.65]]],
  brushLift:['刷鼓輕提',[[0,.74,.63,167,1620,1],[.23,.39,.57,205,2150,.99],[.58,.19,.33,163,960,.75]]],
  woodLatch:['木扣輕合',[[0,.13,.78,216,1020,.5],[.132,.26,1,156,1280,.56],[.178,.125,.25,356,1600,.77]]],
  inkStroke:['鉛筆短畫',[[0,.16,.54,256,2440,.98],[.143,.28,1,227,2140,.99],[.4,.1,.45,228,1680,.96]]],
};
export const foleyIds = Object.keys(sounds);
function duration(events:Event[]){return Math.max(...events.map(([at,len])=>at+len));}
export function renderFoley(name:string,sr:number,take=1){
  const events=sounds[name][1], data=new Float32Array(Math.ceil(sr*duration(events)));
  const random=rng(71+foleyIds.indexOf(name)*47+take*991);
  for(const [at,len,gain,resonance,cutoff,friction] of events){
    let low=0,body=0,dc=0,phase=0;
    const hz=resonance*(.965+.07*random());
    for(let k=0;k<len*sr;k++){
      const t=k/sr,u=t/len, i=k+Math.round(at*sr);
      if(i>=data.length) break;
      const a=1-Math.exp(-TAU*cutoff*(.48+.52*Math.sin(Math.PI*u))/sr);
      low+=a*(random()*2-1-low); body+=a*(low-body); dc+=(1-Math.exp(-TAU*115/sr))*(body-dc);
      phase+=TAU*hz*(1+.17*Math.exp(-t*44))/sr;
      const tone=Math.sin(phase)+.32*Math.sin(phase*1.54)*Math.exp(-u*6);
      const env=friction>.9?Math.sin(Math.PI*u)**1.8*(.8+.15*Math.sin(t*42)):Math.min(1,t/.006)*Math.exp(-6*u);
      data[i]+=gain*env*(friction*3.5*(body-dc)+(1-friction)*tone)*Math.min(1,(len-t)/.022);
    }
  }
  let peak=0,power=0;
  for(const x of data){peak=Math.max(peak,Math.abs(x));power+=x*x;}
  const gain=Math.min(.48/peak,.092/Math.sqrt(power/data.length));
  return data.map(x=>x*gain);
}
export const foleySfx:SfxType[]=foleyIds.map(name=>({
  type:'common.'+name,label:sounds[name][0],category:'life',doc:'輕聲擬音｜'+sounds[name][0]+'，適合原音空隙的動作或字卡。',
  params:[],duration:()=>duration(sounds[name][1]),lookback:LONG,
  synth:(ctx,bus,at,p)=>play(ctx,bus,at,renderFoley(name,ctx.sampleRate,p.take),.035),
}));
