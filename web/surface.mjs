import { checklist, el, metrics } from './dom.mjs';
import { waveform } from './waveform.mjs';
export { mountImport } from './wave-import.mjs';

export const fields=[['触发阈值 (dB)','duck.threshold','number',[-60,-6,1]],['压低幅度 (dB)','duck.depth','number',[0,36,1]],
  ['起压 (ms)','duck.attack','number',[0,500,1]],['回升 (ms)','duck.release','number',[0,1000,1]],
  ['采样率 (Hz)','rate','select',[[16000,'16000'],[24000,'24000'],[48000,'48000']]]];

function loopPanel(document, audition) {
  const box=el('section',undefined,'loop-audition');
  box.setAttribute('aria-label','选区循环试听');
  const head=el('h4','对白入场循环试听');
  const row=el('div',undefined,'loop-inputs');

  const startLabel=el('label','循环起点 (ms)');
  startLabel.htmlFor='loop-start';
  const start=el('input');
  start.id='loop-start'; start.name='loop-start'; start.type='number';
  start.dataset.testid='loop-start'; start.setAttribute('data-loop-start','');
  start.min='0'; start.max=String(document.duration); start.step='1'; start.value='0';
  start.title='循环起点，整毫秒';
  start.setAttribute('aria-label','循环起点');
  startLabel.append(start);

  const endLabel=el('label','循环止点 (ms)');
  endLabel.htmlFor='loop-end';
  const end=el('input');
  end.id='loop-end'; end.name='loop-end'; end.type='number';
  end.dataset.testid='loop-end'; end.setAttribute('data-loop-end','');
  end.min='10'; end.max=String(document.duration); end.step='1';
  end.value=String(Math.min(100,document.duration));
  end.title='循环止点，整毫秒；选区至少十毫秒';
  end.setAttribute('aria-label','循环止点');
  endLabel.append(end);

  const button=el('button','循环试听','loop-button accent');
  button.id='loop-audition'; button.type='button';
  button.title='按整毫秒选区循环试听';
  button.dataset.testid='loop-audition'; button.setAttribute('data-loop-audition','');
  button.disabled=typeof audition!=='function';
  const status=el('p','整毫秒起止，至少 10 ms；含首不含尾，不补静音、不在接点淡化。','muted loop-status');
  status.id='loop-status'; status.setAttribute('role','status');

  let audio,url,busy=false;
  async function play() {
    if (busy || typeof audition!=='function') return;
    const startMs=Number(start.value), endMs=Number(end.value);
    if(!Number.isInteger(startMs)||!Number.isInteger(endMs)||startMs<0||endMs<=startMs||endMs-startMs<10) {
      status.dataset.error='true';
      status.textContent='请选择整毫秒起止，且选区至少为 10 ms。';
      return;
    }
    busy=true; button.disabled=true; status.dataset.error='false';
    status.textContent='正在合成闭合循环…';
    try {
      const blob=await audition(startMs,endMs);
      if(url) URL.revokeObjectURL(url);
      url=URL.createObjectURL(blob);
      if(!audio) {
        audio=el('audio');
        audio.id='loop-audio';
        audio.dataset.testid='loop-audio';
        audio.setAttribute('data-loop-audio','');
        audio.controls=true;
        audio.loop=true;
        audio.preload='auto';
        audio.setAttribute('aria-label','选区循环试听音频');
        box.append(audio);
      }
      audio.loop=true;
      audio.src=url;
      await audio.play().catch(()=>{ status.textContent='循环已生成，可按播放键反复试听。'; });
      if(audio.paused) status.textContent='循环已生成，可按播放键反复试听。';
      else status.textContent=`正在循环 ${startMs}–${endMs} ms（含首不含尾）`;
    } catch(error) {
      status.dataset.error='true';
      status.textContent=error.message || '循环试听生成失败';
    } finally {
      busy=false; button.disabled=false;
    }
  }
  button.addEventListener('click',play);
  start.addEventListener('keydown',event=>{ if(event.key==='Enter') play(); });
  end.addEventListener('keydown',event=>{ if(event.key==='Enter') play(); });

  row.append(startLabel,endLabel,button);
  box.append(head,row,status);
  return {
    node:box,
    dispose(){ audio?.pause(); if(url) URL.revokeObjectURL(url); },
  };
}

export function present({stage,inspect,summary,document,url,audition}) {
  const audio=el('audio');audio.src=url;audio.controls=true;audio.preload='metadata';audio.setAttribute('aria-label','混音试听');
  const bar=el('div',undefined,'transport audio-line');bar.append(audio);
  const loop=loopPanel(document,audition);
  const db=amplitude=>amplitude>0?`${(20*Math.log10(amplitude)).toFixed(1)} dBFS`:'−∞ dBFS';
  stage.append(waveform(summary,audio),bar,loop.node,metrics([['左峰值',db(summary.leftPeak)],['右峰值',db(summary.rightPeak)],['超幅帧',summary.clips]]));
  inspect.append(el('h4','片段与电平'),checklist([
    ...document.tracks.map(track=>`${track.id} · ${track.bus==='voice'?'对白':'底声'} · ${track.start}–${track.start+track.length} ms`),
    `触发窗口：${summary.activeWindows} × 10 ms`,`${summary.rate} Hz · ${summary.frames.toLocaleString()} 帧`,
    ...(summary.clips?['输出 WAV 已将超幅样本裁剪至 PCM 边界']:[]),
  ]));
  return ()=>{
    loop.dispose();
    audio.pause();audio.removeAttribute('src');audio.load();
  };
}
