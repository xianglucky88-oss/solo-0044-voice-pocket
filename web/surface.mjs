import { checklist, el, metrics } from './dom.mjs';
import { waveform } from './waveform.mjs';
export { mountImport } from './wave-import.mjs';

export const fields = [['触发阈值 (dB)', 'duck.threshold', 'number', [-60, -6, 1]], ['压低幅度 (dB)', 'duck.depth', 'number', [0, 36, 1]],
  ['起压 (ms)', 'duck.attack', 'number', [0, 500, 1]], ['回升 (ms)', 'duck.release', 'number', [0, 1000, 1]],
  ['采样率 (Hz)', 'rate', 'select', [[16000, '16000'], [24000, '24000'], [48000, '48000']]]];

const db = amplitude => amplitude > 0 ? `${(20 * Math.log10(amplitude)).toFixed(1)} dBFS` : '−∞ dBFS';

export function present({ stage, inspect, summary, document, url }) {
  const audio = el('audio'); audio.src = url; audio.controls = true; audio.preload = 'metadata'; audio.setAttribute('aria-label', '混音试听');
  const bar = el('div', undefined, 'transport audio-line'); bar.append(audio);
  stage.append(waveform(summary, audio), bar, metrics([['左峰值', db(summary.leftPeak)], ['右峰值', db(summary.rightPeak)], ['超幅帧', summary.clips]]));
  inspect.append(el('h4', '片段与电平'), checklist([
    ...document.tracks.map(track => `${track.id} · ${track.bus === 'voice' ? '对白' : '底声'} · ${track.start}–${track.start + track.length} ms`),
    `触发窗口：${summary.activeWindows} × 10 ms`, `${summary.rate} Hz · ${summary.frames.toLocaleString()} 帧`,
    ...(summary.clips ? ['输出 WAV 已将超幅样本裁剪至 PCM 边界'] : []),
  ]));
  return () => { audio.pause(); audio.removeAttribute('src'); audio.load(); };
}

// 长稿：音频元素直接指向服务端试听入口，依靠 Range 任意前后跳，不先下载整稿。
export function presentSession({ stage, inspect, session, metadata }) {
  const { summary, document } = session;
  const audio = el('audio');
  audio.src = session.asset;
  audio.controls = true;
  audio.preload = 'metadata';
  audio.setAttribute('aria-label', '长稿试听');
  const bar = el('div', undefined, 'transport audio-line');
  bar.append(audio);

  const link = el('input');
  link.type = 'text';
  link.readOnly = true;
  link.value = `${location.origin}${session.listen}`;
  link.setAttribute('aria-label', '接手试听链接');
  const copy = el('button', '复制试听链接');
  copy.type = 'button';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(link.value); copy.textContent = '已复制'; }
    catch { link.select(); }
  };
  const linkRow = el('div', undefined, 'session-link');
  linkRow.append(link, copy);

  const budget = session.budget?.render;
  stage.append(waveform(summary, audio), linkRow, bar, metrics([
    ['时长 (ms)', summary.duration.toLocaleString()],
    ['左峰值', db(summary.leftPeak)],
    ['右峰值', db(summary.rightPeak)],
    ['超幅帧', summary.clips],
    ...(budget ? [['生成期峰值音频内存', `${budget.peak.toLocaleString()} / ${budget.limit.toLocaleString()} 字节`]] : []),
  ]));
  inspect.append(el('h4', '长稿片段与电平'), checklist([
    ...document.tracks.map(track => `${track.id} · ${track.bus === 'voice' ? '对白' : '底声'} · ${track.start}–${track.start + track.length} ms`),
    `触发窗口：${summary.activeWindows} × 10 ms`, `${summary.rate} Hz · ${summary.frames.toLocaleString()} 帧`,
    '试听入口仅本次服务运行期间有效，改稿不会覆盖该入口',
  ]));
  return () => { audio.pause(); audio.removeAttribute('src'); audio.load(); };
}
