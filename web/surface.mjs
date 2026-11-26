import { checklist, el, metrics } from './dom.mjs';
import { waveform } from './waveform.mjs';
export { mountImport } from './wave-import.mjs';

export const fields=[['触发阈值 (dB)','duck.threshold','number',[-60,-6,1]],['压低幅度 (dB)','duck.depth','number',[0,36,1]],
  ['起压 (ms)','duck.attack','number',[0,500,1]],['回升 (ms)','duck.release','number',[0,1000,1]],
  ['采样率 (Hz)','rate','select',[[16000,'16000'],[24000,'24000'],[48000,'48000']]]];

export function present({stage,inspect,summary,document,url}) {
  const audio=el('audio');audio.src=url;audio.controls=true;audio.preload='metadata';audio.setAttribute('aria-label','混音试听');
  const bar=el('div',undefined,'transport audio-line');bar.append(audio);
  const db=amplitude=>amplitude>0?`${(20*Math.log10(amplitude)).toFixed(1)} dBFS`:'−∞ dBFS';
  stage.append(waveform(summary,audio),bar,metrics([['左峰值',db(summary.leftPeak)],['右峰值',db(summary.rightPeak)],['超幅帧',summary.clips]]));
  inspect.append(el('h4','片段与电平'),checklist([
    ...document.tracks.map(track=>`${track.id} · ${track.bus==='voice'?'对白':'底声'} · ${track.start}–${track.start+track.length} ms`),
    `触发窗口：${summary.activeWindows} × 10 ms`,`${summary.rate} Hz · ${summary.frames.toLocaleString()} 帧`,
    ...(summary.clips?['输出 WAV 已将超幅样本裁剪至 PCM 边界']:[]),
  ]));
  const fits=summary.alignments??[];
  if(fits.length) {
    const phrase=speed=>`${(speed*100).toFixed(3)}%`;
    inspect.append(el('h4','对白同步'),checklist(fits.map(fit=>
      `${fit.id} · 匀速 ${phrase(fit.speed)} · 源 ${fit.sourceStart.toFixed(1)}–${fit.sourceEnd.toFixed(1)} ms`+
      ` · 标记 ${fit.marks.map(mark=>`${mark.source}→${mark.program.toFixed(2)} ms`).join('，')}`)));
  }
  return ()=>{audio.pause();audio.removeAttribute('src');audio.load();};
}
