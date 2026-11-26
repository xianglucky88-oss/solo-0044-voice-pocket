import assert from 'node:assert/strict';
import {
  POSITIVE_LIMIT, NEGATIVE_LIMIT, frameMask, overshootMask, popEvents,
  binFrameRange, columnStats, buildColumns, firstOvershoot, inspectColumn, columnAtFrame,
} from '../product/pop-events.mjs';

// ---- 题目给定的 100..106 帧情形 ----
// 100 左超；101 右超；102 右恰到正界（不算）；103 两路超；104-105 不超；106 右超。
const N = 120;
const left = new Float64Array(N);
const right = new Float64Array(N);
left[100] = 1.2;
right[101] = 1.2;
right[102] = POSITIVE_LIMIT; // 恰好正界
left[103] = 1.05; right[103] = -1.4;
right[106] = 1.01;
// 其余给一些安全值
for (let i = 0; i < N; i++) {
  if (!left[i]) left[i] = 0.1 * Math.sin(i);
  if (!right[i]) right[i] = 0.1 * Math.cos(i);
}
// 注意 right[102] 已赋值；安全值填充不能覆盖。上面 if(!right[i]) 对 0 值才覆盖，POSITIVE_LIMIT 非零，OK。

assert.equal(frameMask(left[100], right[100]) & 1, 1, '100 左超');
assert.equal(frameMask(left[101], right[101]) & 2, 2, '101 右超');
assert.equal(frameMask(left[102], right[102]), 0, '102 恰到正界不算超幅');
assert.equal(frameMask(left[103], right[103]), 3, '103 两路超');
assert.equal(frameMask(left[104], right[104]), 0);
assert.equal(frameMask(left[105], right[105]), 0);
assert.equal(frameMask(left[106], right[106]) & 2, 2, '106 右超');
assert.equal(NEGATIVE_LIMIT, -1);
assert.equal(frameMask(0, -1), 0, '恰好负界 -1 不算');
assert.equal(frameMask(0, -1 - 1e-12), 2, '略低于 -1 算右超');

const mask = overshootMask(left, right);

// 间隔 1：100-101 相邻、101 与 103 之间仅 102 一帧 -> 合并为 100-103；103 与 106 间隔 2 帧 -> 拆开。
const events1 = popEvents(mask, { gap: 1 });
const e1 = events1.find(e => e.start === 100);
assert.ok(e1, 'gap=1 存在从 100 开始的事件');
assert.equal(e1.start, 100);
assert.equal(e1.end, 103, '容许一帧时事件为 100–103');
assert.deepEqual(e1.channels, [0, 1], '事件越界过左右声道');
assert.ok(events1.some(e => e.start === 106 && e.end === 106), '106 因间隔两帧另成事件');

// 间隔 0：101->103 中间有 102 -> 拆；点含 102-103 的栏时定位到的事件仅 103。
const events0 = popEvents(mask, { gap: 0 });
const e103 = events0.find(e => e.start <= 103 && e.end >= 103);
assert.equal(e103.start, 103);
assert.equal(e103.end, 103, '设零时该事件仅 103');
assert.ok(events0.some(e => e.start === 100 && e.end === 101), '相邻的 100/101 仍为一次');
assert.ok(events0.some(e => e.start === 106 && e.end === 106));

// ---- 视图从 102 开始；点包含 102-103 的栏，栏内首超总是 103 ----
// 选一个一定有某栏同时包含 102、103 的切分：视图 [102,120)，columns=9 -> 每栏 2 帧：
// c0=[102,104) 正好包含 102、103。边界帧 102 是 c0 首帧（右栏归属）。
const viewStart = 102, viewEnd = 120, columns = 9;
const r0 = binFrameRange(0, columns, viewStart, viewEnd);
assert.deepEqual([r0.from, r0.to], [102, 104]);
assert.ok(r0.from <= 102 && 103 < r0.to, '第 0 栏包含 102-103');
const first = firstOvershoot(mask, r0.from, r0.to);
assert.equal(first.frame, 103, '栏内首超总是 103（102 恰到界不计）');
assert.equal(first.mask, 3, '103 两路超');

// 无论间隔设 1 还是 0，栏内首超都是 103。
for (const gap of [0, 1, 2, 5]) {
  const info = inspectColumn({ left, right, mask, column: 0, columns, start: viewStart, end: viewEnd, gap, rate: 16000 });
  assert.equal(info.firstOvershoot.frame, 103);
  if (gap >= 1) {
    assert.equal(info.event.start, 100, 'gap>=1 从画面外真正开头 100 试听');
    assert.equal(info.seekFrame, 100);
  } else {
    assert.equal(info.event.start, 103, 'gap=0 事件仅 103');
    assert.equal(info.seekFrame, 103);
  }
}

// 即使栏切得更粗（包含更多帧），首超仍是 103。
for (const columns2 of [1, 3, 5]) {
  const col = columnAtFrame(103, columns2, 102, 120);
  const range = binFrameRange(col, columns2, 102, 120);
  if (range.from <= 102 && range.to > 103) {
    assert.equal(firstOvershoot(mask, range.from, range.to).frame, 103);
  }
}

// ---- 边界帧归右栏 ----
// [0,10) 切 5 栏，每栏 2 帧：分界帧 2 必须归第 1 栏（右栏），即第 1 栏 from=2。
assert.deepEqual([binFrameRange(0, 5, 0, 10).from, binFrameRange(0, 5, 0, 10).to], [0, 2]);
assert.deepEqual([binFrameRange(1, 5, 0, 10).from, binFrameRange(1, 5, 0, 10).to], [2, 4]);
assert.equal(columnAtFrame(2, 5, 0, 10), 1, '边界帧归右栏');
assert.equal(columnAtFrame(1, 5, 0, 10), 0);

// 非整除切分：[0,10) 切 4 栏 -> [0,2),[2,5),[5,7),[7,10)（floor 约定）。
assert.deepEqual([0, 2, 5, 7].map((_, c) => binFrameRange(c, 4, 0, 10).from), [0, 2, 5, 7]);
// columnAtFrame 必须是严格逆映射，非整除边界上也归右栏。
for (let f = 0; f < 10; f++) {
  const c = columnAtFrame(f, 4, 0, 10);
  const r = binFrameRange(c, 4, 0, 10);
  assert.ok(r.from <= f && f < r.to, `帧 ${f} 应落在栏 ${c} 的 [${r.from},${r.to}) 内`);
}
assert.equal(columnAtFrame(2, 4, 0, 10), 1, '非整除边界帧 2 归右栏 1');
assert.equal(columnAtFrame(5, 4, 0, 10), 2, '边界帧 5 归右栏 2');

// ---- 空栏不借值 ----
// 3 帧切 5 栏：c0=[0,0) 空，c1=[0,1)，c2=[1,1) 空，c3=[1,2)，c4=[2,3)。
const ranges = Array.from({ length: 5 }, (_, c) => binFrameRange(c, 5, 0, 3));
assert.equal(ranges[0].empty, true);
assert.equal(ranges[2].empty, true);
const statsEmpty = columnStats(left, right, null, ranges[0].from, ranges[0].to);
assert.equal(statsEmpty.empty, true);
assert.equal(statsEmpty.leftMin, null, '空栏最小值为 null，不借邻栏');
assert.equal(statsEmpty.rightMax, null);
// buildColumns 中空栏同样为 null，且邻栏有值不影响空栏。
const tiny = buildColumns(new Float64Array([0.5, -0.5, 0.25]), new Float64Array(3), null, { columns: 5, start: 0, end: 3 });
assert.equal(tiny[0].empty, true);
assert.equal(tiny[0].leftMin, null);
assert.equal(tiny[1].empty, false);
assert.equal(tiny[1].leftMax, 0.5);

// ---- 无超幅非空栏从首帧听；空栏不跳 ----
const clean = inspectColumn({
  left: new Float64Array([0.1, 0.2, 0.3, 0.4]), right: new Float64Array(4),
  column: 0, columns: 2, start: 0, end: 4, gap: 0, rate: 8000,
});
assert.equal(clean.kind, 'clean');
assert.equal(clean.seekFrame, 0, '非空 clean 栏首帧');
assert.equal(clean.seekSeconds, 0);
const emptyInfo = inspectColumn({
  left: new Float64Array(3), right: new Float64Array(3),
  column: 0, columns: 5, start: 0, end: 3, gap: 0, rate: 8000,
});
assert.equal(emptyInfo.kind, 'empty');
assert.equal(emptyInfo.seekFrame, null, '空栏不跳');

// ---- columnStats 数值正确（量化前）----
const s = columnStats(new Float64Array([-1.2, 0.3, 0.9]), new Float64Array([0.1, 1.1, -0.2]), new Float64Array([1, 0.4, 0.8]), 0, 3);
assert.equal(s.leftMin, -1.2); assert.equal(s.leftMax, 0.9);
assert.equal(s.rightMin, -0.2); assert.equal(s.rightMax, 1.1);
assert.equal(s.bedMin, 0.4);

// ---- 多种输入形式等价 ----
const fromMask = popEvents(mask, 1);
const fromArrays = popEvents(left, right, 1);
assert.deepEqual(fromArrays.map(e => [e.start, e.end]), fromMask.map(e => [e.start, e.end]));
const fromDescriptors = popEvents([
  { frame: 100, channels: ['left'] }, { frame: 101, channels: ['right'] },
  { frame: 103, channels: ['left', 'right'] }, { frame: 106, channels: ['right'] },
], { gap: 1 });
assert.equal(fromDescriptors[0].end, 103);

// 纯帧号列表（题目措辞的直接数据形式）。
const fromFrameList = popEvents([100, 101, 103, 106], { gap: 1 });
assert.deepEqual(fromFrameList.map(e => [e.start, e.end]), [[100, 103], [106, 106]]);
const fromFrameListZero = popEvents([100, 101, 103, 106], 0);
assert.deepEqual(fromFrameListZero.map(e => [e.start, e.end]), [[100, 101], [103, 103], [106, 106]]);

// 左右各自帧号列表。
const fromSideLists = popEvents([100, 103], [101, 103, 106], { gap: 1 });
assert.equal(fromSideLists[0].start, 100);
assert.equal(fromSideLists[0].end, 103);
assert.deepEqual(fromSideLists[0].channels, [0, 1]);

// firstOvershoot 的 (left,right,from,to) 形式。
assert.equal(firstOvershoot(left, right, 102, 104).frame, 103);

console.log('wave-inspect semantics: OK');
