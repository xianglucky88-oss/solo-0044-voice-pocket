import { el } from './dom.mjs';

export function waveform(summary,audio) {
  const canvas=el('canvas',undefined,'waveform');canvas.width=910;canvas.height=348;
  canvas.setAttribute('aria-label','混音波形及背景压低包络');
  const ctx=canvas.getContext('2d'),{width:w,height:h}=canvas;
  const {overview,duration}=summary, content=w-75;
  function draw(){
    ctx.fillStyle='#1a1c21';ctx.fillRect(0,0,w,h);
    ctx.font='12px monospace';ctx.fillStyle='#d8c9cc';ctx.fillText('MIX',12,94);ctx.fillText('BED',12,237);
    ctx.strokeStyle='#3c3a44';ctx.lineWidth=1;
    for(let i=0;i<=8;i++){
      const x=48+i*content/8;
      ctx.beginPath();ctx.moveTo(x,30);ctx.lineTo(x,301);ctx.stroke();
      ctx.fillText((duration*i/8000).toFixed(2)+'s',x-12,326);
    }
    for(const y of [116,204,273]){ctx.beginPath();ctx.moveTo(48,y);ctx.lineTo(48+content,y);ctx.stroke();}
    ctx.strokeStyle='#e9a29c';ctx.lineWidth=2;
    overview.forEach(([high,low],i)=>{
      const x=48+(i+.5)*content/overview.length;
      ctx.beginPath();ctx.moveTo(x,116-Math.min(1,high)*75);ctx.lineTo(x,116-Math.max(-1,low)*75);ctx.stroke();
    });
    ctx.strokeStyle='#a7c7bc';ctx.beginPath();
    overview.forEach(([, ,bed],i)=>ctx[i?'lineTo':'moveTo'](48+i*content/(overview.length-1),204+(1-bed)*69));ctx.stroke();
    const cursor=48+Math.min(1,audio.currentTime*1000/duration)*content;
    ctx.strokeStyle='#f9e4b5';ctx.beginPath();ctx.moveTo(cursor,30);ctx.lineTo(cursor,301);ctx.stroke();
  }
  audio.addEventListener('timeupdate',draw);audio.addEventListener('seeked',draw);
  canvas.addEventListener('pointerdown',event=>{
    const bounds=canvas.getBoundingClientRect();
    const fraction=((event.clientX-bounds.left)/bounds.width*w-48)/content;
    if(Number.isFinite(audio.duration)) audio.currentTime=Math.max(0,Math.min(audio.duration,fraction*duration/1000));
  });
  draw();return canvas;
}
