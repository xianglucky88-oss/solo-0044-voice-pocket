import { open } from 'node:fs/promises';
import { requireThat } from '../server/input.mjs';

const MAX_HEADER_BYTES = 65536;
const MAX_DURATION_MS = 30 * 60 * 1000;

// 只读取头部并校验，原录音及校样最长 30 分钟，8–48 kHz 单/双声道 16 位 PCM。
export async function scanWave(path) {
  const handle = await open(path, 'r');
  try {
    const head = Buffer.allocUnsafe(Math.min(MAX_HEADER_BYTES, (await handle.stat()).size));
    const filled = (await handle.read(head, 0, head.length, 0)).bytesRead;
    requireThat(filled >= 44, 'WAV 头部不完整');
    requireThat(head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WAVE', 'WAV 需要 RIFF/WAVE 容器');
    const fileSize = (await handle.stat()).size;
    requireThat(head.readUInt32LE(4) + 8 === fileSize, 'WAV 的 RIFF 尺寸无效');
    let format, dataOffset, dataLength;
    let offset = 12;
    while (offset + 8 <= filled) {
      const tag = head.toString('ascii', offset, offset + 4);
      const size = head.readUInt32LE(offset + 4);
      const start = offset + 8;
      const end = start + size;
      requireThat(end + (size % 2) <= fileSize, 'WAV 块越界');
      if (tag === 'fmt ') {
        requireThat(!format && size >= 16 && start + 16 <= filled, 'WAV fmt 块不完整');
        requireThat(head.readUInt16LE(start) === 1 && head.readUInt16LE(start + 14) === 16, '只支持 16 位 PCM');
        const channels = head.readUInt16LE(start + 2);
        const rate = head.readUInt32LE(start + 4);
        requireThat([1, 2].includes(channels) && rate >= 8000 && rate <= 48000, 'WAV 声道或采样率不受支持');
        requireThat(head.readUInt16LE(start + 12) === channels * 2, 'WAV 块对齐与声道不符');
        requireThat(head.readUInt32LE(start + 8) === rate * channels * 2, 'WAV 字节率与格式不符');
        format = { channels, rate };
      }
      if (tag === 'data') {
        requireThat(!dataLength, 'WAV 有多个数据块');
        requireThat(start < filled, 'WAV 数据块位置超出可扫描头部');
        dataOffset = start;
        dataLength = size;
      }
      offset = end + (size % 2);
      if (dataLength !== undefined && format) break;
    }
    requireThat(format && dataOffset !== undefined && dataLength > 0, 'WAV 缺少 fmt 或 data 块');
    const frameBytes = format.channels * 2;
    requireThat(dataLength % frameBytes === 0, 'WAV PCM 帧不完整');
    const frames = dataLength / frameBytes;
    requireThat(frames * 1000 <= format.rate * MAX_DURATION_MS, '单个声音最长 30 分钟');
    return { ...format, frames, dataOffset, dataLength, frameBytes };
  } finally {
    await handle.close();
  }
}

// 缓冲区需容纳一个输出秒块可能触及的全部源帧：最差情形为 16 kHz 输出引用
// 48 kHz 双声道源（3 倍帧率、每帧 4 字节），即 48000×4=192 KiB。
const SOURCE_BLOCK_BYTES = 192 * 1024;

// 每次只把用到的源帧读入一个有界缓冲区，从不加载整稿。
export class FrameReader {
  constructor(path, info, budget) {
    this.path = path;
    this.info = { ...info, frameBytes: info.frameBytes ?? info.channels * 2 };
    this.budget = budget;
    this.buffer = Buffer.allocUnsafe(SOURCE_BLOCK_BYTES);
    this.release = budget.hold(this.buffer, 'source-frames');
    this.base = -1;
    this.handle = null;
  }

  async open() { this.handle = await open(this.path, 'r'); }

  // 同步判断帧是否已在缓冲区内，避免逐帧 async 开销。
  contains(first, last) {
    const { frameBytes, frames } = this.info;
    first = Math.max(0, first);
    last = Math.min(frames - 1, last);
    const capacity = Math.floor(this.buffer.length / frameBytes);
    return this.base >= 0 && first >= this.base && last < this.base + capacity && last < frames;
  }

  // 确保帧 first..last（含端点）在缓冲区内；游标单调向前，不回退重读。
  async load(first, last) {
    if (this.contains(first, last)) return;
    const { frameBytes, frames } = this.info;
    first = Math.max(0, first);
    const capacity = Math.floor(this.buffer.length / frameBytes);
    const take = Math.min(capacity, frames - first);
    const bytes = take * frameBytes;
    const got = (await this.handle.read(this.buffer, 0, bytes, this.info.dataOffset + first * frameBytes)).bytesRead;
    requireThat(got === bytes, 'WAV 源帧读取不完整');
    this.base = first;
  }

  // 与旧实现相同的 16 位线性解码，返回 -1..1 浮点样本。
  sample(frame, channel) {
    const { channels, frameBytes } = this.info;
    channel = Math.min(channel, channels - 1);
    const index = (frame - this.base) * frameBytes + channel * 2;
    return this.buffer.readInt16LE(index) / 32768;
  }

  async close() {
    if (this.handle) await this.handle.close();
    this.handle = null;
    this.release();
  }
}
