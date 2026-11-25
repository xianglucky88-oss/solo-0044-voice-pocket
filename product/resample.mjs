export function resample(wave, cursor, channel, limit) {
  cursor=Math.min(limit,cursor);
  const i=Math.floor(cursor), j=Math.min(i+1,limit), t=cursor-i;
  channel=Math.min(channel,wave.channels-1);
  return wave.sample(i,channel)*(1-t)+wave.sample(j,channel)*t;
}
