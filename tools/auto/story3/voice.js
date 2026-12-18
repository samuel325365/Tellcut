// One cue per timeline item. Preview, seeking and final export share a clock.
const box=(root,css,text='')=>{
 const node=document.createElement('div');
 node.style.cssText='position:absolute;box-sizing:border-box;white-space:nowrap;line-height:1.27;'+css;
 node.textContent=text;root.appendChild(node);return node;
};
const str=(key,label)=>({key,label,type:'string',default:''});
const count=(key,label)=>({key,label,type:'number',default:1,min:1,max:100,step:1});
const bool=(key,label)=>({key,label,type:'bool',default:false});
const num=n=>String(n).padStart(2,'0');
const clamp=t=>Math.max(0,Math.min(1,t));
const fontSize=(text,max,width=820)=>Math.min(max,Math.floor(width/Math.max(1,Array.from(text).length)));
const split=s=>{
 const a=Array.from(s);
 if(a.length<=14)return [s];
 const mid=Math.round(a.length/2);
 // Find a natural break without splitting a Latin name, number or contraction.
 const latin=c=>/[\p{Script=Latin}\p{N}'’\-]/u.test(c);
 let best=Infinity,rows=[s];
 for(let i=1;i<a.length;i++){
   if(latin(a[i-1])&&latin(a[i])||/[，、。；？！：,]/.test(a[i]))continue;
   const left=a.slice(0,i).join('').trim(),right=a.slice(i).join('').trim();
   if(!left||!right)continue;
   const penalty=Math.abs(mid-i)+(/[，、。；？！,]$/.test(left)?0:a[i-1]===' '?3:5);
   if(penalty<best){rows=[left,right];best=penalty}
 }
 return rows;
};
export default [{
 type:'fx.voiceStory',category:'caption',label:'人物原音｜故事提要',kind:'overlay',
 doc:'一段原音配一行重點，支援留白訪談、旅途手記、人物紀實與片尾時間。',
 params:[str('title','主題'),str('sub','副標'),str('point','本段重點'),str('text','原音意譯'),str('stamp','續看時間'),
 {key:'look',label:'版型',type:'enum',options:['diary','film','dialogue','editorial'],default:'dialogue'},
 count('part','段落'),count('total','總段數'),bool('ending','續看'),bool('wide','寬畫面'),bool('first','開場')],
 build({root,W,H,params:p}){
  const stage=box(root,'left:0;top:0;width:1080px;height:1920px;transform-origin:0 0;transform:scale('+(W/1080)+','+(H/1920)+');font:900 58px "Noto Sans TC",sans-serif;');
  const talk=p.look==='dialogue',film=p.look==='film',wide=p.wide||talk;
  const ink=talk?'#142747':'#fffbed',accent=talk?'#2348b6':film?'#ffd391':'#fff1b6';
  const centered='left:0;width:100%;text-align:center;color:'+ink+';';
  const code='font:700 30px/1.2 monospace;letter-spacing:2px;';
  const serif='font-family:"Noto Serif TC",serif;';
  const shadow='text-shadow:0 2px 5px #000d,0 2px 24px #000c;';
  const head=(top,t,n,css='')=>box(stage,centered+'top:'+top+'px;font-size:'+fontSize(t,n)+'px;'+css,t);
  const idx=num(p.part)+'  /  '+num(p.total);
  if(!wide)box(stage,'inset:0;background:linear-gradient(#090a0b73,transparent 27%,transparent 58%,#090a0ba8 88%)');
  if(talk){
   for(const [i,h] of [16,30,52,34,18].entries())box(stage,'left:'+(72+i*14)+'px;top:'+(147-h/2)+'px;width:7px;height:'+h+'px;background:'+accent+';border-radius:12px');
   box(stage,code+'left:164px;top:130px;color:'+ink,'PODCAST');
   box(stage,code+'right:106px;top:130px;color:'+accent,idx);
   box(stage,'left:72px;top:202px;width:936px;height:2px;background:#b1b9c4');
   head(258,p.title,79,serif);
   const size=fontSize(p.sub,78),width=size*Array.from(p.sub).length;
   box(stage,'left:'+(540-width/2)+'px;top:'+(372+size*.88)+'px;width:'+width+'px;height:22px;background:#ffd175');
   head(372,p.sub,78,serif+'color:'+accent);
  }else if(p.part===1||p.ending){
   const top=wide?265:216;
   head(top,p.title,78,shadow+(film?serif:''));
   head(top+104,p.sub,60,shadow+'color:'+accent);
  }else{
   const top=wide?345:255;
   const fs=fontSize(p.point,57,745);
   if(film){
    head(top-58,idx,34,code+'color:'+accent);
    head(top,p.point,fs,serif+shadow);
   }else{
    const t=box(stage,'left:49%;transform:translateX(-50%) rotate(-1.1deg);top:'+top+'px;padding:14px 33px 19px;background:#fffbee;color:#233a2c;box-shadow:0 6px 24px #0003;font-size:'+fs+'px;',p.point);
    box(t,'left:35%;width:30%;height:22px;top:-10px;background:#edb969d9;transform:rotate(3deg)');
   }
  }
  const top=wide&&!talk&&!film?1350:wide?1300:1340;
  if(talk&&!p.ending)head(top-36,p.point,40,'color:'+accent);
  const rows=split(p.text);
  const base=top+(talk&&!p.ending?113:62)-(rows.length-1)*40;
  const labels=rows.map((line,i)=>head(base+i*80,line,p.ending?68:60,(talk?'':shadow)+(p.ending?serif:'')));
  if(p.ending){
   const tag=box(stage,'left:50%;transform:translateX(-50%);top:'+(base+rows.length*80+32)+'px;color:'+(talk?'#fff':'#202820')+';background:'+accent+';font-size:36px;padding:12px 30px 16px;border-radius:40px;','▶　長片 '+p.stamp+(talk?' 接著聽':' 接著看'));
  }
  const bars=[];
  for(let i=0;i<p.total;i++){
    const step=836/p.total;
    const seg=box(stage,'left:'+(100+step*i)+'px;top:1610px;width:'+(step-9)+'px;height:8px;border-radius:8px;background:'+(i<p.part?accent:talk?'#c2cedc':'#ffffff4a'));
    bars.push(seg);
  }
  return {labels,text:p.title+p.sub+p.point+p.text+'長片接著看聽',stage};
 },
 ready(s){return Promise.all(['Noto Sans TC','Noto Serif TC'].map(f=>document.fonts.load('900 64px "'+f+'"',s.text)))},
 draw({local,dur,params:p},s){
  const a=clamp(local/Math.min(.17,dur*.2)),k=1-(1-a)**3;
  for(const label of s.labels){label.style.opacity=String(.44+.56*k);label.style.transform='translateY('+10*(1-k)+'px)'}
  s.stage.style.opacity=p.ending?String(clamp((dur-local)/.22)):'1';
 }
}];
