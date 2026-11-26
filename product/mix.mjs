import { buses } from './buses.mjs';
import { amplitude } from './level.mjs';
import { detect } from './detector.mjs';
import { envelope } from './envelope.mjs';
import { overview, peaks } from './meters.mjs';

export function mix(document) {
  const { voice,bed,detection }=buses(document), [left,right]=voice;
  // All dialogue clips sum into one detection bus and compare against the one
  // shared threshold. A clip with a reference channel contributes that channel
  // there instead of its audible signal; the reference never reaches `voice`.
  const policy=detect(detection,document.rate,amplitude(document.duck.threshold));
  const gain=envelope(policy,left.length,document.rate,document.duck);
  for(let i=0;i<left.length;i++) { left[i]+=bed[0][i]*gain[i]; right[i]+=bed[1][i]*gain[i]; }
  return {left,right,report:{...peaks(left,right),overview:overview(left,right,gain),
    activeWindows:policy.flags.reduce((total,flag)=>total+flag,0)}};
}
