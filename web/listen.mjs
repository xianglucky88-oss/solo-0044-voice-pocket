import { $, el, metrics } from './dom.mjs';

const status = $('status');
function note(message, error = false) {
  status.value = message;
  status.dataset.error = String(error);
}

function timeText(ms) {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${m}:${s}` : `${m}:${s}`;
}

const id = location.pathname.split('/').filter(Boolean).at(-1);
try {
  const response = await fetch(`/api/sessions/${id}/summary`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error ?? `试听入口不可用 (${response.status})`);
  }
  const record = await response.json();
  $('session-name').textContent = record.document.id;
  const stage = $('stage');
  stage.replaceChildren();

  const audio = el('audio');
  audio.src = record.asset;
  audio.controls = true;
  audio.preload = 'metadata';
  audio.setAttribute('aria-label', '展陈校样试听');
  const bar = el('div', undefined, 'transport audio-line');
  bar.append(audio);

  const jumps = el('div', undefined, 'jump-row');
  for (const point of [0, 60_000, 600_000, Math.max(0, record.document.duration - 30_000)]) {
    const button = el('button', timeText(point));
    button.type = 'button';
    button.onclick = () => { audio.currentTime = point / 1000; audio.play(); };
    jumps.append(button);
  }

  const db = amplitude => amplitude > 0 ? `${(20 * Math.log10(amplitude)).toFixed(1)} dBFS` : '−∞ dBFS';
  const panel = metrics([
    ['时长', timeText(record.summary.duration)],
    ['采样率', `${record.summary.rate} Hz`],
    ['触发窗口', `${record.summary.activeWindows} × 10 ms`],
    ['左峰值', db(record.summary.leftPeak)],
    ['右峰值', db(record.summary.rightPeak)],
    ['超幅帧', record.summary.clips],
  ]);

  const hint = el('p', '试听入口对应当次提交；本页关闭或服务重启后入口失效，不影响已冻结的短稿版本。', 'muted');
  stage.append(jumps, bar, panel, hint);
  note('试听已就绪 · 可直接拖动或点击跳转');
} catch (error) {
  note(error.message, true);
}
