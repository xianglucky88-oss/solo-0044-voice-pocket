import { open } from 'node:fs/promises';
import { WAVE_HEADER, writeWaveHeader, quantize } from '../product/wave-stream-write.mjs';

// 按稀疏文件写出长 WAV：未写区段读为零，磁盘占用与内存都不随整稿膨胀。
// painter(frameIndex) 返回样本值（单声道数值或双声道数组），返回 null 表示静音。
export async function writeSparseWave(path, rate, channels, frames, painter) {
  const handle = await open(path, 'w');
  try {
    await writeWaveHeader(handle, rate, channels, frames * channels * 2);
    if (!painter) {
      await handle.truncate(WAVE_HEADER + frames * channels * 2);
      return;
    }
    const blockFrames = Math.min(frames, Math.floor(65536 / (channels * 2)));
    const buffer = Buffer.alloc(blockFrames * channels * 2);
    for (let start = 0; start < frames; start += blockFrames) {
      const count = Math.min(blockFrames, frames - start);
      let first = -1;
      let last = -1;
      for (let i = 0; i < count; i++) {
        const value = painter(start + i);
        const values = Array.isArray(value) ? value : [value];
        const silent = value === null || value === undefined || values.every(v => v === 0);
        if (!silent) {
          if (first < 0) first = i;
          last = i;
        }
        for (let c = 0; c < channels; c++) {
          const sample = silent ? 0 : values[Math.min(c, values.length - 1)];
          buffer.writeInt16LE(quantize(sample), (i * channels + c) * 2);
        }
      }
      if (first >= 0) {
        // 写出范围覆盖 first..last；缓冲整块已清零，范围内静音样本为确定的 0。
        const bytes = (last - first + 1) * channels * 2;
        await handle.write(buffer.subarray(first * channels * 2, first * channels * 2 + bytes), 0, bytes,
          WAVE_HEADER + (start + first) * channels * 2);
      }
    }
    await handle.truncate(WAVE_HEADER + frames * channels * 2);
  } finally {
    await handle.close();
  }
}

export function formData(fields) {
  const boundary = `----voice-pocket-${Math.random().toString(16).slice(2)}`;
  const chunks = [];
  for (const [name, part] of fields) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if (part.filename) {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${name}"; filename="${part.filename}"\r\nContent-Type: audio/wav\r\n\r\n`));
      chunks.push(part.data);
      chunks.push(Buffer.from('\r\n'));
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${name}"\r\n\r\n`));
      chunks.push(Buffer.from(part.data));
      chunks.push(Buffer.from('\r\n'));
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { boundary, body: Buffer.concat(chunks) };
}
