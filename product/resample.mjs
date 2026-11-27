// 短稿路径：wave 对象持有全部样本，按游标做线性插值。
export function resample(wave, cursor, channel, limit) {
  cursor=Math.min(limit,cursor);
  const i=Math.floor(cursor), j=Math.min(i+1,limit), t=cursor-i;
  channel=Math.min(channel,wave.channels-1);
  return wave.sample(i,channel)*(1-t)+wave.sample(j,channel)*t;
}

// 长稿路径同步插值；renderBusChunk 会先预取覆盖整个输出块的源帧。
export function resampleStream(reader, cursor, channel, limit) {
  cursor=Math.min(limit,cursor);
  const i=Math.floor(cursor), j=Math.min(i+1,limit), t=cursor-i;
  channel=Math.min(channel,reader.info.channels-1);
  return reader.sample(i,channel)*(1-t)+reader.sample(j,channel)*t;
}
