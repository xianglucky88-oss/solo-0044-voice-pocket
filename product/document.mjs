import { choice, key, list, number, object, requireThat, unique } from '../server/input.mjs';
import { decodeWave } from './wave-read.mjs';
import { alignment } from './align.mjs';

// Authorized recording range in ms: { from, to }, [from,to] or { start, end }.
function authorized(value, limit) {
  requireThat(value && typeof value === 'object', '授权源范围必须是对象或两端数组');
  const from = Array.isArray(value) ? value[0] : value.from ?? value.start;
  const to = Array.isArray(value) ? value[1] : value.to ?? value.end;
  const range = {
    from: number(from, 0, limit, '授权源起点', true),
    to: number(to, 0, limit, '授权源终点', true),
  };
  requireThat(range.from < range.to, '授权源范围需要从左到右');
  return range;
}

// One mark: a source sampling boundary plus an inclusive program window. A
// single instant is accepted and becomes [at,at].
function windowOf(value, label, min, max) {
  let low, high;
  if (Array.isArray(value)) {
    requireThat(value.length === 2, `${label} 需要两个端点`);
    [low, high] = value;
  } else if (value && typeof value === 'object') {
    low = value.from ?? value.start ?? value.low ?? value.at;
    high = value.to ?? value.end ?? value.high ?? value.at;
  } else {
    low = high = value;
  }
  const range = [number(low, min, max, label, true), number(high, min, max, label, true)];
  requireThat(range[0] <= range[1], `${label} 起点不得晚于终点`);
  return range;
}

function marksOf(row, range, start, length) {
  const raw = row.sync ?? row.marks;
  if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) return null;
  requireThat(range, '同步标记需要授权源范围');
  const marks = list(raw, 2, 16, '同步标记').map(entry => {
    object(entry, '同步标记');
    const source = entry.source ?? entry.sourceMs ?? entry.ms ?? entry.boundary;
    const program = entry.program ?? entry.programMs ?? entry.window ?? entry.range ?? entry.at;
    requireThat(source !== undefined && program !== undefined, '同步标记需要源边界与节目时间范围');
    return {
      source: number(source, range.from, range.to, '源采样边界', true),
      program: windowOf(program, '标记节目时间', start, start + length),
    };
  });
  requireThat(new Set(marks.map(mark => mark.source)).size === marks.length, '同步标记的源边界不得重复');
  return marks;
}

export function normalize(input) {
  const duration = number(input.duration, 100, 12000, '混音时长 ms', true);
  const tracks = unique(list(input.tracks, 1, 12, '片段').map(row => {
    object(row, '片段');
    const wave = decodeWave(row.wav);
    const start = number(row.start, 0, duration - 1, '时间线起点', true);
    const limit = Math.floor(wave.frames * 1000 / wave.rate);
    const source = row.source ?? row.authorized;
    const range = source === undefined ? null : authorized(source, limit);
    const length = number(row.length, 1, duration - start, '片段长度', true);
    const sync = marksOf(row, range, start, length);
    // A marked track is placed entirely by its marks, so `trim` is fixed at the
    // authorized start (keeping equivalent drafts canonical). Unmarked tracks
    // keep their original trim and speed and must stay inside a declared
    // authorized range.
    const trim = sync ? range.from : number(row.trim, 0, limit, '源起点', true);
    if (range && !sync) requireThat(trim >= range.from && trim + length <= range.to, '片段超过授权录音范围');
    // Either way the source stretch the track reads must fit the WAV.
    requireThat((sync ? range.to : trim + length) * wave.rate <= wave.frames * 1000, '片段超过源 WAV 时长');
    const track = { id: key(row.id), bus: choice(row.bus, ['voice', 'bed'], '总线'), wav: row.wav, start, trim, length,
      gain: number(row.gain, -36, 12, '增益 dB'), pan: number(row.pan, -1, 1, '声像') };
    if (range) track.source = range;
    if (sync) track.sync = sync;
    if (sync) alignment(track); // A draft whose marks cannot share one speed is rejected.
    return track;
  }), '片段');
  const policy = object(input.duck, '侧链');
  return { id: key(input.id), duration, rate: choice(input.rate, [16000, 24000, 48000], '输出采样率'), tracks,
    duck: { threshold: number(policy.threshold, -60, -6, '触发阈值 dB'), depth: number(policy.depth, 0, 36, '压低 dB'),
      attack: number(policy.attack, 0, 500, '起压 ms', true), release: number(policy.release, 0, 1000, '回升 ms', true) } };
}
