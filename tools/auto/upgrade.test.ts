import {existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, test} from 'vitest';
import {costDashboard} from '../tokens.ts';
import {digest,relink} from '../maintain.ts';
import {acquireAutoLock} from './index.ts';
import {chooseLook,history,variation} from './history.ts';
import {ambientGain,penalty,shortlist} from './screen.ts';
import {sweepScratch} from '../../packages/media-node/src/scratch.ts';

const folder=()=>mkdtempSync(join(tmpdir(),'upgrade-'));
const write=(file:string,object:unknown)=>writeFileSync(file,JSON.stringify(object));

test('restore only verified copies, preserve original report and skip a busy job',async()=>{
  const root=folder(),dir=join(root,'trip','auto'),outputs=join(root,'out');
  mkdirSync(dir,{recursive:true});mkdirSync(outputs);
  const file=join(dir,'report.json'), good=join(outputs,'同一支片.mp4'), wrong=join(outputs,'wrong.mp4');
  writeFileSync(good,'content');writeFileSync(wrong,'another');
  const original={project:'trip',video:join(dir,'gone.mp4'),output:join(dir,'gone2.mp4'),sha256:await digest(good)};
  write(file,original);
  expect((await relink(root,outputs)).matched).toEqual(['trip']);
  expect(JSON.parse(readFileSync(file,'utf8'))).toEqual(original);
  const release=acquireAutoLock(join(dir,'running'));
  try {expect((await relink(root,outputs,true)).skipped).toEqual(['trip']);} finally {release();}
  expect((await relink(root,outputs,true)).matched).toEqual(['trip']);
  expect(JSON.parse(readFileSync(file,'utf8'))).toMatchObject({video:good,output:good,originalPaths:{video:original.video}});
  expect((await relink(root,outputs,true)).matched).toHaveLength(0);
  write(file,{...original,sha256:'f'.repeat(64)});
  expect((await relink(root,outputs,true)).unresolved).toEqual(['trip']);
});

test('legacy live locks are respected and stale locks are recovered',()=>{
  const lock=join(folder(),'running');
  writeFileSync(lock,String(process.pid));utimesSync(lock,1,1);
  expect(()=>acquireAutoLock(lock)).toThrow();
  writeFileSync(lock,String(2**30));utimesSync(lock,1,1);
  const release=acquireAutoLock(lock);
  expect(existsSync(lock)).toBe(true);release();expect(existsSync(lock)).toBe(false);
});

test('an expired managed scratch folder is removed without touching live jobs and unknown files',()=>{
  const root=folder(),day=86400_000;
  const make=(name:string,days:number)=>{
    const d=join(root,name);mkdirSync(d);const file=join(d,'one');writeFileSync(file,'one');
    const t=new Date(Date.now()-days*day);utimesSync(file,t,t);utimesSync(d,t,t);return d;
  };
  const dead=make('tc-99999999-sheet-Abc123',8),live=make('tc-'+process.pid+'-sheet-Abc123',10);
  const other=make('old-work',20),younger=make('tc-99999999-faces-Abc123',2);
  expect(sweepScratch(root)).toMatchObject({eligibleBytes:3,removed:0});
  expect(sweepScratch(root,true)).toMatchObject({removed:1,removedBytes:3});
  expect([dead,live,other,younger].map(d=>existsSync(d))).toEqual([false,true,true,true]);
  expect(sweepScratch(root,true,Date.now(),0).removed).toBe(1);
});

test('cost dashboard separates stage and local month, missing prices stay unknown and no prompt is returned',()=>{
  const root=folder(), dir=join(root,'abc','auto');mkdirSync(dir,{recursive:true});
  const message={role:'assistant',stage:'plan',text:'never send this',time:new Date(2026,10,30).getTime(),
    usage:{input:13,cacheRead:3,cacheWrite:0,output:5,reasoning:2,cost:0.1,costKind:'estimated'}};
  write(join(dir,'usage.json'),{messages:[message,{...message,stage:'repair',time:new Date(2026,11,2).getTime(),usage:undefined}]});
  const d=costDashboard(root);
  expect(d.rows).toMatchObject([{stage:'repair',month:'2026-12',missing:1},{project:'abc',stage:'plan',tokens:21,month:'2026-11',estimated:.1}]);
  expect(JSON.stringify(d)).not.toContain('never send this');
});

test('history avoids the latest look, score and accent and does not override manual style',()=>{
  const root=folder(),dir=join(root,'a','auto');mkdirSync(dir,{recursive:true});
  write(join(dir,'memory.json'),{});write(join(root,'a','fresh-plan.json'),{style:'diary',music:'window-keys'});
  const past=history(root);
  expect(chooseLook('diary',past)).toBe('diary');
  expect(chooseLook('rotate',past)).not.toBe('diary');
  expect(variation('diary',past)).toMatchObject({music:'coast-nylon',accent:'slide'});
  expect(variation('film',past,'custom').music).toBe('custom');
});

test('limit harsh location audio and preserve silence',()=>{
  expect(ambientGain(-65,-50)).toBeNull();
  expect(ambientGain(-16,-2,-18)).toBeLessThan(ambientGain(-16,-2,-37)!);
  expect(ambientGain(-20,-1)).toBeLessThanOrEqual(-11);
});

test('screen duplicate, dark, soft and rapidly reversing frames only if alternatives fit',()=>{
  const a=Buffer.from(Array.from({length:1024},(_,i)=>i%2?200:50)),b=Buffer.from(a.map(x=>250-x));
  expect(penalty(Buffer.concat([a,b,a]),[])).toBeGreaterThan(penalty(a,[]));
  const frames=[a,a,Buffer.alloc(1024),Buffer.alloc(1024,127),b],cells=frames.map(()=>({image:true,span:0}));
  expect(shortlist(cells,frames,2,12)).toEqual([0,4]);
  expect(shortlist(cells,frames,2,30)).toHaveLength(5);
});
