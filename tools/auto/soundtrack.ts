import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename,join,resolve } from 'node:path';
import { ffmpeg,ffprobe,inFile,parseLoudness } from '@tellcut/media-node';
import {LocalFailure} from './plan.ts';
import {z} from 'zod';
import type {StoryCut} from './fresh-cut.ts';
import type {Project} from '@tellcut/engine';

export const soundCues=z.array(z.strictObject({shot:z.int().positive(),offset:z.number().min(-1.5),
  len:z.number().min(.15),kind:z.enum(['voice','foley','room'])})).max(48);
export type Cues=z.infer<typeof soundCues>;
export function bindCues(plan:StoryCut,cues:Cues){
  const shots=plan.sections.flatMap(s=>s.shots);
  const used=new Set<number>();
  const list=cues.map(c=>{
    const shot=shots.find(v=>v.number===c.shot);
    if(!shot||shot.image||shot.speed!==1||used.has(c.shot))throw new LocalFailure('原音鏡號不存在、重複、已變速或屬於照片 '+c.shot);
    used.add(c.shot);
    const start=shot.start+c.offset,from=shot.from+c.offset;
    if(start<0||from<0||c.offset+c.len>shot.len||start+c.len>plan.duration+.00001)
      throw new LocalFailure('原音超出可用區間 '+c.shot);
    return {shot,c,start,from};
  }).sort((a,b)=>a.start-b.start);
  if(list.some((x,i)=>i&&x.start<list[i-1].start+list[i-1].c.len))throw new LocalFailure('原音區間重疊');
  return list;
}
export async function applyCues(plan:StoryCut,project:Project,dir:string,cues:Cues,signal?:AbortSignal){
  for(const {shot,c,from} of bindCues(plan,cues)){
    const src=project.sources[shot.id];
    if(!src||src.audio===false)throw new LocalFailure('此鏡頭沒有原音');
    const {stderr}=await ffmpeg(['-ss',String(from),'-t',String(c.len),...inFile(resolve(dir,src.path)),
      '-vn','-af','apad=pad_dur=0.4,ebur128=peak=true:framelog=verbose','-f','null','-'],{signal,level:'info'});
    const level=parseLoudness(stderr);
    if(!level||level.peak===undefined||!Number.isFinite(level.peak)||level.lufs< -60)
      throw new LocalFailure('無法量測原音 '+c.shot);
    const target={voice:-18,foley:-28,room:-31}[c.kind];
    const gain=+Math.min(9,(c.kind==='voice'?-3:-10)-level.peak,target-level.lufs).toFixed(2);
    shot.detail={offset:c.offset,len:c.len,gain,kind:c.kind};
  }
}

export type Recording={name:string;duration:number;gain:number;lufs:number;peak:number};
export const supportsAudio=(name:string)=>/\.(wav|flac|m4a|mp3|ogg|aac)$/i.test(name);
export function recentBeds(projects:string,look:string){
  const rows:{name:string;at:number}[]=[];
  for(const entry of readdirSync(projects,{withFileTypes:true})){
    if(!entry.isDirectory()||entry.name.startsWith('_'))continue;
    const dir=join(projects,entry.name,'auto'),file=join(dir,'soundtrack.json');
    if(!existsSync(file))continue;
    try{
      const saved=join(dir,'memory.json');
      const summary=existsSync(saved)?JSON.parse(readFileSync(saved,'utf8')):
        JSON.parse(readFileSync(join(dir,'checkpoint.json'),'utf8')).summary;
      const {name}=JSON.parse(readFileSync(file,'utf8'));
      if(summary.style===look&&typeof name==='string')rows.push({name,at:statSync(file).mtimeMs});
    }catch{/* Skip unfinished projects without a checkpoint. */}
  }
  return rows.sort((a,b)=>b.at-a.at).slice(0,12).map(v=>v.name);
}

export function recordings(root:string,look:string,recent:string[]){
  if(!['film','diary','editorial','dialogue'].includes(look))return [];
  const folder=join(root,'soundtracks',look);
  if(!existsSync(folder))return [];
  const age=(n:string)=>recent.indexOf(n);
  return readdirSync(folder,{withFileTypes:true}).filter(f=>f.isFile()&&supportsAudio(f.name))
    .map(f=>f.name).sort((a,b)=>age(a)<0?(age(b)<0?a.localeCompare(b):-1):age(b)<0?1:age(b)-age(a))
    .map(n=>join(folder,n));
}
export function bedGain(lufs:number,peak:number,talk:boolean){
  if(!Number.isFinite(lufs)||!Number.isFinite(peak)||lufs< -55)throw Error('無法使用無聲配樂');
  return +Math.min(8,-3-peak,(talk?-39:-20)-lufs).toFixed(2);
}
// Store a clean, project-local rendition. No references to external paths
// or attached cover art survive in the timeline or in the generated cut.
export async function prepareRecording(dir:string,files:string[],duration:number,talk:boolean,explicit:boolean,signal:AbortSignal){
  for(const file of files){
    signal.throwIfAborted();
    try{
      if(!supportsAudio(file))throw Error('配樂需使用本機音訊檔');
      const path=resolve(file);
      const data=JSON.parse(await ffprobe(['-select_streams','a:0','-show_entries','stream=duration:format=duration','-of','json',path]));
      if(!data.streams?.length||!(Number(data.streams[0].duration??data.format?.duration)>=duration))throw Error('配樂短於影片或找不到音軌');
      mkdirSync(join(dir,'media'),{recursive:true});
      const dest=join(dir,'media','underscore.wav');
      const eq=talk?'highpass=f=65,equalizer=f=2000:width_type=o:width=2:g=-3.5':'highpass=f=30';
      await ffmpeg(['-y',...inFile(path),'-t',String(duration),'-map','0:a:0','-map_metadata','-1','-af',eq+',highshelf=f=5600:g=-1.5',
        '-ar','48000','-ac','2','-c:a','pcm_s24le',dest],{signal});
      const actual=Number(await ffprobe(['-show_entries','format=duration','-of','csv=p=0',dest]));
      if(!(actual>=duration-.001))throw Error('配樂解碼後長度不足');
      const {stderr}=await ffmpeg([...inFile(dest),'-af','ebur128=peak=true:framelog=verbose','-f','null','-'],{signal,level:'info'});
      const level=parseLoudness(stderr);
      if(!level||level.peak===undefined)throw Error('無法量測配樂響度');
      return {name:basename(path),duration,gain:bedGain(level.lufs,level.peak,talk),lufs:level.lufs,peak:level.peak};
    }catch(e){
      signal.throwIfAborted();
      if(explicit)throw new LocalFailure('配樂匯入失敗。'+String(e).slice(0,180));
    }
  }
}
