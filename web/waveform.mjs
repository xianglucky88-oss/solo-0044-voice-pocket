import { el } from './dom.mjs';
import {
  binFrameRange, columnStats, popEvents, inspectColumn, dragRangeToFrames,
  decodeSampleEvidence, columnAtFrame,
} from '../product/pop-events.mjs';

// 允许直接从视图模块导入纯定位/统计函数（检查与浏览器共用同一实现）。
export * from '../product/pop-events.mjs';

const W = 910;
const H = 330;
const PLOT_L = 58;
const PLOT_R = 18;
const BIN_PX = 6;
const PLOT_W = Math.floor((W - PLOT_L - PLOT_R) / BIN_PX) * BIN_PX; // 834
const PLOT_X1 = PLOT_L + PLOT_W;
const BINS = Math.floor(PLOT_W / BIN_PX); // 139

// 三条轨的纵向几何。
const L_LANE = { top: 24, zero: 66, half: 34 };
const R_LANE = { top: 112, zero: 154, half: 34 };
const BED_LANE = { top: 202, high: 210, low: 258 };
const AXIS_Y = 286;

const COLORS = {
  bg: '#1a1c21', grid: '#34373f', text: '#d8c9cc', muted: '#8f979e',
  left: '#8fc3e8', right: '#e7b86a', bed: '#a7c7bc',
  clip: '#ff6a5e', cursor: '#f9e4b5', select: 'rgba(249,228,181,.16)',
  event: 'rgba(241,167,160,.13)', eventLine: '#e9a29c', drag: 'rgba(216,201,204,.18)',
};

function decodeMask(base64, frames) {
  if (!base64) return new Uint8Array(frames);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function channelText(mask) {
  if (mask === 3) return '左、右声道（两路）';
  if (mask & 1) return '左声道';
  if (mask & 2) return '右声道';
  return '无';
}

function rangeText(start, end) {
  return start === end ? `第 ${start} 帧` : `第 ${start}–${end} 帧`;
}

export function waveform(summary, audio) {
  const frames = summary.frames;
  const rate = summary.rate;
  // 量化前证据：优先用摘要里的 Float32 base64；缺失时退回空数组（界面仍可显示越界定位）。
  let evidence = { left: null, right: null, gain: null };
  try {
    if (summary.samples) evidence = decodeSampleEvidence(summary.samples, summary.bedGain, frames);
  } catch { evidence = { left: null, right: null, gain: null }; }
  const { left, right, gain } = evidence;
  let mask = decodeMask(summary.clipMask, frames);
  // 兼容没有 clipMask、但带 leftClipFrames/rightClipFrames（或 clipFrames）的摘要。
  if (!summary.clipMask && (Array.isArray(summary.clipFrames) || Array.isArray(summary.leftClipFrames))) {
    mask = new Uint8Array(frames);
    if (Array.isArray(summary.leftClipFrames) || Array.isArray(summary.rightClipFrames)) {
      for (const f of summary.leftClipFrames ?? []) if (f >= 0 && f < frames) mask[f] |= 1;
      for (const f of summary.rightClipFrames ?? []) if (f >= 0 && f < frames) mask[f] |= 2;
    } else {
      for (const f of summary.clipFrames ?? []) if (f >= 0 && f < frames) mask[f] = 3;
    }
  }

  const canvas = el('canvas', undefined, 'waveform');
  canvas.width = W; canvas.height = H;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '左右声道量化前最小最大栏、底声最低增益；横向拖框放大，单击栏位定位爆音起点试听');
  const ctx = canvas.getContext('2d');

  const gapInput = el('input');
  gapInput.type = 'number'; gapInput.min = '0'; gapInput.step = '1'; gapInput.value = '1';
  gapInput.id = 'pop-gap'; gapInput.className = 'gap-input';
  gapInput.setAttribute('aria-label', '同一次爆音允许夹入的双声道均未超幅帧数');
  const resetButton = el('button', '全览 / 复位框选', 'wave-reset');
  resetButton.type = 'button';
  const gapLabel = Object.assign(el('label', '爆音合并间隔（帧）'), { htmlFor: gapInput.id });
  const toolbar = el('div', undefined, 'wave-toolbar');
  toolbar.append(
    gapLabel,
    gapInput,
    el('span', '双声道均未超幅的夹音上限，0 表示不合并', 'wave-hint'),
    resetButton,
  );

  const readout = el('div', undefined, 'wave-readout');
  readout.setAttribute('aria-live', 'polite');
  const hoverLine = el('div', '', 'wave-hover mono');
  const detail = el('div', undefined, 'wave-detail');
  detail.append(el('p', '横向拖框可放大；单击超幅栏从整次爆音的真正起点试听，单击无超幅非空栏从该栏首帧听。', 'muted'));
  readout.replaceChildren(hoverLine, detail);

  const panel = el('div', undefined, 'wave-panel');
  panel.append(toolbar, canvas, readout);

  const state = {
    viewStart: 0, viewEnd: frames, gap: 1,
    selected: null, hoverColumn: null,
    dragX0: null, dragX1: null, dragging: false,
    cols: null, events: null,
  };

  function events() {
    if (!state.events || state.events.gap !== state.gap) {
      const list = popEvents(mask, { gap: state.gap });
      state.events = { gap: state.gap, list };
    }
    return state.events.list;
  }

  function columns() {
    // 视图或栏数变化才重算；每次重算扫描当前视图全部帧（O(帧数)）。
    if (state.cols && state.cols.start === state.viewStart && state.cols.end === state.viewEnd) return state.cols.list;
    const list = [];
    for (let c = 0; c < BINS; c++) {
      const range = binFrameRange(c, BINS, state.viewStart, state.viewEnd);
      const stats = columnStats(left, right, gain, range.from, range.to);
      let binMask = 0;
      let first = null;
      for (let i = range.from; i < range.to; i++) {
        const m = mask[i] ?? 0;
        binMask |= m;
        if (first === null && m !== 0) first = { frame: i, mask: m };
      }
      list.push({ index: c, ...range, ...stats, binMask, first });
    }
    state.cols = { start: state.viewStart, end: state.viewEnd, list };
    return list;
  }

  function xForFrame(frame) {
    return PLOT_L + ((frame - state.viewStart) / (state.viewEnd - state.viewStart)) * PLOT_W;
  }
  function frameForClientX(clientX) {
    const bounds = canvas.getBoundingClientRect();
    const x = ((clientX - bounds.left) / bounds.width) * W;
    return { x, frame: state.viewStart + ((x - PLOT_L) / PLOT_W) * (state.viewEnd - state.viewStart) };
  }
  function columnFromX(x) {
    if (x < PLOT_L || x > PLOT_X1) return null;
    return Math.min(BINS - 1, Math.max(0, Math.floor(((x - PLOT_L) / PLOT_W) * BINS)));
  }

  function drawLane(channel, lane, color) {
    ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(PLOT_L, lane.zero + 0.5); ctx.lineTo(PLOT_X1, lane.zero + 0.5); ctx.stroke();
    const toY = v => lane.zero - Math.max(-1.15, Math.min(1.15, v)) * lane.half;
    for (const col of columns()) {
      if (col.empty) continue; // 空栏不借值：什么都不画。
      const cx = PLOT_L + col.index * BIN_PX + BIN_PX / 2;
      const min = channel === 'left' ? col.leftMin : col.rightMin;
      const max = channel === 'left' ? col.leftMax : col.rightMax;
      if (min === null || max === null) continue;
      const over = channel === 'left' ? (col.binMask & 1) : (col.binMask & 2);
      ctx.strokeStyle = over ? COLORS.clip : color;
      ctx.lineWidth = BIN_PX - 2;
      ctx.beginPath();
      ctx.moveTo(cx, toY(max));
      ctx.lineTo(cx, toY(min));
      ctx.stroke();
    }
  }

  function drawBed() {
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath(); ctx.moveTo(PLOT_L, BED_LANE.low + 0.5); ctx.lineTo(PLOT_X1, BED_LANE.low + 0.5); ctx.stroke();
    ctx.strokeStyle = COLORS.bed; ctx.lineWidth = 1.6; ctx.beginPath();
    let started = false;
    for (const col of columns()) {
      if (col.empty || col.bedMin === null) continue;
      const x = PLOT_L + col.index * BIN_PX;
      const y = BED_LANE.low - Math.max(0, Math.min(1, col.bedMin)) * (BED_LANE.low - BED_LANE.high);
      // 每栏用最低增益画成横向台阶/竖段，空栏处抬笔，不借值连线。
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
      ctx.lineTo(x + BIN_PX, y);
    }
    ctx.stroke();
  }

  function drawEventSpan(event) {
    if (!event) return;
    const x0 = xForFrame(event.start);
    const x1 = xForFrame(event.end + 1);
    const left = Math.max(PLOT_L, x0);
    const right = Math.min(PLOT_X1, x1);
    if (right > PLOT_L && left < PLOT_X1) {
      ctx.fillStyle = COLORS.event;
      ctx.fillRect(left, L_LANE.top - 6, Math.max(2, right - left), (BED_LANE.low - L_LANE.top) + 10);
      ctx.strokeStyle = COLORS.eventLine; ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, L_LANE.top - 5.5, Math.max(2, right - left) - 1, (BED_LANE.low - L_LANE.top) + 9);
    }
    // 真正起点在画面外时，在左缘给出提示标记。
    if (event.start < state.viewStart) {
      ctx.fillStyle = COLORS.eventLine;
      ctx.beginPath();
      ctx.moveTo(PLOT_L + 2, L_LANE.zero - 6);
      ctx.lineTo(PLOT_L + 10, L_LANE.zero);
      ctx.lineTo(PLOT_L + 2, L_LANE.zero + 6);
      ctx.closePath(); ctx.fill();
      const label = `◂ 事件真正起点 ${event.start} 在画面外`;
      ctx.font = '11px ui-monospace, monospace';
      const tw = ctx.measureText?.(label)?.width ?? 220;
      ctx.fillStyle = 'rgba(20,22,25,.82)';
      ctx.fillRect(PLOT_L + 12, L_LANE.zero - 10, tw + 10, 17);
      ctx.fillStyle = COLORS.text;
      ctx.fillText(label, PLOT_L + 17, L_LANE.zero + 3);
    }
  }

  function draw() {
    ctx.fillStyle = COLORS.bg; ctx.fillRect(0, 0, W, H);
    ctx.font = '12px monospace'; ctx.fillStyle = COLORS.text;
    ctx.fillText('左 L · 量化前 min/max', 10, L_LANE.top + 8);
    ctx.fillText('右 R · 量化前 min/max', 10, R_LANE.top + 8);
    ctx.fillText('底声最低增益', 10, BED_LANE.high - 8);

    // 时间网格（当前视图）。
    ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1; ctx.fillStyle = COLORS.muted; ctx.font = '11px monospace';
    const ticks = 8;
    for (let i = 0; i <= ticks; i++) {
      const frame = state.viewStart + (i / ticks) * (state.viewEnd - state.viewStart);
      const x = PLOT_L + (i / ticks) * PLOT_W;
      ctx.beginPath(); ctx.moveTo(x, L_LANE.top - 8); ctx.lineTo(x, BED_LANE.low + 6); ctx.stroke();
      const seconds = frame / rate;
      ctx.fillText(`${seconds.toFixed(3)}s`, x - 16, AXIS_Y);
      if (state.viewEnd - state.viewStart <= 40) ctx.fillText(`#${Math.round(frame)}`, x - 14, AXIS_Y + 15);
    }

    const selectedEvent = state.selected?.event ?? null;
    drawEventSpan(selectedEvent);

    drawLane('left', L_LANE, COLORS.left);
    drawLane('right', R_LANE, COLORS.right);
    drawBed();

    // 超幅栏顶部红点标记。
    for (const col of columns()) {
      if (!col.binMask) continue;
      const cx = PLOT_L + col.index * BIN_PX + BIN_PX / 2;
      ctx.fillStyle = COLORS.clip;
      ctx.beginPath(); ctx.arc(cx, 12, 2.4, 0, Math.PI * 2); ctx.fill();
    }

    // 选中栏高亮。
    if (state.selected && Number.isInteger(state.selected.column)) {
      const x = PLOT_L + state.selected.column * BIN_PX;
      ctx.fillStyle = COLORS.select;
      ctx.fillRect(x, L_LANE.top - 8, BIN_PX, BED_LANE.low - L_LANE.top + 14);
      ctx.strokeStyle = COLORS.cursor; ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, L_LANE.top - 7.5, BIN_PX - 1, BED_LANE.low - L_LANE.top + 13);
    }
    if (state.hoverColumn != null && state.hoverColumn !== state.selected?.column) {
      const x = PLOT_L + state.hoverColumn * BIN_PX;
      ctx.fillStyle = 'rgba(255,255,255,.06)';
      ctx.fillRect(x, L_LANE.top - 8, BIN_PX, BED_LANE.low - L_LANE.top + 14);
    }

    // 框选矩形。
    if (state.dragging && state.dragX0 != null && state.dragX1 != null) {
      const x0 = Math.min(state.dragX0, state.dragX1), x1 = Math.max(state.dragX0, state.dragX1);
      ctx.fillStyle = COLORS.drag; ctx.fillRect(x0, L_LANE.top - 10, x1 - x0, BED_LANE.low - L_LANE.top + 18);
      ctx.strokeStyle = COLORS.text; ctx.setLineDash([4, 3]);
      ctx.strokeRect(x0 + 0.5, L_LANE.top - 9.5, x1 - x0 - 1, BED_LANE.low - L_LANE.top + 17);
      ctx.setLineDash([]);
    }

    // 播放头。
    if (Number.isFinite(audio.currentTime)) {
      const frame = audio.currentTime * rate;
      if (frame >= state.viewStart && frame <= state.viewEnd) {
        const x = xForFrame(frame);
        ctx.strokeStyle = COLORS.cursor; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(x, L_LANE.top - 10); ctx.lineTo(x, BED_LANE.low + 8); ctx.stroke();
      }
    }
  }

  function fmt(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    // 6 位小数：让正界 32767/32768≈0.999969 与 1.000000 可区分。
    return (Math.round(v * 1e6) / 1e6).toFixed(6);
  }

  function statsLine(info) {
    return `左 min ${fmt(info.leftMin)} / max ${fmt(info.leftMax)}　右 min ${fmt(info.rightMin)} / max ${fmt(info.rightMax)}　底声最低增益 ${fmt(info.bedMin)}`;
  }

  function renderReadout(info) {
    detail.replaceChildren();
    panel.dataset.viewStart = String(state.viewStart);
    panel.dataset.viewEnd = String(state.viewEnd);
    panel.dataset.gap = String(state.gap);
    if (!info) {
      detail.append(el('p', '横向拖框可放大；单击超幅栏从整次爆音的真正起点试听，单击无超幅非空栏从该栏首帧听。', 'muted'));
      panel.dataset.selectedKind = 'none';
      return;
    }
    panel.dataset.selectedKind = info.kind;
    panel.dataset.column = String(info.column);
    panel.dataset.from = String(info.from);
    panel.dataset.to = String(info.to);

    const heading = el('div', undefined, 'readout-head');
    heading.append(el('strong', `栏 ${info.column + 1} · 帧区间 [${info.from}, ${info.to})`));
    detail.append(heading);
    detail.append(el('div', statsLine(info), 'mono readout-stats'));
    detail.lastChild.dataset.leftMin = info.leftMin ?? '';
    detail.lastChild.dataset.leftMax = info.leftMax ?? '';
    detail.lastChild.dataset.rightMin = info.rightMin ?? '';
    detail.lastChild.dataset.rightMax = info.rightMax ?? '';
    detail.lastChild.dataset.bedMin = info.bedMin ?? '';

    if (info.kind === 'empty') {
      detail.append(el('p', `空栏（切出 ${info.from}–${info.to}，不含任何帧）：不借邻栏数值，也不跳转播放位置。`, 'readout-empty'));
      panel.dataset.seekFrame = '';
      return;
    }

    if (info.kind === 'clean') {
      const line = el('p', `本栏无超幅；非空栏从首帧 ${info.from} 试听（${(info.from / rate).toFixed(4)}s）。`, 'readout-clean');
      line.dataset.seekFrame = String(info.seekFrame);
      detail.append(line);
      panel.dataset.seekFrame = String(info.seekFrame);
      return;
    }

    // overshoot
    const firstLine = el('p', '', 'readout-first');
    firstLine.append('栏内首个越界帧：');
    const firstStrong = el('strong', String(info.firstOvershoot.frame));
    firstStrong.dataset.firstOvershoot = String(info.firstOvershoot.frame);
    firstLine.append(firstStrong, `　越界声道：${channelText(info.firstOvershoot.mask)}`);
    firstLine.dataset.firstFrame = String(info.firstOvershoot.frame);
    firstLine.dataset.firstMask = String(info.firstOvershoot.mask);
    detail.append(firstLine);

    const event = info.event;
    if (event) {
      const eventLine = el('p', '', 'readout-event');
      eventLine.append('整次爆音：');
      const rangeStrong = el('strong', rangeText(event.start, event.end));
      rangeStrong.dataset.eventRange = `${event.start}-${event.end}`;
      rangeStrong.dataset.eventStart = String(event.start);
      rangeStrong.dataset.eventEnd = String(event.end);
      eventLine.append(rangeStrong);
      eventLine.append(`（${(event.start / rate).toFixed(4)}s–${(event.end / rate).toFixed(4)}s）`);
      eventLine.append(`　越界过的声道：${event.channelLabels.join('、') || '无'}`);
      eventLine.dataset.eventStart = String(event.start);
      eventLine.dataset.eventEnd = String(event.end);
      eventLine.dataset.eventChannels = event.channelNames.join(',');
      detail.append(eventLine);

      const playLine = el('p', '', 'readout-play');
      const playButton = el('button', `从事件起点 ${event.start} 试听`, 'accent play-event');
      playButton.type = 'button';
      playButton.addEventListener('click', () => seekTo(event.start));
      playLine.append(playButton);
      if (event.start < state.viewStart) {
        playLine.append(el('span', `　开头已在画面外，仍从真正的第 ${event.start} 帧起播。`, 'offscreen-note'));
      }
      detail.append(playLine);
      panel.dataset.seekFrame = String(event.start);
      panel.dataset.eventStart = String(event.start);
      panel.dataset.eventEnd = String(event.end);
      panel.dataset.eventChannels = event.channelNames.join(',');
    } else {
      detail.append(el('p', '未找到该首超帧所属事件。', 'muted'));
    }
  }

  function safePlay() {
    try {
      const result = audio.play?.();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch { /* 自动播放策略或无播放环境时忽略 */ }
  }

  function seekTo(frame) {
    const seconds = Math.max(0, frame / rate);
    const apply = () => {
      try {
        audio.currentTime = Number.isFinite(audio.duration) && audio.duration > 0
          ? Math.min(audio.duration, seconds) : seconds;
      } catch { /* 元数据未就绪时浏览器会在加载后应用该定位 */ }
      safePlay();
      draw();
    };
    if (!Number.isFinite(audio.duration) || audio.duration === 0) {
      audio.addEventListener?.('loadedmetadata', apply, { once: true, signal: abort.signal });
    }
    apply();
  }

  function handleClickColumn(column) {
    if (column == null) return;
    const info = inspectColumn({
      left, right, gain, mask, column, columns: BINS,
      start: state.viewStart, end: state.viewEnd, gap: state.gap, rate,
      events: events(),
    });
    state.selected = info;
    renderReadout(info);
    draw();
    if (info.kind === 'overshoot') seekTo(info.event ? info.event.start : info.firstOvershoot.frame);
    else if (info.kind === 'clean') seekTo(info.seekFrame);
    // empty：不跳、不播。
  }

  function updateHoverLine() {
    const index = state.hoverColumn;
    if (index == null) { hoverLine.textContent = ''; return; }
    const col = columns()[index];
    if (!col) { hoverLine.textContent = ''; return; }
    if (col.empty) {
      hoverLine.textContent = `栏 ${index + 1}：空栏 [${col.from}, ${col.to})，不借值`;
      return;
    }
    const flag = col.binMask ? `　首超帧 ${col.first.frame}（${channelText(col.first.mask)}）` : '　无超幅';
    hoverLine.textContent = `栏 ${index + 1} · [${col.from}, ${col.to})　${statsLine(col)}${flag}`;
  }

  function onPointerDown(event) {
    canvas.setPointerCapture?.(event.pointerId);
    const { x } = frameForClientX(event.clientX);
    state.dragging = true; state.dragX0 = x; state.dragX1 = x;
  }
  function onPointerMove(event) {
    const { x } = frameForClientX(event.clientX);
    state.hoverColumn = columnFromX(x);
    if (state.dragging) state.dragX1 = x;
    updateHoverLine();
    draw();
  }
  function onPointerUp(event) {
    if (!state.dragging) return;
    try { canvas.releasePointerCapture?.(event.pointerId); } catch {}
    const x0 = state.dragX0, x1 = state.dragX1;
    state.dragging = false; state.dragX0 = state.dragX1 = null;
    if (x0 == null || x1 == null) return;
    const moved = Math.abs(x1 - x0);
    if (moved >= 8) {
      // 框选放大：像素位移足够大时改视图，绝不触发混缩。
      const range = dragRangeToFrames(x0, x1, PLOT_L, PLOT_W, state.viewStart, state.viewEnd);
      state.viewStart = range.start; state.viewEnd = range.end;
      state.cols = null; state.selected = null;
      renderReadout(null);
      draw();
    } else {
      const column = columnFromX(x1);
      handleClickColumn(column);
    }
  }

  const abort = new AbortController();
  const opts = { signal: abort.signal };
  canvas.addEventListener('pointerdown', onPointerDown, opts);
  canvas.addEventListener('pointermove', onPointerMove, opts);
  canvas.addEventListener('pointerup', onPointerUp, opts);
  canvas.addEventListener('pointercancel', () => { state.dragging = false; draw(); }, opts);
  canvas.addEventListener('pointerleave', () => { state.hoverColumn = null; hoverLine.textContent = ''; if (!state.dragging) draw(); }, opts);
  const redraw = () => draw();
  audio.addEventListener('timeupdate', redraw, opts);
  audio.addEventListener('seeked', redraw, opts);

  function applyGap() {
    const value = gapInput.valueAsNumber;
    if (!Number.isFinite(value) || value < 0) return false;
    state.gap = Math.max(0, Math.floor(value));
    state.events = null;
    panel.dataset.gap = String(state.gap);
    // 若已有选中栏，按新间隔重新解析同一栏（栏内首超不变，事件边界可能变）。
    if (state.selected && Number.isInteger(state.selected.column)) {
      const column = state.selected.column;
      const info = inspectColumn({
        left, right, gain, mask, column, columns: BINS,
        start: state.viewStart, end: state.viewEnd, gap: state.gap, rate, events: events(),
      });
      state.selected = info; renderReadout(info);
    }
    draw();
    return true;
  }
  gapInput.addEventListener('input', applyGap, opts);
  gapInput.addEventListener('change', () => {
    if (!applyGap()) gapInput.value = String(state.gap); // 失焦时把非法/清空值复位
  }, opts);

  resetButton.addEventListener('click', () => {
    state.viewStart = 0; state.viewEnd = frames; state.cols = null; state.selected = null;
    state.hoverColumn = null; hoverLine.textContent = '';
    renderReadout(null); draw();
  }, opts);

  draw();

  const controller = {
    panel, canvas, state,
    bins: BINS,
    setGap(value) { gapInput.value = String(value); gapInput.dispatchEvent(new Event('input', { bubbles: true })); },
    zoomTo(start, end) { state.viewStart = start; state.viewEnd = end; state.cols = null; state.selected = null; hoverLine.textContent = ''; renderReadout(null); draw(); },
    resetView() { resetButton.click(); },
    selectColumn: handleClickColumn,
    columnForClientX: frameForClientX,
    inspectFrameRange(from, to) {
      // 测试/无障碍辅助：直接解析包含某帧的栏（边界帧归右栏）。
      const column = columnAtFrame(from, BINS, state.viewStart, state.viewEnd);
      return inspectColumn({ left, right, gain, mask, column, columns: BINS, start: state.viewStart, end: state.viewEnd, gap: state.gap, rate, events: events() });
    },
    events: () => events(),
    dispose() { abort.abort(); },
  };
  panel._waveController = controller;
  if (globalThis.window) globalThis.window.__voicePocketWave = controller;
  return { element: panel, dispose: controller.dispose, controller };
}
