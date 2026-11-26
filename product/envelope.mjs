import { amplitude } from './level.mjs';

export function envelope(detector,count,rate,{depth,attack,release}) {
  const floor=amplitude(-depth), span=1-floor;
  const down=attack ? span/(rate*attack/1000) : span;
  const up=release ? span/(rate*release/1000) : span;
  const steps=new Float64Array(count);
  let gain=1;
  for(let i=0;i<count;i++) {
    gain=detector.flags[Math.floor(i/detector.window)] ? Math.max(floor,gain-down) : Math.min(1,gain+up);
    steps[i]=gain;
  }
  return steps;
}

// 每个分带检测结果各走一条独立包络；方向反转时自然从当前 gain 接续。
export function bandEnvelopes(detections,count,rate,duck) {
  return detections.map(detection=>envelope(detection,count,rate,duck));
}

export const bandEnvelope = bandEnvelopes;
export const envelopesForBands = bandEnvelopes;
export const multibandEnvelope = bandEnvelopes;

// 任一带在该采样点的最小增益，用于波形概览等单曲线展示。
export function combineBandGains(gains,count) {
  const combined=new Float64Array(count);
  for(let i=0;i<count;i++) {
    let value=1;
    for(const gain of gains) value=Math.min(value,gain[i]);
    combined[i]=value;
  }
  return combined;
}

export const envelopes = bandEnvelopes;
