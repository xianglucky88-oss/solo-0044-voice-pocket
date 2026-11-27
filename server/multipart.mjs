import { Buffer } from 'node:buffer';
import { requireThat } from './input.mjs';

const MAX_HEADER_CHARS = 16 * 1024;
const MAX_PREAMBLE = 4096;

function parseDisposition(headerText) {
  const disposition = {};
  for (const line of headerText.split('\r\n')) {
    const split = line.indexOf(':');
    if (split < 0) continue;
    const name = line.slice(0, split).trim().toLowerCase();
    const value = line.slice(split + 1).trim();
    if (name !== 'content-disposition') continue;
    for (const match of value.matchAll(/;\s*([\w-]+)="([^"]*)"/g)) disposition[match[1]] = match[2];
  }
  return disposition;
}

// 在 buffer 中查找 token；找不到时返回 token 前缀在尾部的最长长度，
// 以便把可能被 chunk 截断的边界保留在 carry 里。
function findOrPrefix(buffer, token) {
  const at = buffer.indexOf(token);
  if (at >= 0) return { at };
  let prefix = 0;
  const max = Math.min(token.length - 1, buffer.length);
  for (let len = max; len > 0; len--) {
    if (buffer.subarray(buffer.length - len).equals(token.subarray(0, len))) { prefix = len; break; }
  }
  return { at: -1, prefix };
}

// 流式 multipart/form-data：part 数据直接交给 sink 落盘或有界缓冲，从不拼接整份请求。
export async function parseMultipart(req, boundary, sinks, options = {}) {
  const maxFieldBytes = options.maxFieldBytes ?? 256 * 1024;
  const maxFileBytes = options.maxFileBytes ?? Number.MAX_SAFE_INTEGER;
  const delimiter = Buffer.from(`--${boundary}`);
  let carry = Buffer.alloc(0);
  let phase = 'preamble'; // preamble | boundary-tail | headers | body | done
  let current = null;
  let headerBytes = Buffer.alloc(0);
  let fieldSize = 0;

  async function writePart(buffer) {
    if (!buffer.length || !current) return;
    current.written += buffer.length;
    if (current.disposition.filename) requireThat(current.written <= maxFileBytes, '上传文件超过上限');
    else { fieldSize += buffer.length; requireThat(fieldSize <= maxFieldBytes, 'multipart 字段超过上限'); }
    await current.sink.write(buffer);
  }

  for await (const chunk of req) {
    carry = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    let advancing = true;
    while (advancing) {
      advancing = false;
      if (phase === 'done') {
        // 终止边界后只允许传输层 CRLF，可能被拆到多个 chunk，逐字节放行。
        for (const byte of carry) requireThat(byte === 0x0d || byte === 0x0a, 'multipart 结束标记后仍有数据');
        carry = Buffer.alloc(0);
        break;
      }
      if (phase === 'preamble') {
        const { at } = findOrPrefix(carry, delimiter);
        if (at < 0) {
          requireThat(carry.length <= MAX_PREAMBLE + delimiter.length, 'multipart 前导过长');
          break;
        }
        carry = carry.subarray(at + delimiter.length);
        phase = 'boundary-tail';
        advancing = true;
      } else if (phase === 'boundary-tail') {
        if (carry.length < 2) break;
        if (carry[0] === 0x2d && carry[1] === 0x2d) { phase = 'done'; carry = carry.subarray(2); advancing = true; }
        else {
          requireThat(carry[0] === 0x0d && carry[1] === 0x0a, 'multipart 边界格式无效');
          carry = carry.subarray(2);
          headerBytes = Buffer.alloc(0);
          phase = 'headers';
          advancing = true;
        }
      } else if (phase === 'headers') {
        const marker = Buffer.from('\r\n\r\n');
        const at = carry.indexOf(marker);
        if (at < 0) {
          // 保留可能构成 marker 前缀的尾部，其余并入已收头部。
          let keep = 0;
          for (let len = Math.min(marker.length - 1, carry.length); len > 0; len--) {
            if (carry.subarray(carry.length - len).equals(marker.subarray(0, len))) { keep = len; break; }
          }
          headerBytes = Buffer.concat([headerBytes, carry.subarray(0, carry.length - keep)]);
          requireThat(headerBytes.length <= MAX_HEADER_CHARS, 'multipart 头部过长');
          carry = carry.subarray(carry.length - keep);
          break;
        }
        headerBytes = Buffer.concat([headerBytes, carry.subarray(0, at)]);
        carry = carry.subarray(at + marker.length);
        const disposition = parseDisposition(headerBytes.toString('utf8'));
        requireThat(disposition.name, 'multipart 片段缺少名称');
        const sink = sinks[disposition.name];
        requireThat(sink, `multipart 包含未知片段 ${disposition.name}`);
        sink.setFields?.(disposition);
        current = { sink, disposition, written: 0 };
        phase = 'body';
        advancing = true;
      } else if (phase === 'body') {
        const { at } = findOrPrefix(carry, delimiter);
        if (at >= 0) {
          // 边界前固定有 CRLF（终止边界同样如此），正文取到 CRLF 之前。
          const dataEnd = at >= 2 && carry[at - 2] === 0x0d && carry[at - 1] === 0x0a ? at - 2 : at;
          await writePart(carry.subarray(0, dataEnd));
          carry = carry.subarray(at + delimiter.length);
          await current.sink.end?.();
          current = null;
          phase = 'boundary-tail';
          advancing = true;
        } else {
          // 未找到完整边界：尾部 CRLF + 完整边界长度内的任何字节都可能是边界的一部分，
          // 全部保留；只发出此前确定的正文。这样边界无论怎样被 chunk 切分都不会泄漏。
          const retain = Math.min(carry.length, delimiter.length + 2);
          const safe = carry.length - retain;
          if (safe > 0) {
            await writePart(carry.subarray(0, safe));
            carry = carry.subarray(safe);
          }
        }
      }
    }
  }
  requireThat(phase === 'done', 'multipart 请求不完整');
}

export function boundaryOf(contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? '');
  const boundary = match?.[1] ?? match?.[2]?.trim();
  requireThat(boundary && boundary.length <= 70, '缺少 multipart 边界');
  return boundary;
}
