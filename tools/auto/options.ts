import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { TELLCUT_ROOT } from '@tellcut/media-node';
import { parseArgs } from '../args.ts';
import { Usage } from '../usage.ts';
import { defaultModel, modelPrice } from './model.ts';
import type { Limit } from './plan.ts';

const help=[
  '用法：npm run tellcut -- auto --input <素材檔或資料夾> [--input …] [--id <新專案>] [--brief <需求>]',
  '  或 auto --source-project <舊專案>（只取原始影片與照片，再剪新片）',
  '  或 auto --remake <舊專案> [--library personal|project] [--id <新專案>]',
  '  或 auto --layout <舊專案> [--shift-last <秒>]（本機調整疊字、平移末鏡取材點，不呼叫模型）',
  '  或 auto --fix <舊專案> --brief <修正說明>（以修正模型重製文字）',
  '  或 auto --resume <已檢查專案> [--output <新檔.mp4>]（本機重試匯出，不呼叫模型）',
  '  --style editorial|diary|film  --duration 96  --aspect 9:16  --memory <專案>',
  '  --engine codex|claude  --model gpt-6.3-astra  --repair-model gpt-6.1-terra',
  '  --budget-usd 1.5  --token-budget 100000  --retries 1  --output <新檔.mp4>',
  '  --auto-check 和 --auto-render 預設開啟。--draft-only 只剪輯與檢查。--json 逐行輸出事件。',
  '  每支片獨立計量。預算於送出前預估、回應後核算，單次回應可能超出預留。'
].join('\n');

export interface Options {
  layout:boolean; shiftLast:number; id:string; inputs:string[]; sourceProject?:string; remake?:string; resume?:string; memory?:string; brief:string; duration?:number; aspect?:string;
  style?:string; personal:boolean; limits:Limit; output?:string; draft:boolean; stream:boolean;
}
function sourcePath(input:string) {
  const local=resolve(input);
  if(existsSync(local)) return local;
  const sibling=resolve(TELLCUT_ROOT,'..',input);
  if(/^sources[\\/]/.test(input) && existsSync(sibling)) return sibling;
  throw new Usage('找不到本機素材 '+input);
}
export function options(argv:string[]):Options {
  const a=parseArgs(argv,{
    '--input':'list','--source-project':'value','--id':'value','--remake':'value','--fix':'value','--layout':'value','--shift-last':'value','--resume':'value','--memory':'value','--style':'value','--library':'value',
    '--duration':'value','--aspect':'value','--engine':'value','--model':'value','--repair-model':'value','--brief':'value',
    '--budget-usd':'value','--token-budget':'value','--retries':'value','--output':'value','--draft-only':'switch',
    '--auto-check':'switch','--auto-render':'switch','--json':'switch'
  },help,{maxWords:0});
  const fix=a.get('--fix'),layout=a.get('--layout'),shiftLast=a.num('--shift-last')??0;
  if(layout && (a.has('--remake')||a.has('--fix')||a.has('--brief'))) throw new Usage('--layout 只做本機排版，不能同時指定文字任務');
  if((a.has('--shift-last')&&!layout)||!Number.isFinite(shiftLast)) throw new Usage('--shift-last 僅支援 --layout 的有限秒數');
  if(fix && (a.has('--remake') || !a.get('--brief')?.trim())) throw new Usage('--fix 需要 --brief 修正說明，不可同時指定 --remake。');
  const engine=a.get('--engine')??'codex',remake=a.get('--remake')??fix??layout,resume=a.get('--resume'),inputs=a.all('--input');
  const id=resume??a.get('--id')??'auto-'+Date.now(),sourceProject=a.get('--source-project');
  if([!!inputs.length,!!remake,!!resume,!!sourceProject].filter(Boolean).length!==1) throw new Usage(help);
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,89}$/.test(id)) throw new Usage('專案 ID 只能使用英數、-、_ 且以英數開頭');
  if(engine!=='codex' && engine!=='claude') throw new Usage('引擎應為 codex 或 claude');
  const repairModel=a.get('--repair-model')??defaultModel(engine,true);
  const model=a.get('--model')??(fix?repairModel:defaultModel(engine));
  const tokenBudget=a.num('--token-budget')??100000,budgetUsd=a.num('--budget-usd')??1.5,retries=a.num('--retries')??1;
  if(!modelPrice(engine,model)||!modelPrice(engine,repairModel)) throw new Usage('模型費率未知，請確認 --model 和 --repair-model');
  if(!Number.isSafeInteger(tokenBudget)||tokenBudget<=0||!Number.isFinite(budgetUsd)||budgetUsd<=0||
    !Number.isInteger(retries)||retries<0||retries>3) throw new Usage('預算必須大於零，修正次數限 0–3');
  const output=a.get('--output')?resolve(a.get('--output')!):undefined;
  const brief=(fix?'只改動指定欄位，其他欄位逐字保留。':'')+(a.get('--brief')??'');
  const aspect=a.get('--aspect'),duration=a.num('--duration'),style=a.get('--style'),lib=a.get('--library')??'personal';
  if(output&&(!/\.mp4$/i.test(output)||existsSync(output))) throw new Usage('請指定未使用的 .mp4 檔名 '+output);
  if(brief.length>3500) throw new Usage('剪輯需求請精簡至 3500 字內');
  if(aspect && aspect!=='9:16') throw new Usage('新剪輯支援 9:16，重製預設沿用來源比例');
  if(duration!==undefined&&(!Number.isInteger(duration)||duration<3||duration>3600)) throw new Usage('片長必須為整數秒，3 到 3600');
  if(style&&(remake||!['editorial','diary','film'].includes(style))) throw new Usage('新片版型請選 editorial、diary 或 film，重製沿用原版型');
  if(!['personal','project'].includes(lib)) throw new Usage('積木來源 personal 或 project');
  const draft=a.has('--draft-only');
  if(draft&&(output||a.has('--auto-render')||resume)) throw new Usage('--draft-only 不會輸出成片');
  if(resume && argv.some(t=>/^--/.test(t)&&!/^--(resume|output|json)(=|$)/.test(t))) throw new Usage('續跑只接受 --output 或 --json');
  return {layout:!!layout,shiftLast,id,remake,resume,sourceProject,inputs:inputs.map(sourcePath),brief,aspect,duration,style,memory:a.get('--memory'),personal:lib==='personal',
    output,draft,stream:a.has('--json'),limits:{engine,model,repairModel,tokenBudget,budgetUsd,retries}};
}
