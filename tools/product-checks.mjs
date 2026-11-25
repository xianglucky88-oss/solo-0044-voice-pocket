import assert from 'node:assert/strict';
import { decodeWave } from '../product/wave-read.mjs';
import { encodeWave } from '../product/wave-write.mjs';

const wave=(n,signal)=>encodeWave(Float64Array.from({length:n},(_,i)=>signal(i)),null,8000).toString('base64');
const track=(id,bus,wav,details={})=>({id,bus,wav,start:0,trim:0,length:100,gain:0,pan:0,...details});
const session=(tracks,duck={})=>({id:'proof',duration:200,rate:16000,tracks,duck:{threshold:-30,depth:12,attack:0,release:0,...duck}});

export function checks({document,preview,rejected}) {
  return {
    proof:async()=>{
      const result=await preview(), pcm=decodeWave(result.base64);
      assert.equal(pcm.rate,24000);assert.equal(pcm.frames,96000);assert.equal(pcm.channels,2);
      assert.ok(result.summary.activeWindows>0);
      assert.ok(result.summary.overview.some(row=>row[2]<.5));
      assert.equal(result.summary.clips,0);
    },
    trim:async()=>{
      const t=track('staged','bed',wave(1600,i=>i>=800?.4:0),{start:50,trim:100,pan:-1});
      const pcm=decodeWave((await preview(session([t]))).base64);
      assert.equal(pcm.sample(799,0),0);assert.ok(pcm.sample(800,0)>.39);assert.equal(pcm.sample(800,1),0);
      assert.equal(pcm.sample(2400,0),0);
      await rejected(session([{...t,trim:101}]));
    },
    duck:async()=>{
      const bed=track('bed','bed',wave(1600,()=>.3),{length:200}), voice=track('voice','voice',wave(800,()=>.4),{pan:-1});
      const mix=await preview(session([bed,voice]));const pcm=decodeWave(mix.base64);
      assert.ok(pcm.sample(100,1)<.06);assert.ok(pcm.sample(1700,1)>.20);assert.equal(mix.summary.activeWindows,10);
      assert.equal((await preview(session([bed]))).summary.activeWindows,0);
    },
    slew:async()=>{
      const bed=track('bed','bed',wave(1600,()=>.3),{length:200}), voice=track('voice','voice',wave(800,()=>.4),{pan:-1});
      const pcm=decodeWave((await preview(session([bed,voice],{attack:30,release:30}))).base64);
      assert.ok(pcm.sample(0,1)>pcm.sample(400,1));assert.ok(pcm.sample(1600,1)<pcm.sample(1950,1));
      await rejected(session([bed,voice],{attack:-1}));
    },
    clipping:async()=>{
      const t=track('hot','bed',wave(800,()=>.9),{pan:-1,gain:8});
      const result=await preview(session([t]));
      assert.equal(result.summary.clips,1600);assert.ok(result.summary.leftPeak>1);
      assert.equal(decodeWave(result.base64).sample(10,0),32767/32768);
      await rejected({...document,tracks:[{...document.tracks[0],wav:'AAAA'}]});
    },
  };
}
