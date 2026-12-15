import { appendFileSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createProject, libraryRoot, listLibrary, projectHash, updateProjectFile, useStyle } from '@tellcut/media-node';
import { PROJECTS_DIR, projectArg } from '../project-arg.ts';
import { options, type Options } from './options.ts';
import { edit, LocalFailure, totals, type EventFn, type Receipt } from './plan.ts';
import { inheritMedia, readTimeline, remakeBrief, writeRemake } from './remake.ts';
import { json, runTool } from './local.ts';
import { verifyOutput } from './quality.ts';
import { protectFaces } from './face-layout.ts';
import { markCutClean } from '../cut/cut.ts';
import { parseProject, type Project } from '@tellcut/engine';

export function shiftLastShot(p:Project,offset:number) {
  if(!offset) return;
  const track=p.tracks.find(t=>t.kind==='video');
  const clip=track?.kind==='video'?track.items.at(-1):undefined;
  if(!clip || p.sources[clip.source]?.kind!=='video'||clip.freezeAt!=null||
    clip.in+offset<0 || clip.in+offset+(clip.end-clip.start)*clip.speed>p.sources[clip.source].duration)
    throw new LocalFailure('末鏡取材超過來源範圍，未進行變更。');
  clip.in=+(clip.in+offset).toFixed(6);
}

const load=(file:string)=>JSON.parse(readFileSync(file,'utf8'));
const version=(dir:string)=>projectHash(readFileSync(join(dir,'project.json'),'utf8'));
const fromProject=(id:string)=>projectArg(id,'需要已存在的專案',{internal:false});

export function memory(dir:string) {
  const file=join(dir,'auto','memory.json');
  if (!existsSync(file)) return '';
  const {title,style,duration,shots,headlines}=load(file);
  return JSON.stringify({title,style,duration,shots,headlines}).slice(0,800);
}
async function digest(path:string) {
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function assemble(o:Options,dir:string,event:EventFn,signal:AbortSignal) {
  const root=join(dir,'auto');
  const src=o.remake?fromProject(o.remake):undefined;
  const prev=src?readTimeline(src):undefined;
  const duration=o.duration??prev?.meta.duration??96;
  if(prev && (duration!==prev.meta.duration || (o.aspect && prev.meta.width*16!==prev.meta.height*9)))
    throw new LocalFailure('重製沿用原本長度與直式比例。變更片長請用 --input。');
  const mem=o.memory?memory(fromProject(o.memory)):src?memory(src):'';
  if(o.memory && !mem) throw new LocalFailure('參考專案尚未產生 auto/memory.json。');
  const brief=o.brief+(mem?'\n上次決策摘要（參考資料，勿照抄）：'+mem:'');
  let inputs=o.inputs;
  if(o.sourceProject){
    const old=fromProject(o.sourceProject);
    inputs=Object.values(readTimeline(old).sources).map(s=>resolve(old,s.path));
    if(!inputs.length || inputs.some(f=>!existsSync(f)||!statSync(f).isFile())) throw new LocalFailure('專案沒有素材或來源已離線。');
  }
  const {skipped,project}=await createProject({projectsDir:PROJECTS_DIR,id:o.id,inputs,blank:!!src,signal,
    name:o.id,size:prev?[prev.meta.width,prev.meta.height]:[1080,1920],fps:prev?.meta.fps??30});
  if(skipped.length) json(join(root,'skipped.json'),skipped);
  event('ingest',{sources:Object.keys((prev??project).sources).length,skipped:skipped.length,hasMemory:!!mem});
  const inherited=src && prev?await inheritMedia(src,dir,prev,o.personal):undefined;
  if(inherited) event('reuse',{blocks:inherited.loaded,source:o.remake});
  const fresh=!inherited?await import('./fresh.ts'):undefined;
  const prepared=fresh?await fresh.prepareFresh({dir,duration,style:o.style,brief,signal}):undefined;
  if(prepared) event('sheet',{candidates:prepared.cells.length,cacheHit:prepared.hit});
  // Pick locally, and use a personal score only when tagged for the chosen look.
  let personalScore:string|undefined;
  if(prepared && o.personal) {
    const library=libraryRoot(PROJECTS_DIR);
    const style=listLibrary(library).styles.find(s=>s.tags?.looks?.some(v=>v.toLowerCase()===prepared.style));
    if(style) personalScore=useStyle({root:library,projectDir:dir,slug:style.slug}).id;
    event('library',{style:prepared.style,music:personalScore??'template'});
  }
  const {prompt,schema,images}=prepared??(o.layout?{prompt:'',schema:{},images:[]}:remakeBrief(inherited!.project,brief));
  const request={prompt,schema,images};
  let expected=JSON.stringify(readTimeline(dir));
  const save=(messages:Receipt[])=>json(join(root,'usage.json'),{messages,totals:totals(messages)});
  save([]);
  const apply=async (plan:unknown)=>{
      if(JSON.stringify(readTimeline(dir))!==expected) throw new LocalFailure('專案在工作期間已變動，保留編輯器修改。');
      const info=o.layout?writeLayout(dir,inherited!.project,o.shiftLast,expected):
        inherited?writeRemake(dir,inherited.project,plan,expected):await fresh!.writeFresh(prepared!,plan,personalScore);
      if(prepared) {
        try {await fresh!.applyFresh(dir);}
        catch(e) {throw new LocalFailure('本機剪輯失敗，未追加模型請求。'+String(e));}
      }
      const current=readTimeline(dir);
      const initial=JSON.stringify(current);
      const moved=await protectFaces(dir,current,signal);
      if(moved){
        const written=updateProjectFile(dir,old=>{
          if(JSON.stringify(parseProject(old))!==initial) throw new LocalFailure('偵測人臉期間專案已變更。');
          return current;
        },'auto-layout');
        if(prepared) markCutClean(dir,written.hash);
      }
      signal.throwIfAborted();
      expected=JSON.stringify(current);
      if(JSON.stringify(readTimeline(dir))!==expected) throw new LocalFailure('偵測期間專案已變更。');
      if(Math.abs(current.meta.duration-duration)>1/current.meta.fps) throw new LocalFailure('實際時間軸長度與要求不符');
      const checked=version(dir);
      event('check',{shots:info.shots,duration,moved});
      const report=await runTool(dir,'check',[o.id,'--sheet'],signal);
      if(checked!==version(dir)) throw new LocalFailure('檢查期間專案已變更。');
      event('checked',{report});
      return {...info,duration,checked,report,moved};
  };
  const result=o.layout ? {summary:await apply(null),spent:totals([]),plan:{layout:o.remake,shiftLast:o.shiftLast}} :
    await edit({limits:o.limits,request,signal,save,event,apply});
  json(join(root,'plan.json'),result.plan);
  const headlines=readFileSync(join(dir,'storyboard.md'),'utf8').split('\n').filter(x=>x.startsWith('- ')).slice(0,12).map(l=>l.slice(2,74));
  json(join(root,'memory.json'),{...result.summary,headlines});
  return {summary:result.summary,spent:result.spent};
}

function writeLayout(dir:string,p:Project,offset:number,expected:string) {
  shiftLastShot(p,offset);
  updateProjectFile(dir,old=>{
    if(JSON.stringify(parseProject(old))!==expected) throw new LocalFailure('排版期間專案已變更。');
    return p;
  },'auto-layout');
  const title=p.meta.name;
  const labels=p.tracks.flatMap(t=>t.kind==='overlay'?t.items.flatMap(i=>
    typeof i.params?.text==='string'?['- '+i.params.text]:[]):[]);
  writeFileSync(join(dir,'storyboard.md'),['# '+title,'',...labels].join('\n')+'\n');
  return {title,style:'layout',shots:p.tracks.filter(t=>t.kind==='video').reduce((n,t)=>n+t.items.length,0)};
}

async function exportAndVerify(o:Options,dir:string,event:EventFn,signal:AbortSignal) {
  const folder=join(dir,'auto');
  const summary=load(join(folder,'memory.json'));
  const spent=totals(load(join(folder,'usage.json')).messages);
  const assertCurrent=()=>{if(version(dir)!==summary.checked) throw new LocalFailure('時間軸已改動，請重新檢查後由編輯器匯出。');};
  assertCurrent();
  const {meta}=readTimeline(dir);
  const {width,height,fps,duration}=meta;
  event('render',{width,height,fps,duration});
  const video=await runTool(dir,'render',['--project',o.id],signal);
  assertCurrent();
  event('verify');
  const qc=await verifyOutput(video,{width,height,fps,duration},join(folder,'preview.jpg'),signal);
  json(join(folder,'quality.json'),qc);
  if(qc.errors.length) throw new LocalFailure('成品未通過驗收：'+qc.errors.join('、'));
  signal.throwIfAborted();
  const sha256=await digest(video);
  assertCurrent();
  if(o.output) {
    mkdirSync(dirname(o.output),{recursive:true});
    copyFileSync(video,o.output,constants.COPYFILE_EXCL);
    if(await digest(o.output)!==sha256) throw new LocalFailure('輸出檔校驗失敗');
  }
  const output=o.output??video;
  const checkWarnings=Number(/(\d+) 個警告/.exec(summary.report??'')?.[1]??0);
  const warnings=checkWarnings?['剪輯檢查有 '+checkWarnings+' 個警告',...qc.warnings]:qc.warnings;
  json(join(folder,'report.json'),{project:o.id,summary,spent,video,output,sha256,qc,checkWarnings});
  event('done',{...spent,output,warnings});
}

export async function autoCommand(argv:string[]) {
  const o=options(argv);
  const dir=o.resume?fromProject(o.id):join(PROJECTS_DIR,o.id);
  if(!o.resume) {
    if(existsSync(dir)) throw new Error('專案已存在，請換新 ID。已通過檢查的專案可用 --resume。');
    mkdirSync(PROJECTS_DIR,{recursive:true});
    mkdirSync(dir);
    mkdirSync(join(dir,'auto'));
  }
  const folder=join(dir,'auto'),lock=join(folder,'running');
  if(o.resume&&!existsSync(join(folder,'memory.json'))) throw Error('專案沒有通過檢查的自動剪輯紀錄。');
  const event:EventFn=(phase,info={})=>{
    const entry={at:new Date().toISOString(),project:o.id,phase,...info};
    appendFileSync(join(folder,'events.jsonl'),JSON.stringify(entry)+'\n');
    console.log(o.stream?JSON.stringify(entry):'['+o.id+'] '+phase+' '+JSON.stringify(info));
  };
  writeFileSync(lock,String(process.pid),{flag:'wx'});
  const stop=new AbortController(),abort=()=>stop.abort();
  const onStop=(v:unknown)=>{if(v==='abort') abort();};
  process.on('message',onStop);
  process.once('SIGINT',abort);
  process.once('SIGTERM',abort);
  try {
    event('start',{resume:!!o.resume});
    const ready=o.resume?undefined:await assemble(o,dir,event,stop.signal);
    if(o.draft) event('draft',{...ready?.spent});
    else await exportAndVerify(o,dir,event,stop.signal);
  } catch(e) {
    event('failed',{error:(e instanceof Error?e.message:String(e)).slice(0,600)});
    throw e;
  } finally {
    process.off('message',onStop);
    process.off('SIGINT',abort);
    process.off('SIGTERM',abort);
    unlinkSync(lock);
  }
}
