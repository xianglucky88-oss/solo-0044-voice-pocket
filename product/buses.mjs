import { resample } from './resample.mjs';
import { decodeWave } from './wave-read.mjs';
import { stereoBalance } from './level.mjs';

export function buses(document, include=()=>true) {
  const { rate,duration,tracks }=document;
  const count=duration*rate/1000;
  const buffers=()=>[new Float64Array(count),new Float64Array(count)];
  const result={voice:buffers(),bed:buffers()};
  for (const track of tracks) {
    if (!include(track)) continue;
    const wave=decodeWave(track.wav), gains=stereoBalance(track.gain,track.pan,wave.channels===1);
    const start=track.start*rate/1000, end=start+track.length*rate/1000;
    const sourceEnd=Math.min(wave.frames-1,Math.ceil((track.trim+track.length)*wave.rate/1000)-1);
    for (let i=start;i<end;i++) {
      const cursor=(track.trim+(i-start)*1000/rate)*wave.rate/1000;
      for (let c=0;c<2;c++) result[track.bus][c][i]+=resample(wave,cursor,c,sourceEnd)*gains[c];
    }
  }
  return result;
}
