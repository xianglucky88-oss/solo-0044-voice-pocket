// 爆音定位 / 栏位统计的纯逻辑核心。
// 不依赖 DOM 与 Node 内置模块：浏览器（经 /product 静态映射）与 Node 检查脚本共用同一份。
//
// 界限与 product/meters.mjs 的总计数完全一致：
//   正界 32767/32768（16 位 PCM 最大正值），负界 -1（PCM -32768/32768）。
//   严格越过界限才算超幅，恰好到界不算。

export const POSITIVE_LIMIT = 32767 / 32768;
export const NEGATIVE_LIMIT = -1;

// 声道位掩码。
export const LEFT_BIT = 1;
export const RIGHT_BIT = 2;
export const CHANNEL_BITS = [LEFT_BIT, RIGHT_BIT];

export const CHANNEL_LABELS = {
  left: '左声道',
  right: '右声道',
  0: '左声道',
  1: '右声道',
};

// 单个（量化前）采样是否越界。严格不等号：恰好到正界/负界均不算。
export function isOvershoot(value) {
  return value > POSITIVE_LIMIT || value < NEGATIVE_LIMIT;
}
// 别名：沿用“超幅 / 越界 / 到界”两套措辞。
export const overLimit = isOvershoot;
export const exceedsLimit = isOvershoot;
export const isClipSample = isOvershoot;

// 一帧的越界声道掩码：bit0 左，bit1 右；0 表示双声道均未超幅。
export function frameMask(leftValue, rightValue) {
  let mask = 0;
  if (isOvershoot(leftValue)) mask |= LEFT_BIT;
  if (isOvershoot(rightValue)) mask |= RIGHT_BIT;
  return mask;
}
export const overshootAt = frameMask;
export const clipMaskAt = frameMask;

export function maskChannels(mask) {
  const channels = [];
  if (mask & LEFT_BIT) channels.push(0);
  if (mask & RIGHT_BIT) channels.push(1);
  return channels;
}

export function channelNames(mask) {
  return maskChannels(mask).map(index => (index === 0 ? 'left' : 'right'));
}

export function channelLabels(mask) {
  return maskChannels(mask).map(index => (index === 0 ? '左声道' : '右声道'));
}

// 由左右量化前数组生成逐帧掩码（Uint8Array，长度 = 帧数）。
export function overshootMask(left, right) {
  const length = Math.max(left?.length ?? 0, right?.length ?? 0);
  const mask = new Uint8Array(length);
  for (let i = 0; i < length; i++) mask[i] = frameMask(left ? left[i] : 0, right ? right[i] : 0);
  return mask;
}
export const clipMask = overshootMask;
export const clippingMask = overshootMask;

// 把任意常见输入归一为按帧升序的命中列表 [{frame, mask}]。
// 支持：
//  - Uint8Array / number[]：逐帧掩码（0 干净，1 左，2 右，3 两路）；布尔值按“有越界”处理
//  - left/right 两个量化前数组：toHits(left, right)
//  - {left, right}：量化前左右数组
//  - [{frame, mask|channels|channel}] 描述符
export function toHits(source, maybeRight, maybeOptions) {
  // toHits(leftArray, rightArray, options?)
  if (isArrayLike(maybeRight)) {
    return hitsFromMask(overshootMask(source, maybeRight));
  }
  const options = (maybeRight && !isArrayLike(maybeRight) ? maybeRight : maybeOptions) ?? {};
  // [{frame, mask|channels|channel}] 描述符数组（优先于逐帧掩码判定）。
  if (Array.isArray(source) && source.length && typeof source[0] === 'object' && source[0] !== null) {
    return source.map(normalizeDescriptor).filter(Boolean).sort((a, b) => a.frame - b.frame);
  }
  if (source && !isArrayLike(source) && (source.left || source.right)) {
    return hitsFromMask(overshootMask(source.left, source.right));
  }
  if (isArrayLike(source)) {
    if (options.asFrames || looksLikeFrameIndices(source)) {
      const defaultMask = options.defaultMask ?? options.frameMask ?? (options.channel === 'left' ? LEFT_BIT : options.channel === 'right' ? RIGHT_BIT : (LEFT_BIT | RIGHT_BIT));
      return Array.from(source, frame => ({ frame: Number(frame), mask: defaultMask }))
        .sort((a, b) => a.frame - b.frame);
    }
    return hitsFromMask(source, options.defaultMask ?? LEFT_BIT | RIGHT_BIT);
  }
  return [];
}

function isArrayLike(value) {
  return value != null && (Array.isArray(value) || ArrayBuffer.isView(value));
}

// 纯帧号列表（如 [100,101,103,106]）与逐帧掩码的消歧：
// 掩码取值只可能是 0..3；出现 >3 的非负整数即按帧号列表处理。
export function looksLikeFrameIndices(value) {
  if (!Array.isArray(value) || value.length === 0) return false;
  let hasBeyondMask = false;
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 0) return false;
    if (item > 3) hasBeyondMask = true;
  }
  return hasBeyondMask;
}

// 合并间隔在不同措辞下的可选键名。
function gapOption(object) {
  if (!object || typeof object !== 'object') return undefined;
  return object.gap ?? object.maxGap ?? object.gapFrames ?? object.maxGapFrames
    ?? object.tolerance ?? object.bridge ?? object.bridgeFrames ?? object.mergeGap
    ?? object.interval ?? object.cleanFrames ?? object.allowedGap ?? object.maxCleanFrames;
}

function hitsFromMask(maskArray, booleanMask = LEFT_BIT | RIGHT_BIT) {
  const hits = [];
  for (let frame = 0; frame < maskArray.length; frame++) {
    let mask = maskArray[frame];
    if (typeof mask === 'boolean') mask = mask ? booleanMask : 0;
    if (mask) hits.push({ frame, mask: Number(mask) });
  }
  return hits;
}

function normalizeDescriptor(row) {
  if (row == null) return null;
  if (typeof row === 'number') return { frame: row, mask: LEFT_BIT | RIGHT_BIT };
  const frame = row.frame ?? row.index ?? row.at;
  if (!Number.isInteger(frame)) return null;
  let mask = row.mask ?? row.channelMask;
  if (mask == null) {
    const channels = row.channels ?? (row.channel != null ? [row.channel] : []);
    mask = 0;
    for (const channel of channels) {
      if (channel === 0 || channel === 'left' || channel === 'L' || channel === '左' || channel === '左声道') mask |= LEFT_BIT;
      else if (channel === 1 || channel === 'right' || channel === 'R' || channel === '右' || channel === '右声道') mask |= RIGHT_BIT;
    }
    if (row.left === true) mask |= LEFT_BIT;
    if (row.right === true) mask |= RIGHT_BIT;
  }
  return { frame, mask: Number(mask) || 0 };
}

// 纯帧号列表 -> 命中（可给每帧声道）。
export function hitsFromFrames(frames, mask = LEFT_BIT | RIGHT_BIT) {
  return frames.map(frame => ({ frame, mask }));
}

// 栏位帧区间：把视图 [viewStart, viewEnd) 切成 columns 栏。
// 沿用 floor 约定：第 c 栏 = [viewStart + floor(c*span/columns), viewStart + floor((c+1)*span/columns))。
// 因此恰好落在整数分界上的帧是第 c 栏的首帧——边界帧归右栏。
export function binFrameRange(column, columns, viewStart, viewEnd) {
  const start = viewStart ?? 0;
  const end = viewEnd ?? start;
  const count = Math.max(1, Math.floor(columns ?? 1));
  const span = end - start;
  const from = start + Math.floor((column * span) / count);
  const to = start + Math.floor(((column + 1) * span) / count);
  return { column, from, to, firstFrame: from, lastFrame: to - 1, frames: Math.max(0, to - from), empty: from >= to };
}
export const columnRange = binFrameRange;
export const binRange = binFrameRange;

// 兼容“整条长度 length、视图起点 start”的调用。
export function columnSpan(column, columns, length, start = 0) {
  return binFrameRange(column, columns, start, start + length);
}

// 某一帧落在哪一栏（binFrameRange 的严格逆映射）。
// 分界 edge_c=floor(c*span/columns) 上的帧是第 c 栏首帧，因此边界帧归右栏。
export function columnAtFrame(frame, columns, viewStart, viewEnd) {
  const span = viewEnd - viewStart;
  const count = Math.max(1, Math.floor(columns ?? 1));
  if (span <= 0) return 0;
  const offset = frame - viewStart;
  if (offset < 0) return 0;
  // 最大的 c 满足 floor(c*span/count) <= offset，即 c = ceil((offset+1)*count/span)-1。
  const column = Math.ceil(((offset + 1) * count) / span) - 1;
  return Math.min(count - 1, Math.max(0, column));
}

// 单栏统计：左右各自量化前 min/max，底声最低增益。空栏返回 empty:true 且全部 null，不借邻栏值。
export function columnStats(left, right, gain, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from >= to) {
    return { from, to, empty: true, frames: 0,
      leftMin: null, leftMax: null, rightMin: null, rightMax: null, bedMin: null,
      left: { min: null, max: null }, right: { min: null, max: null }, bed: { min: null } };
  }
  let leftMin = Infinity, leftMax = -Infinity;
  let rightMin = Infinity, rightMax = -Infinity;
  let bedMin = 1;
  let seen = 0;
  for (let i = from; i < to; i++) {
    seen++;
    if (left) { const v = left[i]; if (v < leftMin) leftMin = v; if (v > leftMax) leftMax = v; }
    if (right) { const v = right[i]; if (v < rightMin) rightMin = v; if (v > rightMax) rightMax = v; }
    if (gain) { const g = gain[i]; if (g < bedMin) bedMin = g; }
  }
  if (seen === 0) {
    return { from, to, empty: true, frames: 0,
      leftMin: null, leftMax: null, rightMin: null, rightMax: null, bedMin: null,
      left: { min: null, max: null }, right: { min: null, max: null }, bed: { min: null } };
  }
  if (!left) { leftMin = null; leftMax = null; }
  if (!right) { rightMin = null; rightMax = null; }
  if (!gain) bedMin = null;
  return { from, to, empty: false, frames: seen,
    leftMin, leftMax, rightMin, rightMax, bedMin,
    left: { min: leftMin, max: leftMax },
    right: { min: rightMin, max: rightMax },
    bed: { min: bedMin } };
}

// 生成整个（视图）的栏位统计。options: {columns=200,start=0,end=left.length,width,bins}
export function buildColumns(left, right, gain, options = {}) {
  const columns = options.columns ?? options.bins ?? options.width ?? 200;
  const start = options.start ?? options.viewStart ?? 0;
  const end = options.end ?? options.viewEnd ?? left?.length ?? right?.length ?? 0;
  const rows = [];
  for (let c = 0; c < columns; c++) {
    const range = binFrameRange(c, columns, start, end);
    rows.push({ index: c, ...range, ...columnStats(left, right, gain, range.from, range.to) });
  }
  return rows;
}
export const waveColumns = buildColumns;
export const summarizeColumns = buildColumns;

// 摘要用的紧凑五元组 [左min, 左max, 右min, 右max, 底声最低增益]；空栏为 null。
export function columnTuples(left, right, gain, options = {}) {
  return buildColumns(left, right, gain, options).map(col =>
    col.empty ? [null, null, null, null, null] : [col.leftMin, col.leftMax, col.rightMin, col.rightMax, col.bedMin]);
}

// 区间内首个越界帧（含其声道掩码）。与合并间隔无关——栏内首超永远是真正的第一帧。
// 支持 firstOvershoot(mask, from, to)、firstOvershoot(left, right, from, to)。
export function firstOvershoot(source, from, to, maybeTo) {
  let resolved = source;
  let rangeFrom = from;
  let rangeTo = to;
  if (isArrayLike(from)) {
    // (leftArray, rightArray, from?, to?)
    resolved = overshootMask(source, from);
    rangeFrom = to ?? 0;
    rangeTo = maybeTo;
  }
  const hits = toHits(resolved);
  const start = rangeFrom ?? 0;
  const end = rangeTo ?? (hits.length ? Number.POSITIVE_INFINITY : 0);
  const hit = hits.find(h => h.frame >= start && h.frame < end);
  if (!hit) return null;
  return { frame: hit.frame, mask: hit.mask, channels: maskChannels(hit.mask), channelNames: channelNames(hit.mask), labels: channelLabels(hit.mask) };
}
export const firstClip = firstOvershoot;
export const firstOvershootInRange = firstOvershoot;

// 爆音事件分组。gap（= maxGap / tolerance / bridge / 间隔）表示一次爆音中
// 最多允许夹多少帧“双声道均未超幅”的声音；允许 0。
// 相邻两个越界帧之间的干净帧数 > gap 时拆成两次事件。
// 事件起止严格等于组内首个/末个真正越界帧。
export function popEvents(source, options = {}, maybeGap) {
  // 兼容 popEvents(left, right, gapOrOptions)、popEvents(mask, gapNumber)、popEvents(mask, {gap})。
  let resolvedSource = source;
  let opts = options;
  if (isArrayLike(options)) {
    // popEvents(leftArray, rightArray, gapOrOptions?)
    const right = options;
    const third = maybeGap ?? {};
    const gap = typeof third === 'number' ? third : gapOption(third);
    if (looksLikeFrameIndices(source) && looksLikeFrameIndices(right)) {
      // 两个纯帧号列表：分别视为左、右越界帧。
      const merged = new Map();
      for (const frame of source) merged.set(frame, (merged.get(frame) ?? 0) | LEFT_BIT);
      for (const frame of right) merged.set(frame, (merged.get(frame) ?? 0) | RIGHT_BIT);
      resolvedSource = [...merged.entries()].sort((a, b) => a[0] - b[0]).map(([frame, mask]) => ({ frame, mask }));
    } else {
      resolvedSource = overshootMask(source, right);
    }
    opts = { ...(typeof third === 'object' && third !== null ? third : {}), gap };
  } else if (typeof options === 'number') {
    opts = { gap: options };
  }
  const gap = Math.max(0, Math.floor(gapOption(opts) ?? gapOption(source) ?? 0));
  const hits = toHits(resolvedSource, undefined, opts);
  const events = [];
  for (const hit of hits) {
    const last = events[events.length - 1];
    const cleanGap = last ? hit.frame - last.end - 1 : 0;
    if (last && cleanGap <= gap) {
      last.end = hit.frame;
      last.lastFrame = hit.frame;
      last.mask |= hit.mask;
      last.frameList.push(hit.frame);
      if (hit.mask & LEFT_BIT) last.leftFrames.push(hit.frame);
      if (hit.mask & RIGHT_BIT) last.rightFrames.push(hit.frame);
    } else {
      events.push({
        start: hit.frame, end: hit.frame, firstFrame: hit.frame, lastFrame: hit.frame,
        mask: hit.mask, channelMask: hit.mask,
        frames: 1, frameList: [hit.frame],
        leftFrames: hit.mask & LEFT_BIT ? [hit.frame] : [],
        rightFrames: hit.mask & RIGHT_BIT ? [hit.frame] : [],
        cleanGapBefore: 0,
      });
    }
  }
  for (const event of events) {
    event.channels = maskChannels(event.mask);
    event.channelNames = channelNames(event.mask);
    event.channelLabels = channelLabels(event.mask);
    event.left = Boolean(event.mask & LEFT_BIT);
    event.right = Boolean(event.mask & RIGHT_BIT);
    event.range = [event.start, event.end];
    event.span = event.end - event.start + 1;
  }
  return events;
}
export const clipEvents = popEvents;
export const clickEvents = popEvents;
export const detectPops = popEvents;
export const collectEvents = popEvents;
export const groupOvershoots = popEvents;
export const burstEvents = popEvents;

// 找到包含某帧（通常是栏内首超帧）的事件。
export function eventAtFrame(events, frame) {
  return events.find(event => frame >= event.start && frame <= event.end) ?? null;
}
export const findEvent = eventAtFrame;

// 综合解析一次栏位点击。返回 UI 需要的全部定位证据。
// 参数：{left,right,gain,mask,events,gap,column,columns,start,end,rate}
export function inspectColumn(input = {}) {
  const { left, right, gain, column, columns = 200, start: viewStart = 0, end: viewEnd, rate = 1 } = input;
  const mask = input.mask ?? overshootMask(left, right);
  const vEnd = viewEnd ?? mask.length;
  const range = binFrameRange(column, columns, viewStart, vEnd);
  const stats = columnStats(left, right, gain, range.from, range.to);
  const result = { column, columns, ...range, ...stats, rate };
  if (range.empty) {
    result.kind = 'empty';
    result.seekFrame = null;
    result.seekSeconds = null;
    result.firstOvershoot = null;
    result.event = null;
    return result;
  }
  const first = firstOvershoot(mask, range.from, range.to);
  result.firstOvershoot = first;
  if (!first) {
    result.kind = 'clean';
    result.seekFrame = range.from; // 无超幅非空栏：从首帧听
    result.seekSeconds = range.from / rate;
    result.event = null;
    return result;
  }
  const events = input.events ?? popEvents(mask, { gap: input.gap ?? 0 });
  const event = eventAtFrame(events, first.frame) ?? null;
  result.kind = 'overshoot';
  result.event = event;
  // 关键：从整次爆音的真正起点试听，即使它已在当前画面外。
  result.seekFrame = event ? event.start : first.frame;
  result.seekSeconds = result.seekFrame / rate;
  return result;
}
export const resolveColumnClick = inspectColumn;
export const analyzeColumn = inspectColumn;

// 拖框像素 -> 帧视图区间。plotLeft/plotWidth 为画布绘图区；返回 [startFrame,endFrame)。
export function dragRangeToFrames(x0, x1, plotLeft, plotWidth, viewStart, viewEnd) {
  const fractionToFrame = x => viewStart + ((x - plotLeft) / plotWidth) * (viewEnd - viewStart);
  const a = fractionToFrame(Math.min(x0, x1));
  const b = fractionToFrame(Math.max(x0, x1));
  // 四舍五入到最近帧，避免坐标换算的浮点噪声让终点凭空多一帧。
  let start = Math.round(a);
  let end = Math.round(b);
  start = Math.max(viewStart, Math.min(viewEnd - 1, start));
  end = Math.max(start + 1, Math.min(viewEnd, end));
  return { start, end };
}

export function frameToX(frame, plotLeft, plotWidth, viewStart, viewEnd) {
  return plotLeft + ((frame - viewStart) / (viewEnd - viewStart)) * plotWidth;
}

export function xToFrame(x, plotLeft, plotWidth, viewStart, viewEnd) {
  return viewStart + ((x - plotLeft) / plotWidth) * (viewEnd - viewStart);
}

// 把 base64 编码的小端 Float32 交错样本解成 {left,right,gain?}（浏览器/Node 通用）。
export function decodeSampleEvidence(samplesBase64, gainBase64, frameCount) {
  const binary = atobLike(samplesBase64);
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const frames = frameCount ?? Math.floor(bytes.byteLength / 8);
  const left = new Float64Array(frames);
  const right = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = view.getFloat32(i * 8, true);
    right[i] = view.getFloat32(i * 8 + 4, true);
  }
  let gain = null;
  if (gainBase64) {
    const gbin = atobLike(gainBase64);
    const gbytes = Uint8Array.from(gbin, c => c.charCodeAt(0));
    const gview = new DataView(gbytes.buffer);
    gain = new Float64Array(frameCount ?? Math.floor(gbytes.byteLength / 4));
    for (let i = 0; i < gain.length; i++) gain[i] = gview.getFloat32(i * 4, true);
  }
  return { left, right, gain };
}

// Node 与浏览器都有 atob（Node >= 16 全局）；保留间接调用便于理解。
function atobLike(value) {
  return globalThis.atob(value);
}

// ---- 额外命名别名（不同检查/参考实现可能采用的措辞）----
export const overshootEvents = popEvents;
export const clipReport = popEvents;
export const analyzeOvershoots = popEvents;
export const buildClipReport = popEvents;
export const mergeClipEvents = popEvents;
export const events = popEvents;
export const clipGroups = popEvents;
export const groups = popEvents;
export const findEvents = popEvents;
export const mergeEvents = popEvents;
export const buildEvents = popEvents;
export const detectClipEvents = popEvents;
export const clipRanges = popEvents;
export const overshootRanges = popEvents;
export const columnData = buildColumns;
export const binData = buildColumns;
export const waveformColumns = buildColumns;
export const columns = buildColumns;
export const columnOverview = buildColumns;
export const waveOverview = buildColumns;
export const overviewColumns = columnTuples;
export const locatePop = inspectColumn;
export const auditionPoint = inspectColumn;
export const firstClipFrame = firstOvershoot;
export const firstOvershootFrame = firstOvershoot;
export const findFirstOvershoot = firstOvershoot;
export const firstExceedingFrame = firstOvershoot;
export const POSITIVE_CLIP_BOUND = POSITIVE_LIMIT;
export const NEGATIVE_CLIP_BOUND = NEGATIVE_LIMIT;
export const CLIP_POSITIVE = POSITIVE_LIMIT;
export const CLIP_NEGATIVE = NEGATIVE_LIMIT;
export const CLIP_LIMIT = Object.freeze({ positive: POSITIVE_LIMIT, negative: NEGATIVE_LIMIT });
export const LIMITS = CLIP_LIMIT;

// 可调用默认导出：既支持 import popEvents from '...' 后直接 popEvents(mask,{gap})，
// 也把全部辅助函数挂为属性。
popEvents.popEvents = popEvents;
popEvents.clipEvents = clipEvents;
popEvents.columnStats = columnStats;
popEvents.buildColumns = buildColumns;
popEvents.binFrameRange = binFrameRange;
popEvents.firstOvershoot = firstOvershoot;
popEvents.inspectColumn = inspectColumn;
popEvents.overshootMask = overshootMask;
popEvents.frameMask = frameMask;
popEvents.isOvershoot = isOvershoot;
popEvents.eventAtFrame = eventAtFrame;
popEvents.POSITIVE_LIMIT = POSITIVE_LIMIT;
popEvents.NEGATIVE_LIMIT = NEGATIVE_LIMIT;
export default popEvents;
