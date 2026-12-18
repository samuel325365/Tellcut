import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type Look = 'editorial' | 'diary' | 'film';
type Past = { style: Look; music: string; accent: string; transition: string; variation:number; at: number; lufs?: number; peak?: number };
const accents = { editorial:'slide', diary:'page', film:'shutter' } as const;
const transitions={editorial:'push',diary:'dissolve',film:'whip'} as const;
const tracks: Record<Look,string[]> = {
  editorial:['linen-club','coast-nylon'], diary:['window-keys','coast-nylon'], film:['flour-waltz','window-keys'],
};
export function history(root: string): Past[] {
  const rows: Past[]=[];
  const read=(file:string)=>JSON.parse(readFileSync(file,'utf8'));
  for(const entry of readdirSync(root,{withFileTypes:true})){
    if(!entry.isDirectory() || entry.name.startsWith('_')) continue;
    const dir=join(root,entry.name), plan=join(dir,'fresh-plan.json');
    const completed=join(dir,'auto','memory.json'),pending=join(dir,'auto','checkpoint.json');
    // Running jobs have already committed to an arrangement while the local
    // OCR pass may take minutes. Include these in rotation during that time.
    const memory=!existsSync(completed)&&existsSync(join(dir,'auto','running'))?pending:completed;
    if(!existsSync(memory) || !existsSync(plan)) continue;
    try {
      const {style,music,accent,transition,variation}=read(plan) as {style:Look;music:string;accent?:string;transition?:string;variation?:number};
      if(!Object.hasOwn(accents,style)||typeof music!=='string') continue;
      const quality=join(dir,'auto','quality.json');
      const qc=existsSync(quality)?read(quality):{};
      rows.push({style,music,accent:accent??accents[style],transition:transition??transitions[style],variation:Number.isSafeInteger(variation)?variation!:0,at:statSync(memory).mtimeMs,
        ...(qc.errors?.length===0 && {lufs:qc.lufs,peak:qc.peak})});
    } catch { /* unfinished or old projects do not block a new cut */ }
  }
  return rows.sort((a,b)=>b.at-a.at).slice(0,12);
}

export function rotate(pool: string[], recent: string[]) {
  return pool.find(k=>!recent.includes(k)) ?? pool.slice().sort((a,b)=>recent.indexOf(b)-recent.indexOf(a))[0];
}

export function chooseLook(style:string|undefined,past:Past[]){
  return style==='rotate'?rotate(['diary','editorial','film'],past.map(p=>p.style)):style;
}

export function variation(style:Look,past:Past[],personal?:string){
  const music=personal??rotate(tracks[style],past.map(p=>p.music));
  const accent=rotate([accents[style],style==='diary'?'slide':'page'],past.map(p=>p.accent)) as 'slide'|'page'|'shutter';
  // Only trim down when the same arrangement was hot. Never boost a quiet track on its own.
  const last=past.find(p=>p.music===music&&Number.isFinite(p.lufs)&&Number.isFinite(p.peak));
  const trim=last?Math.max(-4,Math.min(0,-13-last.lufs!,-1-last.peak!)):0;
  const transition=rotate([transitions[style],style==='diary'?'push':'dissolve'],past.map(p=>p.transition)) as 'dissolve'|'whip'|'push';
  const lastStyle=past.find(p=>p.style===style);
  return { music, accent, transition, musicGain:Math.round((-4+trim)*10)/10, variation:lastStyle?(lastStyle.variation+1)%16:0 };
}
