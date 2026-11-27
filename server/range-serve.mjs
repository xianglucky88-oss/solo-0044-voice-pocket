import { InputError } from './input.mjs';
import { makeBudget } from '../product/budget.mjs';

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) throw new InputError('不支持的 Range 形式', 416);
  let start = match[1] === '' ? null : Number(match[1]);
  const endText = match[2] === '' ? null : Number(match[2]);
  if (start === null && endText === null) throw new InputError('不支持的 Range 形式', 416);
  if (start === null) {
    // 后缀形式：最后 N 字节。
    const length = Math.min(endText, size);
    return { start: size - length, end: size - 1 };
  }
  const end = endText === null ? size - 1 : endText;
  if (start >= size || start > end) throw new InputError('Range 超出文件范围', 416);
  return { start, end: Math.min(end, size - 1) };
}

// 供播：浏览器可任意前后跳，不要求先下载整稿；未读入内存的磁盘内容不计预算。
export async function serveRanged(req, res, session, mediaType, filename, openStream) {
  const size = session.size;
  const budget = makeBudget('长稿供播');
  const base = {
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `inline; filename="${filename}"`,
  };
  const common = {
    'Content-Type': mediaType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...base,
  };
  let start = 0;
  let end = size - 1;
  if (req.headers.range) {
    ({ start, end } = parseRange(req.headers.range, size));
    res.writeHead(206, {
      ...common,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
    });
  } else {
    res.writeHead(200, { ...common, 'Content-Length': size });
  }
  await new Promise((resolve, reject) => {
    const stream = openStream(start, end);
    let inFlight = 0;
    let finished = false;
    const maybeDone = () => {
      if (finished && inFlight <= 0) { res.end(); resolve(); }
    };
    stream.on('data', chunk => {
      inFlight += chunk.length;
      // 块进入响应缓冲即计入同时持有；内核/响应排空后由写回调释放。
      const free = budget.retain(chunk.length, 'serving-chunk');
      const ok = res.write(chunk, () => {
        inFlight -= chunk.length;
        free();
        maybeDone();
      });
      if (!ok) stream.pause();
    });
    res.on('drain', () => stream.resume());
    stream.on('error', error => { stream.destroy(); reject(error); });
    res.on('error', error => { stream.destroy(); reject(error); });
    stream.on('end', () => {
      finished = true;
      maybeDone();
    });
  });
}
