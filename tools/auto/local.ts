import { spawn } from 'node:child_process';
import { createWriteStream, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killTree, TELLCUT_ROOT } from '@tellcut/media-node';
import { LocalFailure } from './plan.ts';

export function json(file:string,value:unknown) {
  const tmp=file+'.'+process.pid+'.part';
  writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');
  renameSync(tmp,file);
}

// No model polling: the child's close event wakes the job. Keep diagnostics local.
export async function runTool(dir:string,name:'cut'|'check'|'render',args:string[],signal?:AbortSignal) {
  signal?.throwIfAborted();
  const file=join(dir,'auto',name+'.log');
  const log=createWriteStream(file,{flags:'a'});
  const child=spawn(process.execPath,['--import','tsx','tools/'+name+'.ts',...args],{
    cwd:TELLCUT_ROOT,windowsHide:true,stdio:['ignore','pipe','pipe']
  });
  let tail='',error='';
  const abort=()=>{if(child.pid) killTree(child.pid,'SIGKILL',spawn,()=>child.kill());};
  signal?.addEventListener('abort',abort,{once:true});
  log.on('error',e=>{error=e.message;abort();});
  for (const stream of [child.stdout,child.stderr]) stream.setEncoding('utf8').on('data',(text:string)=>{
    log.write(text);tail=(tail+text).slice(-16000);
  });
  const code=await new Promise<number|null>(resolve=>{
    child.on('error',e=>{error=e.message;});
    child.on('close',c=>resolve(c));
  });
  signal?.removeEventListener('abort',abort);
  log.end();
  signal?.throwIfAborted();
  if(error) throw new LocalFailure(error);
  const lines=tail.trim().split(/\r?\n/);
  const errors=lines.filter(l=>l.startsWith('錯誤 '));
  if(code!==0) {
    const summary=(errors.length?errors.slice(0,4):lines.slice(-7)).join(' ').slice(0,600);
    const message=name+' 失敗，詳見 auto/'+name+'.log。'+summary;
    if(name==='check' && errors.some(t=>/文字超出安全區（(?:上方|下方)）/.test(t)))throw new LocalFailure(message);
    if(name==='check' && errors.length && errors.every(t=>/讀|文字|太長|標題|字幕/.test(t))) throw Error(message);
    throw new LocalFailure(message);
  }
  if(name==='render') {
    const video=[...lines].reverse().find(l=>l.startsWith('done → '))?.slice(7).trim();
    if(!video) throw new LocalFailure('找不到匯出路徑');
    return video;
  }
  if(name==='check' && !lines.some(l=>l.startsWith('成品縮圖：')))
    throw new LocalFailure('畫面與混音檢查未完成，見 auto/check.log');
  return [...lines].reverse().find(l=>/^共 \d+ 個錯誤|^沒有發現問題/.test(l))??lines.at(-1)?.slice(-180)??'';
}
