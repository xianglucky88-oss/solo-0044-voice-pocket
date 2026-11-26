import { checklist, el, metrics } from './dom.mjs';
import { waveform } from './waveform.mjs';
export { mountImport } from './wave-import.mjs';
export { mountSpeakers } from './speakers.mjs';

export const fields=[['触发阈值 (dB)','duck.threshold','number',[-60,-6,1]],['压低幅度 (dB)','duck.depth','number',[0,36,1]],
  ['起压 (ms)','duck.attack','number',[0,500,1]],['回升 (ms)','duck.release','number',[0,1000,1]],
  ['采样率 (Hz)','rate','select',[[16000,'16000'],[24000,'24000'],[48000,'48000']]],
  ['抢话交接','handover.enabled','checkbox'],
  ['交接扣分','handover.penalty','number',[0,999,1]],['容许空窗','handover.maxGap','number',[0,999,1]]];

export function present({stage,inspect,summary,document,url}) {
  const audio=el('audio');audio.src=url;audio.controls=true;audio.preload='metadata';audio.setAttribute('aria-label','混音试听');
  const bar=el('div',undefined,'transport audio-line');bar.append(audio);
  const db=amplitude=>amplitude>0?`${(20*Math.log10(amplitude)).toFixed(1)} dBFS`:'−∞ dBFS';
  stage.append(waveform(summary,audio),bar,metrics([['左峰值',db(summary.leftPeak)],['右峰值',db(summary.rightPeak)],['超幅帧',summary.clips]]));
  inspect.append(el('h4','片段与电平'),checklist([
    ...document.tracks.map(track=>`${track.id} · ${track.bus==='voice'?'对白':'底声'}${track.speaker?` · ${track.speaker==='host'?'主持人':'嘉宾'}`:''} · ${track.start}–${track.start+track.length} ms`),
    `触发窗口：${summary.activeWindows} × 10 ms`,`${summary.rate} Hz · ${summary.frames.toLocaleString()} 帧`,
    ...(summary.handover?[`抢话总分 ${summary.handover.score} · 交接 ${summary.handover.switches} 次 · 弱尾 ${summary.handover.weakTails} 窗`]:[]),
    ...(summary.clips?['输出 WAV 已将超幅样本裁剪至 PCM 边界']:[]),
  ]));
  return ()=>{audio.pause();audio.removeAttribute('src');audio.load();};
}
