// Standalone, seekable overlay. The library installer binds one preset per copy.
const preset = /*catalog*/null;
const clamp=x=>Math.max(0,Math.min(1,x));
const box=(host,css,text='')=>{
  const el=document.createElement('div');
  el.style.cssText='position:absolute;white-space:nowrap;box-sizing:border-box;'+css;
  el.textContent=text;host.appendChild(el);return el;
};
const n=x=>String(x).padStart(2,'0');
export default [{
  type:'fx.b2'+preset.id,kind:'overlay',label:preset.name,doc:preset.desc,
  params:[
    {key:'text',type:'string',label:'題字',default:'後來怎麼了？'},
    {key:'resume',type:'string',label:'回長片時間',default:''},
    {key:'role',type:'enum',label:'段落',options:['title','line','end'],default:preset.role},
    {key:'look',type:'enum',label:'色系',options:['diary','film','editorial','dialogue'],default:preset.looks[0]},
    {key:'part',type:'number',label:'章節',min:1,max:99,step:1,default:1},
    {key:'total',type:'number',label:'總章數',min:1,max:99,step:1,default:6},
    {key:'anchor',type:'number',label:'中心高度',min:0,max:1760,step:1,default:0},
    {key:'top',type:'bool',label:'放在上方',default:false},
    {key:'directed',type:'bool',label:'敘事剪輯',default:true},
    {key:'pace',type:'number',label:'進場秒數',min:.12,max:.9,step:.01,default:.4}
  ],
  build({root,W,H,params:p}){
    const id=preset.id, talk=p.look==='dialogue', film=p.look==='film';
    const ink=talk?'#162850':film?'#111c22':'#243127';
    const accent=talk?'#244ac4':film?'#ffbc72':p.look==='editorial'?'#c8fa68':'#fede78';
    const paper=talk?'#f9f7ef':'#fff9e8';
    const stage=box(root,'width:1080px;height:1920px;left:0;top:0;transform-origin:0 0;transform:scale('+W/1080+','+H/1920+');font:900 60px/1.25 "Noto Sans TC",sans-serif;');
    const y=p.anchor||(p.top?355:1330),short=p.role==='title',end=p.role==='end';
    const center=box(stage,'left:512px;top:'+y+'px;');
    const row=box(center,'position:relative;width:max-content;transform:translate(-50%,-50%);color:'+paper+';');
    const tag=(css,text)=>box(row,'font:700 27px/1.15 "JetBrains Mono",monospace;letter-spacing:2px;'+css,text);
    const serial=n(p.part)+' / '+n(p.total);
    const clear='text-shadow:0 2px 5px #000d,0 5px 22px #000a;';
    const dark='background:rgba(13,22,28,.85);border-radius:5px;padding:14px 32px 18px;';
    const ivory='color:'+ink+';background:'+paper+';padding:14px 32px 18px;box-shadow:0 8px 28px #10141828;';
    const pen='color:'+ink+';';
    const w=id==='Search'||id==='Reply'||id==='Ticket'||id==='Next'?686:785;
    const fs=Math.min(short?94:end?62:65,Math.floor(w/Math.max(1,Array.from(p.text).length*1.025)));
    let line,mark,extra='',angle=0;
    const rule=(css)=>box(row,'left:0;bottom:0;transform-origin:left center;height:8px;background:'+accent+';'+css);
    switch(id){
      case 'Search':
        row.style.cssText+=ivory+'padding-left:112px;border-radius:85px;';
        box(row,'left:40px;top:50%;margin-top:-24px;width:40px;height:40px;border:6px solid;border-radius:50%;');
        box(row,'left:69px;top:50%;margin-top:15px;width:24px;height:6px;background:'+ink+';transform:rotate(48deg)');
        mark=box(row,'right:21px;top:22%;height:56%;width:4px;background:#197553;');break;
      case 'Cover':
        row.style.cssText+=ivory;angle=-1.8;
        line=rule('width:100%;height:14px;');extra='font-family:"Noto Serif TC",serif;';break;
      case 'Finder':
        row.style.cssText+=clear+'padding:12px 35px 18px;background:#0c171d85;';
        for(const corner of ['left:0;top:0;border-width:6px 0 0 6px','right:0;bottom:0;border-width:0 6px 6px 0'])
          box(row,'width:42px;height:42px;border:solid '+accent+';'+corner);
        break;
      case 'Lead':
        row.style.cssText+=dark+'padding-left:46px;';line=rule('left:16px;top:14%;width:8px;height:72%;');break;
      case 'Pin':
        row.style.cssText+=ivory+'padding-left:88px;border-radius:12px;';
        mark=box(row,'top:50%;left:32px;margin-top:-24px;width:36px;height:36px;background:#dc5634;border-radius:50% 50% 0;transform:rotate(45deg);');
        box(mark,'inset:10px;background:'+paper+';border-radius:50%;');break;
      case 'Slip':
        row.style.cssText+=ivory+'padding-top:24px;';angle=1.2;
        box(row,'left:38%;top:-14px;width:24%;height:34px;transform:rotate(-4deg);background:#e6c882db;');break;
      case 'Index':
        row.style.cssText+=dark+'padding-left:116px;';
        tag('top:50%;left:23px;transform:translateY(-50%);font-size:40px;color:'+accent,n(p.part));
        line=rule('width:100%;height:5px;');break;
      case 'Aside':
        row.style.cssText+=talk?pen:dark;
        extra='font-family:"Noto Serif TC",serif;';line=rule('left:8%;width:84%;height:7px;bottom:-6px;');break;
      case 'Reply':
        row.style.cssText+=(talk?'color:#fff;background:'+accent+';padding:12px 34px 15px;':ivory)+'border-radius:52px 52px 52px 4px;';break;
      case 'Focus':
        row.style.cssText+=dark+'border-left:9px solid '+accent+';';extra='font-family:"Noto Serif TC",serif;';break;
      case 'Marker':
        if(talk)row.style.cssText+=pen;else row.style.cssText+=ivory;
        line=rule('left:3%;width:94%;height:24%;bottom:12%;background:'+(talk?'#ffce68':accent));break;
      case 'Margin':
        row.style.cssText+=talk?pen:dark;
        tag('color:'+accent+';right:100%;margin-right:14px;top:50%;transform:translateY(-50%);',n(p.part));break;
      case 'Ribbon':
        row.style.cssText+=ivory+'background:'+accent+';border-radius:4px;';angle=-.8;break;
      case 'Ticket':
        row.style.cssText+=ivory+'padding-right:115px;';
        tag('right:0;top:10%;height:80%;width:90px;text-align:center;display:grid;align-items:center;border-left:3px dashed;font-size:46px;','▶');break;
      case 'Next':
        row.style.cssText+=(talk?pen:dark)+'padding-right:94px;';
        mark=tag('right:22px;top:50%;margin-top:-32px;font-size:53px;color:'+accent,'→');break;
      case 'Trace':
        row.style.cssText+=dark;line=rule('width:100%;height:5px;');mark=box(row,'bottom:-6px;left:0;height:17px;width:17px;border-radius:50%;background:'+accent);break;
      case 'Listen':
        row.style.cssText+=pen+'color:'+accent+';padding:0 15px;';line=rule('width:100%;bottom:-4px;height:6px;background:#eca63e;');break;
      case 'Post':
        row.style.cssText+=ivory+'border-bottom:11px solid '+accent+';';angle=1;
        tag('left:0;bottom:100%;background:'+ink+';color:'+paper+';padding:6px 14px;',serial);break;
    }
    const title=box(row,'position:relative;font-size:'+Math.max(18,fs)+'px;'+extra,p.text);
    if(end&&p.resume&&!talk){
      const chip=tag('top:calc(100% + 17px);left:50%;transform:translateX(-50%);padding:10px 25px 12px;border-radius:40px;background:'+accent+';color:'+ink+';font:900 34px/1.2 "Noto Sans TC",sans-serif;box-shadow:0 3px 15px #0003;','▶　長片 '+p.resume+' 接著看');
      chip.style.letterSpacing='1px';
    }
    return {stage,center,row,title,mark,line,angle,id,text:p.text,w};
  },
  async ready(s){
    await Promise.all(['Noto Sans TC','Noto Serif TC'].map(f=>document.fonts.load('900 72px "'+f+'"',s.text||'0')));
    if(s.title.offsetWidth>s.w)s.title.style.fontSize=(parseFloat(s.title.style.fontSize)*s.w/s.title.offsetWidth)+'px';
  },
  draw({local,dur,params:p},s){
    const u=clamp(local/Math.min(p.pace||.4,dur*.32)),q=1-(1-u)**3;
    s.stage.style.opacity=String(clamp((local+.04)/.14)*clamp((dur-local)/.2));
    const x=['Pin','Index','Ticket','Next','Lead'].includes(s.id)?-66:0;
    s.center.style.transform='translate('+x*(1-q)+'px,'+(x?0:26*(1-q))+'px) rotate('+s.angle+'deg) scale('+(1-(1-q)*(s.id==='Finder'?.13:.038))+')';
    if(s.line)s.line.style.transform='scaleX('+q+')';
    if(s.id==='Search'){
      s.title.style.clipPath='inset(0 '+100*(1-u)+'% 0 0)';
      s.mark.style.opacity=String(Math.cos(local*9)>.1?1:0);
    }
    if(s.id==='Trace')s.mark.style.left=97*clamp(local/dur)+'%';
    if(s.id==='Next')s.mark.style.transform='translateX('+Math.sin(local*4)*7+'px)';
    if(s.id==='Pin')s.mark.style.marginTop=(-24-18*(1-q))+'px';
  }
}];
