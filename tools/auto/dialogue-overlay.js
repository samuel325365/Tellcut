const box=(parent,style,text='')=>{
  const node=document.createElement('div');
  node.style.cssText='position:absolute;white-space:nowrap;line-height:1.28;'+style;
  node.textContent=text;
  parent.appendChild(node);
  return node;
};
const blue='#244ac4';
const unit=t=>String(t).padStart(2,'0');
const label=(key,name)=>({key,label:name,type:'string',default:''});
const keys=['one','two','three','four'];
const size=(text,limit,width)=>Math.min(limit,Math.floor(width/Math.max(1,Array.from(text).length)));

export default [{
  type:'fx.dialogue',kind:'overlay',label:'對談留白',doc:'保留整段對話與原有畫面，第四段結束後顯示續聽時間。',
  params:[{key:'external',type:'bool',label:'分段使用個人積木',default:false},label('title','主標'),label('sub','副標'),...keys.map((k,i)=>label(k,'重點 '+(i+1))),
    label('wave','語音波形'),label('cues','語句起點'),label('cta','續聽提示'),label('atCode','長片時間'),{key:'until',type:'number',label:'對話結束秒數',min:0,max:3600,step:.001,default:90}],
  build({root,W,H,params:p}){
    const stage=box(root,'top:0;left:0;width:1080px;height:1920px;transform-origin:0 0;transform:scale('+
      W/1080+','+H/1920+');font:700 32px "Noto Sans TC",sans-serif;color:#172432;');
    const center='width:100%;text-align:center;';
    const code='font:700 29px/1.2 monospace;letter-spacing:2px;';
    [14,31,48,35,19].forEach((v,i)=>box(stage,'left:'+(68+12*i)+'px;top:'+(139-v/2)+'px;height:'+v+'px;width:7px;border-radius:9px;background:'+blue));
    box(stage,code+'top:122px;left:149px;','PODCAST');
    const part=box(stage,'top:117px;right:140px;font-size:31px;color:'+blue);
    box(stage,'top:190px;left:68px;right:68px;height:2px;background:#bbc3cf;');
    const font='font-family:"Noto Serif TC",serif;font-weight:900;';
    box(stage,center+font+'top:225px;font-size:'+size(p.title,76,815)+'px;',p.title);
    const stripe=box(stage,'top:405px;left:50%;height:22px;background:#ffce68;width:'+Math.min(800,Array.from(p.sub).length*80)+'px;transform-origin:0 0;');
    box(stage,center+font+'top:326px;color:'+blue+';font-size:'+size(p.sub,79,815)+'px;',p.sub);
    const line=box(stage,center+'top:1358px;font-size:64px;');
    if(p.external)line.style.display='none';
    const stamp=box(stage,center+'top:1445px;font-size:39px;color:'+blue,'從長片 '+p.atCode+' 接著聽');
    const peaks=p.wave?p.wave.split(',').slice(0,96).map(Number):[];
    const bars=peaks.map((v,i)=>{
      const h=Math.max(6,Math.min(70,v||6));
      return box(stage,'top:'+(1560-h/2)+'px;left:'+(108+9*i)+'px;width:5px;height:'+h+'px;border-radius:4px;background:#c9ced8;');
    });
    const cues=p.cues?p.cues.split(',').map(Number):keys.map((_,i)=>i*p.until/4);
    return {line,stamp,part,bars,stripe,cues,serif:p.title+p.sub,text:keys.map(k=>p[k]).join('')+p.cta+'從長片接著聽對談精選'};
  },
  ready(s){return Promise.all([document.fonts.load('900 76px "Noto Serif TC"',s.serif),document.fonts.load('700 64px "Noto Sans TC"',s.text)])},
  draw({local:t,dur,params:p},s){
    const end=t>=p.until, index=Math.max(0,Math.min(3,s.cues.filter(x=>x<=t).length-1));
    const text=end?p.cta:p[keys[index]];
    s.part.textContent=end?'續聽完整版':'對談精選';
    s.line.textContent=text;
    s.line.style.color=end?blue:'#172432';
    s.line.style.fontSize=size(text,62,810)+'px';
    const delta=t-(end?p.until:s.cues[index]);
    s.stripe.style.transform='translateX(-50%) scaleX('+Math.min(1,t/.48)+')';
    s.line.style.opacity=end?'1':String(Math.max(0,Math.min(1,delta/.24,(7-delta)/.5)));
    s.line.style.transform='translateY('+(Math.max(0,1-delta/.36)**3*18)+'px)';
    s.stamp.style.opacity=end?String(Math.min(1,delta/.28)):'0';
    s.bars.forEach((bar,i)=>{
      const at=t*96/p.until;
      bar.style.background=i<at?blue:'#c9ced8';
      bar.style.transform='scaleY('+(1+Math.max(0,1-Math.abs(i-at))*.4)+')';
    });

  }
}];
