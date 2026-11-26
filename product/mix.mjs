import { buses } from './buses.mjs';
import { amplitude } from './level.mjs';
import { detect } from './detector.mjs';
import { envelope } from './envelope.mjs';
import { overview, peaks } from './meters.mjs';
import { alignment } from './align.mjs';

function alignments(tracks) {
  return tracks.flatMap(track => {
    const fit = alignment(track);
    if (!fit) return [];
    return [{
      id: track.id, speed: fit.speed, sourceStart: fit.sourceStart, sourceEnd: fit.sourceEnd,
      marks: track.sync.map(mark => ({ source: mark.source, program: track.start + (mark.source - fit.sourceStart) / fit.speed })),
    }];
  });
}

export function mix(document) {
  const { voice,bed }=buses(document), [left,right]=voice;
  const detection=detect(voice,document.rate,amplitude(document.duck.threshold));
  const gain=envelope(detection,left.length,document.rate,document.duck);
  for(let i=0;i<left.length;i++) { left[i]+=bed[0][i]*gain[i]; right[i]+=bed[1][i]*gain[i]; }
  return {left,right,report:{...peaks(left,right),overview:overview(left,right,gain),
    activeWindows:detection.flags.reduce((total,flag)=>total+flag,0),alignments:alignments(document.tracks)}};
}
