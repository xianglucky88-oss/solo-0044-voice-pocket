import { resample } from './resample.mjs';
import { decodeWave } from './wave-read.mjs';
import { stereoBalance } from './level.mjs';
import { alignment } from './align.mjs';

export function buses(document) {
  const { rate,duration,tracks }=document;
  const count=duration*rate/1000;
  const buffers=()=>[new Float64Array(count),new Float64Array(count)];
  const result={voice:buffers(),bed:buffers()};
  for (const track of tracks) {
    const wave=decodeWave(track.wav), gains=stereoBalance(track.gain,track.pan,wave.channels===1);
    const start=track.start*rate/1000, end=start+track.length*rate/1000;
    // Unmarked tracks keep their original trim at unity speed. Marked tracks
    // share one constant speed and a source start chosen from their marks, and
    // never sample past the authorized recording range.
    const fit=alignment(track);
    const sourceStart=fit?fit.sourceStart:track.trim;
    const speed=fit?fit.speed:1;
    const sourceEnd=fit?track.source.to:track.trim+track.length;
    // The last frame whose sampling instant still lies strictly inside the
    // half-open authorized stretch; nothing past the right boundary is read.
    const limit=Math.min(wave.frames-1,Math.ceil(sourceEnd*wave.rate/1000)-1);
    for (let i=start;i<end;i++) {
      const cursor=(sourceStart+(i-start)*1000/rate*speed)*wave.rate/1000;
      for (let c=0;c<2;c++) result[track.bus][c][i]+=resample(wave,cursor,c,limit)*gains[c];
    }
  }
  return result;
}
