import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { TELLCUT_ROOT } from '@tellcut/media-node';
import { parseArgs } from '../args.ts';
import { Usage } from '../usage.ts';
import { defaultModel, modelPrice } from './model.ts';
import type { Limit } from './plan.ts';

const help=[
  '用法：npm run tellcut -- auto --input <素材檔或資料夾> [--input …] [--id <新專案>] [--brief <需求>]',
  '  或 auto --source-project <舊專案> [--reuse-plan]（無此旗標時只使用原始素材，指定時沿用 Playbook 分鏡，不呼叫模型）',
  '  或 auto --source-project <舊專案> --rescore（沿用初剪分鏡，重新呼叫模型評分並複查文案）',
  '  或 auto --source-project <舊專案> --reuse-pitch --media-context（保留初選故事，重新排分鏡和複查）',
  '  或 auto --remake <舊專案> [--library personal|project] [--id <新專案>]',
  '  或 auto --layout <舊專案> [--shift-last <秒>]（本機調整疊字、平移末鏡取材點，不呼叫模型）',
  '  或 auto --fix <舊專案> --brief <修正說明>（以修正模型重製文字）',
  '  或 auto --resume <已剪輯專案> [--output <新檔.mp4>]（本機重試檢查或匯出，不呼叫模型）',
  '  --style editorial|diary|film|dialogue|rotate  --duration 96  --aspect 9:16  --memory <專案>',
  '  --engine codex|claude  --model gpt-6.3-astra  --repair-model gpt-6.1-terra',
  '  --budget-usd 1.5  --token-budget 100000  --retries 1  --output <新檔.mp4>',
  '  --reaction-review 允許重播時傳送替代畫面與對應字幕，重新評估反應與切點。',
  '  --polish-draft 配合 --story-script 離線複查字幕、裁切與續看問題。',
  '  --story-candidates <auto/story-candidates.json> 沿用同原片和需求的候選，重新編排及修剪，會呼叫模型。',
  '  --story-engine 3 單支人聲影片。傳送完整逐字稿與取樣畫面。--story-script <auto/story-script.json> 可離線重剪。',
  '  --media-context 新剪時傳送局部逐字稿，對談模式額外傳送取樣畫面。',
  '  --soundtrack <音訊檔> 新剪使用長度足夠的本機配樂，未指定時優先選個人庫同類型錄音。',
  '  --sound-cues <JSON> 僅用於沿用或重評畫面分鏡，依鏡號選取原音並自動壓低配樂。',
  '  --auto-check 和 --auto-render 預設開啟。--draft-only 只剪輯與檢查。--json 逐行輸出事件。',
  '  每支片獨立計量。預算於送出前預估、回應後核算，單次回應可能超出預留。'
].join('\n');

export interface Options {
  reactionReview?:boolean; polishDraft?:boolean; story3?:boolean; storyScript?:string; storyCandidates?:string;
  reusePitch?:boolean;
  soundtrack?:string;
  soundCues?:string;
  rescore?:boolean;
  mediaContext?:boolean; reusePlan?:boolean; fix:boolean; layout:boolean; shiftLast:number; id:string; inputs:string[]; sourceProject?:string; remake?:string; resume?:string; memory?:string; brief:string; duration?:number; aspect?:string;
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
    '--reaction-review':'switch','--polish-draft':'switch','--story-engine':'value','--story-script':'value','--story-candidates':'value','--reuse-pitch':'switch',
    '--soundtrack':'value',
    '--sound-cues':'value',
    '--input':'list','--source-project':'value','--reuse-plan':'switch','--rescore':'switch','--media-context':'switch','--id':'value','--remake':'value','--fix':'value','--layout':'value','--shift-last':'value','--resume':'value','--memory':'value','--style':'value','--library':'value',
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
  const reusePlan=a.has('--reuse-plan');
  const rescore=a.has('--rescore');
  if(rescore&&(!sourceProject||reusePlan||a.has('--duration')||a.has('--style')))
    throw new Usage('--rescore 需要 --source-project，沿用初稿片長和風格，不能與 --reuse-plan 並用。');
  const mediaContext=a.has('--media-context');
  const reusePitch=a.has('--reuse-pitch');
  if(reusePitch&&(!sourceProject||!mediaContext||reusePlan||rescore||a.has('--duration')||a.has('--style')))
    throw new Usage('--reuse-pitch 需要 --source-project 和 --media-context，沿用原片長及版型。');
  const soundtrack=a.get('--soundtrack');
  const soundCues=a.get('--sound-cues');
  if(soundCues&&!reusePlan&&!rescore)throw new Usage('--sound-cues 需要 --reuse-plan 或 --rescore');
  if(soundtrack&&(remake||resume))throw new Usage('--soundtrack 僅適用新剪或沿用分鏡');
  if(mediaContext&&(reusePlan||remake||resume))throw new Usage('--media-context 僅適用於新剪');
  if(reusePlan&&(!sourceProject||['--brief','--style','--memory','--duration'].some(k=>a.has(k))))
    throw new Usage('--reuse-plan 搭配 --source-project，沿用原專案的分鏡、風格和片長。');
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
  if(style&&(remake||!['editorial','diary','film','dialogue','rotate'].includes(style))) throw new Usage('新片版型請選 editorial、diary、film、dialogue 或 rotate，重製沿用原版型');
  if(!['personal','project'].includes(lib)) throw new Usage('積木來源 personal 或 project');
  const draft=a.has('--draft-only');
  if(draft&&(output||a.has('--auto-render')||resume)) throw new Usage('--draft-only 不會輸出成片');
  if(resume && argv.some(t=>/^--/.test(t)&&!/^--(resume|output|json)(=|$)/.test(t))) throw new Usage('續跑只接受 --output 或 --json');
  const version=a.get('--story-engine')??'2',story3=version==='3',script=a.get('--story-script');
  const reactionReview=a.has('--reaction-review');
  if(reactionReview&&!script)throw new Usage('--reaction-review 只用於 --story-script 的聯網複查');
  const polishDraft=a.has('--polish-draft');
  if(polishDraft&&!script)throw new Usage('--polish-draft 需要 --story-script 的原稿');
  const candidates=a.get('--story-candidates');
  if(candidates&&(!story3||script))throw new Usage('--story-candidates 限 3.0 新剪，不能和 --story-script 併用');
  if(!['2','3'].includes(version)||script&&!story3)throw new Usage('請用 --story-engine 2 或 3，--story-script 僅供版本 3 使用');
  if(story3&&(remake||reusePitch||rescore||reusePlan||resume||soundCues||(duration??96)<15))
    throw new Usage('Story Engine 3.0 需要單支原片新剪，片長至少 15 秒');
  return {story3,reactionReview,polishDraft,storyCandidates:candidates?sourcePath(candidates):undefined,storyScript:script?sourcePath(script):undefined,reusePitch,soundCues:soundCues?sourcePath(soundCues):undefined,soundtrack:soundtrack?sourcePath(soundtrack):undefined,mediaContext,reusePlan,rescore,fix:!!fix,layout:!!layout,shiftLast,id,remake,resume,sourceProject,inputs:inputs.map(sourcePath),brief,aspect,duration,style,memory:a.get('--memory'),personal:lib==='personal',
    output,draft,stream:a.has('--json'),limits:{engine,model,repairModel,tokenBudget,budgetUsd,retries}};
}
