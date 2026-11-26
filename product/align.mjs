import { requireThat } from '../server/input.mjs';
import { decodeWave } from './wave-read.mjs';
import { encodeWaveFrames } from './wave-write.mjs';

const SPEED_TOL = 1e-9;
const SAMPLE_TOL = 1e-6;

// A marked dialogue track keeps its program span [start,start+length) but plays
// back at one constant speed. Source time s maps to program time p as
//
//   s(p) = sourceStart + speed * (p - start)
//
// Each sync mark pins one authorized source sampling boundary m to an inclusive
// program window [lo,hi]. A mark therefore bounds sourceStart linearly in the
// speed, so all marks plus the authorized range leave one feasible speed
// interval. Take the speed nearest original speed, then the source start
// nearest the authorized start.
export function alignment(track) {
  if (!Array.isArray(track.sync) || !track.sync.length) return null;
  const { start, length, source, sync } = track;
  requireThat(source, '同步标记需要授权源范围');
  const bounds = sync.map(mark => {
    const [low, high] = Array.isArray(mark.program) ? mark.program : [mark.program, mark.program];
    return { source: mark.source, low, high };
  });
  const lower = [{ c: source.from, d: 0 }];
  const upper = [{ c: source.to, d: -length }];
  for (const mark of bounds) {
    lower.push({ c: mark.source, d: -(mark.high - start) });
    upper.push({ c: mark.source, d: -(mark.low - start) });
  }
  // Every lower bound must stay at or below every upper bound:
  //   lower.c + lower.d * speed <= upper.c + upper.d * speed
  let fastest = 0;
  let slowest = Infinity;
  for (const floor of lower) for (const ceiling of upper) {
    const slope = floor.d - ceiling.d, room = ceiling.c - floor.c;
    if (Math.abs(slope) <= SPEED_TOL) {
      requireThat(room >= -SPEED_TOL, '同步标记无法对齐');
    } else if (slope > 0) {
      slowest = Math.min(slowest, room / slope);
    } else {
      fastest = Math.max(fastest, room / slope);
    }
  }
  requireThat(fastest <= slowest + Math.max(SPEED_TOL, Math.abs(slowest) * 1e-9) && slowest > 0, '同步标记无法对齐');
  // Nearest to original speed. At that speed the source start is the smallest
  // one the marks allow, i.e. the position closest to the authorized start.
  const speed = Math.min(Math.max(1, fastest), slowest);
  const sourceStart = Math.max(...lower.map(bound => bound.c + bound.d * speed));
  const sourceEnd = sourceStart + speed * length;
  requireThat(sourceStart >= source.from - SAMPLE_TOL && sourceEnd <= source.to + SAMPLE_TOL, '同步标记无法对齐');
  for (const mark of bounds) {
    const program = start + (mark.source - sourceStart) / speed;
    requireThat(program >= mark.low - SAMPLE_TOL && program <= mark.high + SAMPLE_TOL, '同步标记无法对齐');
  }
  return { speed, sourceStart, sourceEnd };
}

// Half-open program selection [from,to) -> the frames of the original recording
// whose sampling instants fall in the corresponding source interval.
export function sourceSlice(track, from, to) {
  const bounds = alignment(track);
  requireThat(bounds, '该片段没有同步标记');
  const { start, length, source } = track;
  requireThat(Number.isFinite(from) && Number.isFinite(to) && to > from, '节目时间范围需要从左到右');
  requireThat(from >= start && to <= start + length, '所选节目时间超出对白片段');
  const wave = decodeWave(track.wav);
  const begin = bounds.sourceStart + bounds.speed * (from - start);
  const end = bounds.sourceStart + bounds.speed * (to - start);
  requireThat(begin >= source.from - SAMPLE_TOL && end <= source.to + SAMPLE_TOL, '原声取样超出授权范围');
  const first = Math.ceil(begin * wave.rate / 1000 - SAMPLE_TOL);
  const stop = Math.ceil(end * wave.rate / 1000 - SAMPLE_TOL);
  requireThat(first >= 0 && stop <= wave.frames, '原声取样超出录音范围');
  const count = stop - first;
  requireThat(count > 0, '所选节目时间没有可取的原声帧');
  return { wave, first, count, begin, end };
}

export function sourceWave(document, trackId, from, to) {
  const track = (document.tracks ?? []).find(row => row.id === trackId);
  requireThat(track, '冻结版中没有该片段');
  const { wave, first, count } = sourceSlice(track, from, to);
  return {
    bytes: encodeWaveFrames(wave, first, count),
    rate: wave.rate, channels: wave.channels, frames: count, first,
  };
}
