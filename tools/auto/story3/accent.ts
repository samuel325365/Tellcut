import {copyFileSync,existsSync,mkdirSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {ffprobe} from '@tellcut/media-node';

// A local one-shot at the end of speech. Never truncate a long sound to fit a short hold.
export async function pickAccent(root:string,dir:string,style:string,seed:string,room:number,signal:AbortSignal){
  if(!['diary','film','editorial','dialogue'].includes(style))return;
  const folder=join(root,'sound-effects',style);
  if(!existsSync(folder))return;
  const files=readdirSync(folder,{withFileTypes:true}).filter(f=>f.isFile()&&/\.wav$/i.test(f.name)).map(f=>f.name).sort();
  const first=createHash('sha256').update(seed).digest().readUInt32LE(0)%Math.max(files.length,1);
  for(let i=0;i<files.length;i++){
    const name=files[(first+i)%files.length],file=join(folder,name);
    signal.throwIfAborted();
    try{
      const length=Number(await ffprobe(['-show_entries','format=duration','-of','csv=p=0',file]));
      if(!(length>=.12&&length<=Math.min(room,2.5)))continue;
      mkdirSync(join(dir,'media','sfx'),{recursive:true});
      copyFileSync(file,join(dir,'media','sfx',name));
      return name;
    }catch{signal.throwIfAborted();}
  }
}
