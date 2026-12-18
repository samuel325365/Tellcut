import {afterEach,expect,test} from 'vitest';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {catalog,installBlocks,shortlist,callback} from './blocks.ts';
import {recordings,recentBeds} from './soundtrack.ts';
import type {StoryCut} from './fresh-cut.ts';
import {foleyIds,renderFoley} from '../../packages/plugin-common/src/sfx/foley.ts';

const folders:string[]=[];
function folder(){const dir=mkdtempSync(join(tmpdir(),'tc-blocks-'));folders.push(dir);return dir;}
afterEach(()=>{for(const f of folders.splice(0))rmSync(f,{recursive:true,force:true});});

test('install is repeatable and preserves personal edits or colliding names',()=>{
  const dir=folder();
  expect(installBlocks(dir)).toHaveLength(18);
  expect(installBlocks(dir)).toEqual(catalog);
  const file=join(dir,'blocks','tc2-search','fx','Search.js');
  writeFileSync(file,'custom');
  expect(installBlocks(dir)).toHaveLength(17);
  expect(readFileSync(file,'utf8')).toBe('custom');
});
test('rank considers look, role, repeated cues and previously delivered projects',()=>{
  for(const look of ['diary','film','editorial','dialogue'] as const){
    for(const role of ['title','line','end'] as const){
      if(look==='dialogue'&&role==='title')continue;
      const options=shortlist(catalog,look,role,'rise',[]);
      expect(options.length).toBeGreaterThanOrEqual(3);
      expect(options.length).toBeLessThanOrEqual(5);
      expect(options.every(v=>v.b.role===role)).toBe(true);
      const first=options[0].b.id;
      expect(shortlist(catalog,look,role,'rise',[first])[0].b.id).not.toBe(first);
    }
  }
  const best=shortlist(catalog,'diary','title','hook',[])[0].b.id;
  const history=[{at:1,ids:['fx.b2'+best],warnings:1}];
  expect(shortlist(catalog,'diary','title','hook',[],history)[0].b.id).not.toBe(best);
});
test('callback only uses a kept voice with weak, unsupported ending',()=>{
  const plan={cta:'回長片看後續',sections:[{purpose:'open',shots:[{number:8,detail:{kind:'voice'}}]}]} as StoryCut;
  const value={support:{kind:'none'},continuity:{quotes:[{text:'你看那個人',shot:1}]}};
  expect(callback(plan,value)).toBeUndefined();
  value.continuity.quotes[0].shot=8;
  expect(callback(plan,{...value,support:{kind:'moment'}})).toBeUndefined();
  expect(callback(plan,value)?.after).toContain('你看那個人');
  expect(plan.sections[0].text).toBe(plan.cta);
});
test('dialogue rotates by the actual recording, even without fresh-plan.json',()=>{
  const root=folder(),auto=join(root,'podcast','auto'),beds=join(root,'soundtracks','dialogue');
  mkdirSync(auto,{recursive:true});mkdirSync(beds,{recursive:true});
  writeFileSync(join(auto,'memory.json'),JSON.stringify({style:'dialogue'}));
  writeFileSync(join(auto,'soundtrack.json'),JSON.stringify({name:'A.wav'}));
  for(const f of ['A.wav','B.wav','notes.txt'])writeFileSync(join(beds,f),'');
  expect(recordings(root,'dialogue',recentBeds(root,'dialogue'))).toEqual([join(beds,'B.wav'),join(beds,'A.wav')]);
});
test('all eight foley events are playable, deterministic and bounded',()=>{
  expect(foleyIds).toHaveLength(8);
  for(const b of catalog)expect(foleyIds).toContain(b.sound);
  for(const id of foleyIds){
    const data=renderFoley(id,48000,2);
    expect(data.every(Number.isFinite)).toBe(true);
    expect(data.reduce((a,x)=>Math.max(a,Math.abs(x)),0)).toBeLessThanOrEqual(.481);
    expect(data.some(x=>Math.abs(x)>.04)).toBe(true);
    expect(Buffer.from(data.buffer).equals(Buffer.from(renderFoley(id,48000,2).buffer))).toBe(true);
  }
});
