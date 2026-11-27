import { choice, key, list, number, object, requireThat, unique } from '../server/input.mjs';
import { scanWave } from './wave-stream.mjs';

const MAX_DURATION = 30 * 60 * 1000;

// 制作端只交原录音与裁边、增益、声像、让位等参数；wav 为已落盘的原录音路径引用。
export async function normalizeSession(input, resolveWav) {
  object(input, '工作文档');
  const duration = number(input.duration, 12001, MAX_DURATION, '混音时长 ms', true);
  const tracks = await Promise.all(list(input.tracks, 1, 12, '片段').map(async row => {
    object(row, '片段');
    const reference = row.wav;
    const path = await resolveWav(reference);
    const wave = await scanWave(path);
    const sourceMs = Math.ceil(wave.frames * 1000 / wave.rate);
    const start = number(row.start, 0, duration - 1, '时间线起点', true);
    const trim = number(row.trim, 0, sourceMs - 1, '源起点', true);
    const length = number(row.length, 1, duration - start, '片段长度', true);
    requireThat((trim + length) * wave.rate <= wave.frames * 1000, '片段超过源 WAV 时长');
    return { id: key(row.id), bus: choice(row.bus, ['voice', 'bed'], '总线'), wav: reference, sourcePath: path,
      channels: wave.channels, rate: wave.rate, frames: wave.frames, dataOffset: wave.dataOffset,
      start, trim, length, gain: number(row.gain, -36, 12, '增益 dB'), pan: number(row.pan, -1, 1, '声像') };
  }));
  unique(tracks, '片段');
  const policy = object(input.duck, '侧链');
  return { id: key(input.id), duration, rate: choice(input.rate, [16000, 24000, 48000], '输出采样率'), tracks,
    duck: { threshold: number(policy.threshold, -60, -6, '触发阈值 dB'), depth: number(policy.depth, 0, 36, '压低 dB'),
      attack: number(policy.attack, 0, 500, '起压 ms', true), release: number(policy.release, 0, 1000, '回升 ms', true) } };
}
