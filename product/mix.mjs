import { buses } from './buses.mjs';
import { amplitude } from './level.mjs';
import { detect } from './detector.mjs';
import { envelope } from './envelope.mjs';
import { mixLoop } from './loop.mjs';
import { overview, peaks } from './meters.mjs';

export function mix(document, options = {}) {
  const loopSelection = options.loop === true ? (options.selection ?? options) : options.loop ?? document.loop;
  if (loopSelection) {
    const start = options.startMs ?? options.start ?? loopSelection.start ?? loopSelection.startMs ?? loopSelection[0];
    const end = options.endMs ?? options.end ?? loopSelection.end ?? loopSelection.endMs ?? loopSelection[1];
    return mixLoop(document,start,end);
  }

  const { voice,bed }=buses(document), [left,right]=voice;
  const detection=detect(voice,document.rate,amplitude(document.duck.threshold));
  const gain=envelope(detection,left.length,document.rate,document.duck);
  for(let i=0;i<left.length;i++) { left[i]+=bed[0][i]*gain[i]; right[i]+=bed[1][i]*gain[i]; }
  return {left,right,report:{...peaks(left,right),overview:overview(left,right,gain),
    activeWindows:detection.flags.reduce((total,flag)=>total+flag,0)}};
}

export * from './loop.mjs';
