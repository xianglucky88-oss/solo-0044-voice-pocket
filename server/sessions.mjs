import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { makeBudget } from '../product/budget.mjs';
import { normalizeSession } from '../product/long-document.mjs';
import { renderSession } from '../product/stream-mix.mjs';
import { WAVE_HEADER } from '../product/wave-stream-write.mjs';
import { InputError } from './input.mjs';

const SESSION_ID = /^[a-f0-9]{32}$/;

// 接收期：每个上传原录音直接落入自己的临时文件，内存里只保留流的活动写缓冲。
function fileSink(path, budget) {
  let stream = null;
  let ended = false;
  const write = buffer => new Promise((resolve, reject) => {
    if (!stream) stream = createWriteStream(path, { flags: 'wx' });
    const release = budget.retain(buffer.length, 'upload-buffer');
    stream.write(buffer, error => {
      release();
      if (error) reject(error); else resolve();
    });
  });
  return {
    setFields() {},
    write,
    end() {
      if (ended || !stream) return Promise.resolve();
      ended = true;
      return new Promise((resolve, reject) => stream.end(error => error ? reject(error) : resolve()));
    },
  };
}

function fieldSink() {
  const chunks = [];
  return {
    setFields() {},
    async write(buffer) { chunks.push(buffer); },
    async end() {},
    value() { return Buffer.concat(chunks).toString('utf8'); },
  };
}

// 试听入口仅在本次服务运行期间有效：注册表在内存，重启清空并重建临时目录。
export async function openSessions(directory) {
  await rm(directory, { force: true, recursive: true });
  await mkdir(directory, { recursive: true });
  const registry = new Map();

  return {
    directory,
    // spool: multipart 已落盘的临时目录；parts 为字段名 -> 该目录内的源文件路径。
    // 本函数接管 spool：成功时把源文件移入会话目录，失败或结束都清理临时目录。
    async create(spool, parts, documentText) {
      let payload;
      try {
        payload = JSON.parse(documentText);
      } catch {
        throw new InputError('正文不是有效的 JSON', 400);
      }
      const id = randomUUID().replace(/-/g, '');
      const dir = join(directory, id);
      await mkdir(dir, { recursive: true });
      const renderBudget = makeBudget('长稿生成');
      let document;
      try {
        document = await normalizeSession(payload, async reference => {
          if (typeof reference !== 'string' || !reference.startsWith('part:')) {
            throw new InputError('长稿片段必须引用上传的原录音', 422);
          }
          const field = reference.slice(5);
          const spoolPath = parts[field];
          if (!spoolPath) throw new InputError(`找不到上传片段 ${field}`, 422);
          // 同盘 rename 是原子的，源文件此后归会话目录所有。
          const target = join(dir, `source-${field}.wav`);
          await rename(spoolPath, target);
          return target;
        });
      } catch (error) {
        await rm(dir, { force: true, recursive: true });
        throw error;
      }
      const wavPath = join(dir, 'proof.wav');
      const summary = await renderSession(document, wavPath, renderBudget);
      const handle = await open(wavPath, 'r');
      try {
        const stat = await handle.stat();
        if (stat.size !== WAVE_HEADER + summary.frames * 4) throw new Error('校样 WAV 字节数与帧计数不一致');
        const session = {
          id, document, summary, wavPath, size: stat.size,
          createdAt: Date.now(), budget: { render: renderBudget.snapshot() },
        };
        registry.set(id, session);
        return session;
      } finally {
        await handle.close();
      }
    },
    async load(id) {
      if (!SESSION_ID.test(id)) throw new InputError('试听入口不存在', 404);
      const session = registry.get(id);
      if (!session) throw new InputError('试听入口不存在或已随服务结束失效', 404);
      return session;
    },
    async recent() {
      return [...registry.values()].sort((a, b) => b.createdAt - a.createdAt)
        .map(({ id, createdAt, summary }) => ({ id, createdAt, summary }));
    },
    readStream(id, start, end) {
      const session = registry.get(id);
      if (!session) throw new InputError('试听入口不存在或已随服务结束失效', 404);
      return createReadStream(session.wavPath, { start, end });
    },
    async shutdown() {
      registry.clear();
      await rm(directory, { force: true, recursive: true });
    },
  };
}

export { fileSink, fieldSink };
