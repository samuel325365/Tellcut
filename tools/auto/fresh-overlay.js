// The layout is measured in 1080x1920 design units, then scaled with the player.
// No time-based DOM animation: scrubbing, checks and batch exports use the same frame.
const el = (root, css, text) => {
  const node = document.createElement('div');
  node.style.cssText = 'position:absolute;white-space:nowrap;line-height:1.22;' + css;
  if (text) node.textContent = text;
  root.appendChild(node);
  return node;
};
const num = n => String(n).padStart(2, '0');
const clamp = n => Math.min(1, Math.max(0, n));

export default [{
  type: 'fx.autoStory', kind: 'overlay', label: '自動剪輯｜章節',
  doc: '在原始畫面上方或下方顯示題字、章節和結尾，支援雜誌、旅行手札與觀景窗。',
  params: [
    { key: 'look', type: 'enum', label: '樣式', options: ['editorial', 'diary', 'film'], default: 'diary' },
    { key: 'role', type: 'enum', label: '段落', options: ['title', 'line', 'end'], default: 'line' },
    { key: 'text', type: 'string', label: '文字', default: '下一站' },
    { key: 'part', type: 'number', label: '章節', min: 1, max: 99, step: 1, default: 1 },
    { key: 'total', type: 'number', label: '章節總數', min: 1, max: 99, step: 1, default: 8 },
    { key: 'directed', type: 'bool', label: '敘事剪輯', default: false },
    { key: 'anchor', type: 'number', label: '文字中心高度（0 自動）', min: 0, max: 1600, step: 1, default: 0 },
    { key: 'top', type: 'bool', label: '放在上方', default: false },
  ],
  build({ root, W, H, params: p }) {
    const stage = el(root, 'left:0;top:0;width:1080px;height:1920px;transform-origin:0 0;transform:scale(' +
      (W / 1080) + ',' + (H / 1920) + ');font-family:"Noto Sans TC",sans-serif;font-weight:900;');
    const diary = p.look === 'diary', film = p.look === 'film';
    const top = p.top, line = p.role === 'line', end = p.role === 'end';
    const text = p.text || '';
    const size = Math.min(line ? 75 : 96, Math.floor((diary ? 795 : 850) / Math.max(1, Array.from(text).length)));
    const label = end ? 'FULL STORY' : line ? num(p.part) + '  /  ' + num(p.total) : '01';
    const title = el(stage, 'width:100%;left:0;top:' + (p.anchor || (top ? 355 : 1330)) + 'px;');
    let fill, light;
    if (p.directed) {
      const accent=diary?'#ffce79':film?'#f8dc57':'#ff805d';
      const ink=diary?'#2b2117':'#12191d';
      const font=diary?'"Noto Serif TC",serif':'"Noto Sans TC",sans-serif';
      const px=Math.min(line?65:90,Math.floor(745/Math.max(1,Array.from(text).length)));
      const wrap=el(title,'left:48%;transform:translate(-50%,-50%);width:max-content;');
      if(line) {
        // Let the scene carry the story between the title and the open ending.
        el(wrap,'width:1280px;left:50%;top:50%;height:420px;transform:translate(-50%,-50%);background:radial-gradient(ellipse,#08090a91,transparent 68%);');
        el(wrap,'position:relative;font-family:'+font+';font-size:'+px+'px;color:white;text-shadow:0 2px 5px #000,0 3px 14px #000a;',text);
        fill=el(wrap,'bottom:-16px;left:0;width:60px;height:6px;background:'+accent+';transform-origin:0 50%;');
      } else if(diary) {
        el(wrap,'inset:-23px -35px;transform:rotate(-1.2deg);background:#fff8e9;box-shadow:1px 7px 21px #2e190c4d;');
        el(wrap,'position:relative;font-family:'+font+';font-size:'+px+'px;color:'+ink+';',text);
        fill=el(wrap,'height:8px;bottom:-10px;left:0;width:100%;background:#c2542c;transform-origin:0 50%;');
      } else {
        el(wrap,'inset:-20px -30px;background:'+ink+'ed;');
        el(wrap,'position:relative;font-size:'+px+'px;color:'+(end?accent:'white')+';',text);
        fill=el(wrap,'height:9px;left:-30px;bottom:-20px;width:100%;background:'+accent+';transform-origin:0 50%;');
      }
    } else if (diary) {
      // Punched paper edge, a two-colour route trace and the current stop.
      const slip = el(title, 'left:48%;top:0;transform:translate(-50%,-50%) rotate(-2deg);position:relative;width:max-content;' +
        'padding:28px 41px 33px 52px;background:#fff8e7;color:#223e37;box-shadow:2px 9px 20px #281c3155;');
      el(slip, 'top:0;bottom:0;left:12px;width:21px;background:radial-gradient(circle,#c6bea6 6px,transparent 7px) 0 0/21px 28px;');
      el(slip, 'position:relative;font-family:"Noto Serif TC",serif;font-size:' + size + 'px;', text);
      el(slip, 'left:48px;top:-40px;font:700 30px/1.4 monospace;padding:0 20px;background:#ba4228;color:#fff8e7;',
        end ? 'FULL STORY' : 'POSTCARD ' + num(p.part));
      const trace = el(slip, 'width:168px;bottom:16px;right:41px;height:3px;background:#dbc9ab;');
      fill = el(trace, 'left:0;top:0;width:100%;height:100%;background:#ba4228;transform-origin:0 50%;');
      for (let k = 1; k <= p.total; k++) el(trace, 'top:-4px;left:' + (k / p.total * 100) +
        '%;height:11px;width:11px;border-radius:100%;background:' + (k <= p.part ? '#ba4228' : '#dbc9ab'));
    } else if (film) {
      const frame = el(stage, 'inset:206px 78px 342px;color:#fff;filter:drop-shadow(0 2px 4px #0009);');
      for (const x of ['left', 'right']) for (const y of ['top', 'bottom'])
        el(frame, x + ':0;' + y + ':0;width:54px;height:54px;border-' + x + ':4px solid;border-' + y + ':4px solid;');
      light = el(frame, 'top:30px;left:34px;background:#ff4e42;width:24px;height:24px;border-radius:50%;');
      el(frame, 'top:22px;left:76px;font:700 30px/1.3 monospace;letter-spacing:2px;', 'REC');
      el(frame, 'top:22px;right:34px;font:700 30px/1.3 monospace;', end ? label : 'TAKE  ' + num(p.part));
      el(title, 'left:48%;transform:translate(-50%,-50%);background:#171711d9;padding:11px 26px 16px;' +
        'font-size:' + size + 'px;color:#ffea78;', text);
    } else {
      el(title, 'width:100%;height:740px;top:-380px;background:linear-gradient(transparent,#101012aa,transparent);');
      el(title, 'left:78px;top:-125px;background:#ff532a;padding:8px 17px;color:white;font:700 32px/1 monospace;letter-spacing:3px;',
        end ? label : 'VOL. ' + num(p.part));
      el(title, 'left:78px;top:-50px;color:#fff;font-size:' + size + 'px;letter-spacing:-.025em;text-shadow:0 3px 14px #1116;', text);
      const rule = el(title, 'left:78px;top:86px;width:836px;height:5px;background:#ffffff73');
      fill = el(rule, 'width:100%;height:100%;background:#fff;transform-origin:0 0;');
    }
    return { stage, title, fill, light, text };
  },
  ready(st) {
    return Promise.all(['Noto Sans TC', 'Noto Serif TC'].map(name => document.fonts.load('900 72px "' + name + '"', st.text || '0')));
  },
  draw({ local, dur, params: p }, st) {
    const t = clamp(local / dur), q = 1 - Math.pow(1 - clamp(local / .34), 3);
    st.stage.style.opacity = String(clamp(local / .14) * clamp((dur - local) / .22));
    st.title.style.transform = p.look === 'film' ? 'translateY(' + ((1 - q) * 46) + 'px)' :
      'translateX(' + ((q - 1) * (p.look === 'diary' ? 134 : 82)) + 'px)';
    if (p.directed && st.fill) st.fill.style.transform='scaleX('+q+')';
    else if (st.fill) st.fill.style.transform = 'scaleX(' + ((p.part - 1 + (p.look === 'diary' ? q : t)) / p.total) + ')';
    if (st.light) st.light.style.opacity = String(.55 + .45 * Math.cos(6.28 * local));
  },
}];
