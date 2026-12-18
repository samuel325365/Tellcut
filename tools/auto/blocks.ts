import {existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync, renameSync, rmSync} from 'node:fs';
import {basename,join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {blockDir,blocksDir,readBlock,versionOf,writeJsonFile,useBlock} from '@tellcut/media-node';
import type {StoryCut} from './fresh-cut.ts';
import type {DialogueCut} from './dialogue-cut.ts';

type Role='title'|'line'|'end';
type Look=StoryCut['style']|'dialogue';
function define(id:string,name:string,role:Role,looks:Look[],beats:string,motion:string,coverage:number,sound:string){
  return {id,name,role,looks,beats:beats.split(' '),motion,coverage,sound,slug:'tc2-'+id.toLowerCase(),
    desc:motion+'，適合'+beats+'。可調題字、章節、位置、進場速度及色系。'};
}
export const catalog=[
  define('Search','搜尋起手','title',['diary','editorial'],'hook','搜尋框逐字顯示',9,'feltKey'),
  define('Cover','手帳封面','title',['diary','editorial'],'hook','斜放紙卡與展開色條',9,'albumSlip'),
  define('Finder','觀景取框','title',['film','editorial'],'hook','對角取景框推近',7,'woodLatch'),
  define('Lead','刊頭直線','title',['editorial','film','diary'],'hook','直線帶出主標',7,'brushLift'),
  define('Pin','沿途座標','line',['diary','editorial'],'build rise','定位針滑入',7,'corkTap'),
  define('Slip','膠帶拍立得','line',['diary','editorial'],'build breath','膠帶紙條浮出',8,'albumSlip'),
  define('Index','鏡頭編號','line',['film','editorial','diary'],'build rise','編號與底線滑入',7,'woodLatch'),
  define('Aside','一行旁白','line',['film','dialogue','diary'],'breath turn','明體短句與細線',6,'silkPass'),
  define('Reply','回覆氣泡','line',['dialogue','diary'],'rise build','圓角訊息跳出',7,'feltKey'),
  define('Focus','焦點側記','line',['film','editorial'],'rise turn','琥珀側標淡入',6,'roomFall'),
  define('Marker','劃一句','line',['dialogue','editorial','diary'],'turn rise','螢光筆掃過',7,'inkStroke'),
  define('Margin','欄外小註','line',['dialogue','film','editorial'],'build breath','章節旁註上移',6,'feltKey'),
  define('Ribbon','折角色帶','line',['editorial','diary'],'rise build','短色帶傾斜浮現',7,'brushLift'),
  define('Ticket','下一張票','end',['diary','editorial'],'open','票根與播放符號滑入',8,'albumSlip'),
  define('Next','箭頭續看','end',['film','editorial','dialogue'],'open','箭頭指向下一段',6,'feltKey'),
  define('Trace','接續進度','end',['film','editorial','dialogue'],'open','進度滑點標示片尾',7,'silkPass'),
  define('Listen','留白續聽','end',['dialogue'],'open','續聽提示與展開底線',5,'feltKey'),
  define('Post','手札落款','end',['diary','film'],'open','落款紙條與頁碼',9,'inkStroke'),
];
type Block=typeof catalog[number];
const owner='tellcut-blocks-v2';
export function installBlocks(root:string){
  const source=readFileSync(new URL('./block-overlay.js',import.meta.url),'utf8');
  mkdirSync(blocksDir(root),{recursive:true});
  const available:Block[]=[];
  for(const b of catalog){
    const target=blockDir(root,b.slug),main='fx/'+b.id+'.js';
    const code=source.replace('/*catalog*/null',JSON.stringify(b));
    if(!existsSync(target)){
      const tmp=mkdtempSync(join(blocksDir(root),'.seed-'));
      try{
        mkdirSync(join(tmp,'fx'));
        writeFileSync(join(tmp,main),code);
        writeJsonFile(join(tmp,'entry.json'),{
          types:[{type:'fx.b2'+b.id,name:b.name,desc:b.desc,category:b.role==='title'?'title':'caption'}],
          main,files:[main],from:{project:owner,file:main},savedAt:new Date().toISOString(),version:versionOf(tmp,[main]),
          tags:{genres:b.beats,looks:b.looks},catalog:{version:2,...b},
        });
        try{renameSync(tmp,target);}catch(e){if(!existsSync(target))throw e;}
      }finally{rmSync(tmp,{recursive:true,force:true});}
    }
    const entry=readBlock(root,b.slug);
    // Upgrade only the byte-identical shipped 2.0 module. Keep personal tags,
    // edited blocks, thumbnails and copies already embedded in projects intact.
    if(entry?.from?.project===owner&&entry.main===main&&entry.files.length===1&&entry.files[0]===main&&
      entry.types[0]?.type==='fx.b2'+b.id&&existsSync(join(target,main))){
      const previous=readFileSync(join(target,main),'utf8');
      const unbound=previous.replace(JSON.stringify(b),'/*catalog*/null').replaceAll('\r\n','\n');
      if(previous!==code&&createHash('sha256').update(unbound).digest('hex')==='6782fb9b46816367b649a08c76c0fab464b30f15e4bf8992f7377b03c88a1389'
        &&versionOf(target,[main])===entry.version){
        const tmp=join(target,main+'.'+process.pid+'.tmp');
        writeFileSync(tmp,code);
        renameSync(tmp,join(target,main));
        const {slug,...metadata}=entry;
        writeJsonFile(join(target,'entry.json'),{...metadata,version:versionOf(target,[main])});
      }
    }
    if(entry?.from?.project===owner&&entry.main===main&&entry.types[0]?.type==='fx.b2'+b.id&&
       existsSync(join(target,main))&&readFileSync(join(target,main),'utf8')===code)available.push(b);
  }
  return available;
}
function recent(projects:string){
  const rows:{at:number;ids:string[];warnings:number}[]=[];
  for(const f of readdirSync(projects,{withFileTypes:true})){
    if(!f.isDirectory()||f.name.startsWith('_'))continue;
    const path=join(projects,f.name,'auto','report.json');
    if(!existsSync(path))continue;
    try{
      const {summary,qc}=JSON.parse(readFileSync(path,'utf8'));
      if(qc?.errors?.length===0&&summary.palette?.blocks?.some((s:string)=>s.startsWith('fx.b2')))
        rows.push({at:statSync(path).mtimeMs,ids:summary.palette.blocks,warnings:qc.warnings.length});
    }catch{/* Partial exports do not affect the rotation. */}
  }
  return rows.sort((a,b)=>b.at-a.at).slice(0,10);
}
export function shortlist(pool:Block[],look:Look,role:Role,beat:string,used:string[],past:ReturnType<typeof recent>=[]){
  const matching=pool.filter(b=>b.role===role&&b.looks.includes(look));
  // Only the title and closing treatments have neutral alternatives. Never put a
  // light-background dialogue preset over footage or vice versa.
  if(matching.length<3&&look!=='dialogue'&&role!=='line'){
    const neutral=pool.filter(b=>b.role===role&&b.looks[0]!=='dialogue'&&!matching.includes(b));
    matching.push(...neutral.slice(0,3-matching.length));
  }
  return matching.map(b=>{
    const history=past.reduce((n,r,i)=>n+(r.ids.includes('fx.b2'+b.id)?(12+Math.min(6,r.warnings*2))/(i+1):0),0);
    const repeat=used.filter(id=>id===b.id).length*14+(used.at(-1)===b.id?36:0);
    const score=(b.looks[0]===look?7:b.looks.includes(look)?0:-12)+(b.beats.includes(beat)?10:0)-b.coverage*.45-repeat-history;
    return {b,score:+score.toFixed(2)};
  }).sort((a,b)=>b.score-a.score).slice(0,5);
}
export type Assignment={file:string;type:string;sound?:string};
export type Picks=Record<string,Assignment>;
// A callback to an audible line is safer than implying an unsupported outcome.
export function callback(plan:StoryCut,value:unknown){
  const v=value as {support?:{kind:string};continuity?:{quotes?:{text:string;shot:number}[]}};
  const last=plan.sections.at(-1);
  if(!last||last.purpose!=='open'||v.support?.kind!=='none'||!/(收尾|後續|最後|完整版|接著看|結果)/.test(plan.cta))return;
  const spoken=plan.sections.flatMap(s=>s.shots.filter(x=>x.detail?.kind==='voice').map(x=>x.number));
  const quote=v.continuity?.quotes?.find(q=>spoken.includes(q.shot)&&/^[\u3400-\u9fff]{4,8}$/.test(q.text)&&!/(.)\1/.test(q.text));
  if(!quote)return;
  const before=plan.cta;
  last.text=plan.cta='「'+quote.text+'」之後呢？看長片';
  return {before,after:plan.cta,shot:quote.shot};
}
export async function dress(dir:string,plan:StoryCut|DialogueCut,root:string){
  const pool=installBlocks(root),past=recent(dirname(dir)),ids:string[]=[],rows:unknown[]=[];
  const look='style' in plan?plan.style:'dialogue';
  const picks:Picks={};
  const add=async(part:number,role:Role,beat:string)=>{
    const ranked=shortlist(pool,look,role,beat,ids,past);
    if(!ranked.length)return;
    const b=ranked[0].b;
    const {file}=await useBlock({root,projectDir:dir,projectId:basename(dir),slug:b.slug});
    const key=part+'-'+role;
    picks[key]={file,type:'fx.b2'+b.id,sound:b.sound};
    rows.push({key,beat,selected:b.id,candidates:ranked.map(({b,score})=>[b.id,score])});
    ids.push(b.id);
  };
  if('sections' in plan){
    for(const [i,s] of plan.sections.entries()){
      if(!plan.direction||s.text){
        const last=i===plan.sections.length-1;
        if(!i)await add(i,'title','hook');
        if(!plan.direction||i&&!last)await add(i,'line',s.purpose??'build');
        if(last)await add(i,'end','open');
      }
    }
  }else{
    for(let i=0;i<4;i++)await add(i,'line',['build','rise','turn','breath'][i]);
    await add(4,'end','open');
    if(Object.keys(picks).length!==5)return;
  }
  plan.blocks=picks;
  writeJsonFile(join(dir,'auto','blocks.json'),{version:2,look,music:plan.recording?.name,rows});
}
