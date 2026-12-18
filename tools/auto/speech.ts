import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { splitAtPauses, type Transcript } from '@tellcut/engine';
import { atomic, readTranscript, sourceHash, TELLCUT_ROOT, transcribeProvider } from '@tellcut/media-node';

// Reuse the editor transcript first. Otherwise keep the local provider's timed output
// across new projects, invalidating on model, file identity, size, or mtime changes.
export async function localSpeech(dir:string, file:string, signal?:AbortSignal,model?:string) {
  signal?.throwIfAborted();
  const prior=readTranscript(dir,file);
  if(prior?.segments.length) return { transcript:prior, hit:true };
  const {cache,path,stt}=speechCache(file,model);
  const hit=existsSync(path);
  if(!hit) {
    mkdirSync(cache,{recursive:true});
    await atomic(path, tmp=>stt.transcribe(file,tmp,{signal,model}));
  }
  signal?.throwIfAborted();
  const transcript=splitAtPauses(JSON.parse(readFileSync(path,'utf8')) as Transcript);
  return {transcript,hit};
}

function speechCache(file:string,model?:string){
  const stt=transcribeProvider();
  if(stt.online) throw Error('對話剪輯需要本機語音辨識器。');
  const cache=join(TELLCUT_ROOT,'.cache','auto-speech');
  const active=process.env.TELLCUT_WHISPER_MODEL??model??stt.model;
  const key=sourceHash('speech-1|'+stt.id+'|'+active,TELLCUT_ROOT,file);
  return {stt,cache,path:join(cache,key+'.json')};
}
export function timedCache(dir:string,file:string){
  const prior=readTranscript(dir,file);
  if(prior?.segments.length)return prior;
  const {path}=speechCache(file);
  if(existsSync(path))return splitAtPauses(JSON.parse(readFileSync(path,'utf8')) as Transcript,.4);
}
