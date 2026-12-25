const colors = ['#5bceac','#62a8ff','#ad93ff','#f2c66d','#f38a96','#68d5e7','#c1cbdd'];
const node = (tag,text,cls) => { const n=document.createElement(tag); if(text)n.textContent=text; if(cls)n.className=cls;return n; };
// 画布里的字也要跟官方那套字体（@font-face 已加载，render 前会 await document.fonts.ready）
const font = '"M PLUS 1p", "M PLUS 1p Symbols", "Microsoft YaHei", "PingFang SC", sans-serif';
// Transparent plots inherit the card surface. Read the same theme for the PNG.
function palette() {
  const style = getComputedStyle(document.body);
  const css = name => style.getPropertyValue('--' + name).trim();
  return {
    page: css('bg-soft'), card: getComputedStyle(document.querySelector('.analytics-chart') || document.body).backgroundColor,
    grid: css('border'), track: css('border-soft'), text: css('mm-navy'), value: css('mm-navy'),
    accent: css('accent'), success: css('ac'), rank: css('warn'), stroke: css('border'),
  };
}
function text(ctx, value, x, y, size=12, color, align='left') {
  ctx.font=`${size}px ${font}`; ctx.fillStyle=color || palette().text;
  ctx.textAlign=align; ctx.fillText(String(value),x,y);
}
function shorten(value,n=24) { return value.length>n ? value.slice(0,n-1)+'…' : value; }

export function chart(title, input, type='bar') {
  const box=node('section',null,'analytics-chart');box.append(node('h3',title));
  // Keep all rows available in the accessible detail list and in exports.
  const rows=input, total=rows.reduce((n,r)=>n+r.count,0), max=Math.max(1,...rows.map(r=>r.count));
  const height=type==='bar' ? Math.max(160,rows.length*29+30) : type==='donut' ? Math.max(250,rows.length*27+40) : 260;
  const canvas=node('canvas',null,'stat-canvas');canvas.width=1040;canvas.height=height*2;canvas.setAttribute('role','img');
  canvas.setAttribute('aria-label',`${title}。${rows.map(r=>`${r.label}：${r.count}`).join('；')}`);
  const ctx=canvas.getContext('2d');ctx.scale(2,2);const p=palette();
  if (!total) {text(ctx,'此范围暂无数据',260,height/2,15,p.value,'center');}
  else if (type==='donut') {
    let angle=-Math.PI/2;
    rows.forEach((r,i)=> {const end=angle+r.count/total*Math.PI*2;ctx.beginPath();ctx.arc(115,125,76,angle,end);ctx.strokeStyle=colors[i%colors.length];ctx.lineWidth=24;ctx.stroke();angle=end;
      ctx.fillStyle=colors[i%colors.length];ctx.fillRect(225,22+i*27,9,9);text(ctx,shorten(r.label,23),243,31+i*27,12,p.text);text(ctx,`${r.count} · ${(r.count/total*100).toFixed(1)}%`,505,31+i*27,11,p.value,'right');});
    text(ctx,total,115,127,30,p.value,'center');text(ctx,'次提交',115,151,12,p.value,'center');
  } else if(type==='line' || type==='columns') {
    const left=42,right=500,top=28,bottom=210,axisMax=Math.ceil(max/4)*4;
    for(let i=0;i<=4;i++){const y=bottom-(bottom-top)*i/4;ctx.strokeStyle=p.grid;ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(right,y);ctx.stroke();text(ctx,axisMax*i/4,left-8,y+4,10,p.value,'right');}
    const x=i=>left+(right-left)*(rows.length===1?0.5:i/(rows.length-1));
    const y=r=>bottom-r.count/axisMax*(bottom-top);
    if(type==='line') {
      ctx.beginPath();rows.forEach((r,i)=>i?ctx.lineTo(x(i),y(r)):ctx.moveTo(x(i),y(r)));ctx.strokeStyle=colors[0];ctx.lineWidth=2.5;ctx.stroke();
      ctx.lineTo(x(rows.length-1),bottom);ctx.lineTo(x(0),bottom);ctx.closePath();const g=ctx.createLinearGradient(0,top,0,bottom);g.addColorStop(0,'#5bceac55');g.addColorStop(1,'#5bceac00');ctx.fillStyle=g;ctx.fill();
      rows.forEach((r,i)=>{if(rows.length<=40){ctx.beginPath();ctx.arc(x(i),y(r),3,0,Math.PI*2);ctx.fillStyle=colors[0];ctx.fill();}});
    } else rows.forEach((r,i)=>{const w=(right-left)/rows.length;ctx.fillStyle=colors[1];ctx.fillRect(left+i*w+2,y(r),Math.max(1,w-4),bottom-y(r));});
    rows.forEach((r,i)=>{if(i===0||i===rows.length-1||i%Math.max(1,Math.ceil(rows.length/6))===0) text(ctx,r.label.length>7?r.label.slice(5):r.label,type==='line'?x(i):left+(i+.5)*(right-left)/rows.length,233,10,p.value,'center');});
    text(ctx,'提交次数',left,14,10,p.value);
  } else {
    rows.forEach((r,i)=>{const y=20+i*29; text(ctx,shorten(r.label,25),5,y+12,12,p.text);ctx.fillStyle=p.track;ctx.fillRect(195,y,250,12);ctx.fillStyle=r.color||colors[i%colors.length];ctx.fillRect(195,y,250*r.count/max,12);if(r.color){ctx.strokeStyle=p.stroke;ctx.lineWidth=1;ctx.strokeRect(195,y,250*r.count/max,12);}text(ctx,r.count,508,y+12,12,p.value,'right');});
  }
  const viewport=node('div',null,'stat-canvas-frame');viewport.append(canvas);box.append(viewport);
  const detail=node('details',null,'chart-values');detail.append(node('summary','查看完整数据'));
  const list=node('dl');for(const r of rows){list.append(node('dt',r.label),node('dd',`${r.count}${type==='donut'&&total?`（${(r.count/total*100).toFixed(1)}%）`:''}`));}detail.append(list);box.append(detail);
  if(type==='line'||type==='columns') canvas.addEventListener('mousemove',event=>{
    const x=(event.clientX-canvas.getBoundingClientRect().left)/canvas.getBoundingClientRect().width*520;
    const index=Math.max(0,Math.min(rows.length-1,Math.round((x-42)/458*(rows.length-1))));
    canvas.title=rows[index]?`${rows[index].label}：${rows[index].count} 次提交`:'';
  });
  return box;
}

function wrap(ctx, value, x, y, width, size=14) {
  ctx.font=`${size}px ${font}`;let line='';
  for(const char of value) {if(ctx.measureText(line+char).width>width){text(ctx,line,x,y,size);line='';y+=size+8;}line+=char;}
  text(ctx,line,x,y,size);return y+size+8;
}

/** Compose a local PNG from the same canvases shown on screen, without a CDN or upload. */
export async function saveStatisticsImage() {
  await document.fonts.ready;
  const graphs=[...document.querySelectorAll('#analytics .analytics-chart')];
  const width=1200,pad=40;
  const heights=graphs.map(box=> Math.ceil(box.querySelector('canvas').height/box.querySelector('canvas').width*(width-pad*2))+92);
  const todayCards=[...document.querySelectorAll('.today-card')];
  const cardHeight=150;
  const todayHeight=document.getElementById('todayHost') ? 135 + (todayCards.length * cardHeight || 52) : 0;
  const height=680+todayHeight+heights.reduce((a,b)=>a+b,0);
  // Keep browser canvas allocation below ~24 million pixels for large histories.
  const scale=Math.min(2,Math.sqrt(24000000/(width*height)),16000/height);
  const canvas=document.createElement('canvas');canvas.width=Math.floor(width*scale);canvas.height=Math.floor(height*scale);
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('浏览器无法创建图片');ctx.scale(scale,scale);
  const p=palette();
  ctx.fillStyle=p.page;ctx.fillRect(0,0,width,height);
  const panel=(top,h)=>{
    ctx.beginPath();
    ctx.roundRect(pad-12,top,width-pad*2+24,h,22);
    ctx.fillStyle=p.card;
    ctx.fill();
    ctx.strokeStyle=p.grid;
    ctx.lineWidth=1;
    ctx.stroke();
  };
  panel(148,280);
  text(ctx,'Algorithm DX / 练习数据',pad,58,30,p.accent);
  const user=document.getElementById('statsUser').selectedOptions[0].textContent;
  const platform=document.getElementById('statsPlatform').selectedOptions[0].textContent;
  text(ctx,`${user} · 下方统计平台：${platform}`,pad,91,15);
  const range=document.getElementById('analytics').dataset.range;
  wrap(ctx,range,pad,122,width-pad*2,14);
  text(ctx,'每日 AC 热力图 · 全部平台',pad,180,20,p.value);
  text(ctx,document.querySelector('#heatmapHost .analytics-chart')?.dataset.range||'',pad,210,14);
  const mode=document.querySelector('[aria-label="热力图统计口径"]');text(ctx,mode.selectedOptions[0].textContent,width-pad,210,14,p.text,'right');
  const cells=[...document.querySelectorAll('#heatmapHost .heat-grid > *')];
  const levels=[...document.querySelectorAll('#heatmapHost .heat-legend .heat-cell')].map(cell=>getComputedStyle(cell).backgroundColor);
  cells.forEach((cell,i)=>{if(!cell.classList.contains('heat-cell'))return;const date=cell.getAttribute('aria-label')?.slice(0,10);if(date?.endsWith('-01'))text(ctx,Number(date.slice(5,7))+'月',pad+Math.floor(i/7)*20,229,10);const level=Number([...cell.classList].find(c=>c.startsWith('level-'))?.slice(6)||0);ctx.fillStyle=levels[level];ctx.fillRect(pad+Math.floor(i/7)*20,235+i%7*20,16,16);});
  text(ctx,'少',pad,408,12);levels.forEach((color,i)=>{ctx.fillStyle=color;ctx.fillRect(pad+25+i*22,396,16,16);});text(ctx,'多',pad+143,408,12);
  const metrics=[...document.querySelectorAll('.analytics-metrics > div')];
  metrics.forEach((tile,i)=>{const x=pad+(i%3)*370,y=458+Math.floor(i/3)*75;text(ctx,tile.querySelector('span').textContent,x,y,13);text(ctx,tile.querySelector('strong').textContent,x,y+32,27,p.value);});
  let y=620;
  if (todayHeight) {
    text(ctx,'今日练习 / DAILY SESSION',pad,y+20,24,p.success);
    text(ctx,document.getElementById('todayHost').dataset.date,width-pad,y+20,16,p.value,'right');
    [...document.querySelectorAll('.today-metrics>div')].forEach((tile,i)=>{
      const x=pad+i*280;
      text(ctx,tile.querySelector('span').textContent,x,y+61,14,p.value);
      text(ctx,tile.querySelector('strong').textContent,x,y+94,23,p.value);
    });
    y += 135;
    if (!todayCards.length) {
      text(ctx,'今日暂无 AC 记录',pad,y+15,15,p.value);
      y += 52;
    }
    for (const card of todayCards) {
      panel(y-8,130);
      const stamp = [...card.querySelector('.today-stamp').children].map(n=>n.textContent).join(' ');
      text(ctx,stamp,pad+8,y+19,15,p.success);
      wrap(ctx,card.querySelector('h4').textContent,pad+155,y+19,800,18);
      text(ctx,[...card.querySelectorAll('.today-card-meta span')].map(n=>n.textContent).join(' · '),pad+8,y+63,14,p.value);
      const perf=[...card.querySelectorAll('.today-performance>div')].map(n=>n.textContent).join('   /   ');
      text(ctx,perf,pad+8,y+96,15,p.value);
      text(ctx,card.querySelector('.today-rank').textContent,width-pad-8,y+96,19,p.rank,'right');
      y += cardHeight;
    }
  }
  graphs.forEach((box,i)=>{
    panel(y-12,heights[i]-16);
    text(ctx,box.querySelector('h3').textContent,pad+8,y+20,21,p.value);
    const graph=box.querySelector('canvas');
    const h=graph.height/graph.width*(width-pad*2);
    ctx.drawImage(graph,pad,y+46,width-pad*2,h);
    y+=heights[i];
  });
  text(ctx,'Algorithm DX · '+new Date().toLocaleString('zh-CN'),pad,height-25,12);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw new Error('图片生成失败，请缩小统计范围后重试');
  const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`Algorithm-DX-${new Date().toISOString().slice(0,10)}.png`;document.body.append(link);link.click();link.remove();
  const preview=node('dialog',null,'image-export-preview');
  const heading=node('h3','统计图片已生成');
  const download=node('a','下载 PNG','btn btn-primary');download.href=url;download.download=link.download;
  const close=node('button','关闭预览','btn btn-ghost');close.type='button';close.addEventListener('click',()=>preview.close());
  const image=node('img');image.src=url;image.alt='当前范围的完整练习统计图片';
  const actions=node('div',null,'form-actions');actions.append(download,close);preview.append(heading,actions,image);document.body.append(preview);
  preview.addEventListener('close',()=>{preview.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);},{once:true});preview.showModal();

}
