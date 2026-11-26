import assert from 'node:assert/strict';
import { decodeWave } from '../product/wave-read.mjs';
import { encodeWave } from '../product/wave-write.mjs';

const wave=(n,signal)=>encodeWave(Float64Array.from({length:n},(_,i)=>signal(i)),null,8000).toString('base64');
const track=(id,bus,wav,details={})=>({id,bus,wav,start:0,trim:0,length:100,gain:0,pan:0,...details});
const session=(tracks,duck={})=>({id:'proof',duration:200,rate:16000,tracks,duck:{threshold:-30,depth:12,attack:0,release:0,...duck}});

// Four-channel field takes arrive as WAVE_FORMAT_EXTENSIBLE with a 16-bit
// container and 16 valid bits. This builder writes exactly that layout so the
// reader is exercised through the real route. `signal(frame,channel)` gets
// 0-based positions: channel 0 is original channel 1.
const PCM_SUBFORMAT=Buffer.from([0x01,0x00,0x00,0x00,0x00,0x00,0x10,0x00,0x80,0x00,0x00,0xaa,0x00,0x38,0x9b,0x71]);
export function fieldWave(frames,rate,signal,{bits=16,valid=16,subformat=PCM_SUBFORMAT,channels=4,truncate=0,formatTag=0xFFFE}={}) {
  const bytesPerSample=bits/8, data=Buffer.alloc(frames*channels*bytesPerSample-truncate);
  for(let i=0;i<frames;i++) for(let c=0;c<channels;c++) {
    const offset=(i*channels+c)*bytesPerSample;
    if(offset+bytesPerSample<=data.length) data.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(signal(i,c)*32768))),offset);
  }
  const fmt=Buffer.alloc(40);
  fmt.writeUInt16LE(formatTag,0); fmt.writeUInt16LE(channels,2); fmt.writeUInt32LE(rate,4);
  fmt.writeUInt32LE(rate*channels*bytesPerSample,8); fmt.writeUInt16LE(channels*bytesPerSample,12);
  fmt.writeUInt16LE(bits,14); fmt.writeUInt16LE(22,16); fmt.writeUInt16LE(valid,18);
  fmt.writeUInt32LE(0,20); subformat.copy(fmt,24);
  const bytes=Buffer.alloc(12+8+40+8+data.length);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length-8,4); bytes.write('WAVE',8);
  bytes.write('fmt ',12); bytes.writeUInt32LE(40,16); fmt.copy(bytes,20);
  bytes.write('data',60); bytes.writeUInt32LE(data.length,64); data.copy(bytes,68);
  return bytes.toString('base64');
}

// The spec's worked take: a 48 kHz four-channel recording trimmed 100 ms in and
// played 600 ms. In the interleaved frame the four channels are the backup mic
// (1), the ambience right side (2), the lavalier (3) and the ambience left side
// (4). After the trim the backup mic only peaks in the front 200 ms, the lav
// only in the 250–450 ms middle, and the ambience sides carry steady,
// sub-threshold tones.
export const fieldRate=48000, fieldSourceMs=800, fieldTrim=100, fieldLength=600;
export const fieldFrames=fieldRate*fieldSourceMs/1000;
const inside=(i,from,to)=>i>=from*fieldRate/1000 && i<to*fieldRate/1000;
export const fieldTake=(overrides={})=>fieldWave(fieldFrames,fieldRate,(i,c)=>{
  if(c===0) return inside(i,100,300) ? .5 : 0;   // backup mic
  if(c===1) return .04;                          // ambience right
  if(c===2) return inside(i,350,550) ? .5 : 0;   // lavalier
  return .06;                                    // ambience left
},{...overrides});

// Two clips from the one take: centered lavalier dialogue (channel 3) and the
// centered ambience bed with channel 4 on the left and channel 2 on the right.
export const fieldDocument=({reference,channels=[3],bed=[4,2],trim=fieldTrim,length=fieldLength,duck={}}={})=>({
  id:'field-take',duration:600,rate:24000,
  tracks:[{id:'lav',bus:'voice',wav:fieldTake(),start:0,trim,length,gain:0,pan:0,channels,
      ...(reference===undefined?{}:{reference})},
    {id:'ambience',bus:'bed',wav:fieldTake(),start:0,trim,length,gain:0,pan:0,channels:bed}],
  duck:{threshold:-20,depth:20,attack:0,release:0,...duck},
});

export function checks({document,preview,rejected}) {
  const decode=async doc=>decodeWave((await preview(doc)).base64);
  const rms=(pcm,from,to,channel)=>{
    let square=0;
    for(let i=from;i<to;i++) square+=pcm.sample(i,channel)**2;
    return Math.sqrt(square/(to-from));
  };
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
    channels:async()=>{
      // The 48 kHz four-channel take trims to 600 ms and resamples to a 24 kHz
      // stereo proof; channel numbers follow frame storage order.
      const pcm=await decode(fieldDocument());
      assert.equal(pcm.rate,24000); assert.equal(pcm.frames,14400); assert.equal(pcm.channels,2);
      const front=2400, middle=7200; // 100 ms and 300 ms in the program

      // Without a reference the lavalier (channel 3) carries detection, so only
      // the middle 200 ms triggers; the bed stays open in front.
      const plain=await preview(fieldDocument());
      assert.equal(plain.summary.activeWindows,20);
      assert.equal(plain.summary.overview[16][2],1);          // ~50 ms: bed open
      assert.ok(plain.summary.overview[100][2]<.11);          // ~300 ms: ducked
      // Monitoring is only lav plus ambience: in front the output is the
      // ambience (channel 4 left, channel 2 right), never the backup mic.
      assert.ok(Math.abs(pcm.sample(front,0)-.06)<.002);
      assert.ok(Math.abs(pcm.sample(front,1)-.04)<.002);
      assert.ok(pcm.sample(middle,0)>.30);

      // Channel 1 as the detection reference moves the trigger to the front
      // 200 ms. Detection uses the backup mic only; the mix still hears just the
      // lavalier and ambience, and the reference stays silent in the output.
      const referenced=await preview(fieldDocument({reference:1}));
      assert.equal(referenced.summary.activeWindows,20);
      assert.ok(referenced.summary.overview[100][2]===1);     // 300 ms: bed open
      assert.ok(referenced.summary.overview[16][2]<.11);       // 50 ms: ducked
      const audio=await decode(fieldDocument({reference:1}));
      assert.ok(audio.sample(front,0)<.01 && audio.sample(front,1)<.01);
      assert.ok(audio.sample(middle,0)>.30);

      // Swapping channels 4 and 2 only swaps the ambience sides; the trigger
      // and the dialogue are unchanged.
      const swapped=await decode(fieldDocument({bed:[2,4]}));
      assert.ok(Math.abs(swapped.sample(front,0)-.04)<.002);
      assert.ok(Math.abs(swapped.sample(front,1)-.06)<.002);
      const swappedSummary=await preview(fieldDocument({bed:[2,4]}));
      assert.equal(swappedSummary.summary.activeWindows,20);
      assert.ok(swappedSummary.summary.overview[100][2]<.11);

      // A single-channel route uses the equal-power mono pan law; a two-channel
      // route uses the original stereo balance, so a centered pair keeps the
      // two source levels on their own sides.
      const dry=(tracks)=>({id:'laws',duration:600,rate:24000,tracks,
        duck:{threshold:-60,depth:0,attack:0,release:0}});
      const mono=await decode(dry([{id:'lav',bus:'voice',wav:fieldTake(),start:0,trim:fieldTrim,length:fieldLength,
        gain:0,pan:0,channels:[3]}]));
      assert.ok(Math.abs(mono.sample(middle,0)-.5/Math.SQRT2)<.002);
      assert.ok(Math.abs(mono.sample(middle,1)-.5/Math.SQRT2)<.002);
      const balanced=await decode(dry([{id:'ambience',bus:'bed',wav:fieldTake(),start:0,trim:fieldTrim,length:fieldLength,
        gain:0,pan:0,channels:[4,2]}]));
      assert.ok(Math.abs(balanced.sample(middle,0)-.06)<.002);
      assert.ok(Math.abs(balanced.sample(middle,1)-.04)<.002);

      // All dialogue clips still sum into the one detection bus and compare
      // against the shared threshold: two sub-threshold takes trigger together.
      const quiet=fieldWave(fieldRate,fieldRate,(_,c)=>c===2?.08:.02);
      const summed=await preview({id:'summed',duration:600,rate:24000,
        tracks:[{id:'a',bus:'voice',wav:quiet,start:0,trim:0,length:600,gain:0,pan:0,channels:[3]},
          {id:'b',bus:'voice',wav:quiet,start:0,trim:0,length:600,gain:0,pan:0,channels:[3]}],
        duck:{threshold:-20,depth:6,attack:0,release:0}});
      const alone=await preview({id:'alone',duration:600,rate:24000,
        tracks:[{id:'a',bus:'voice',wav:quiet,start:0,trim:0,length:600,gain:0,pan:0,channels:[3]}],
        duck:{threshold:-20,depth:6,attack:0,release:0}});
      assert.equal(alone.summary.activeWindows,0);
      assert.equal(summed.summary.activeWindows,60);

      // A missing channel, a repeated pair, a same-channel reference, a bed
      // reference, a four-channel take without a route, and a non-16-bit or
      // incomplete container are all rejected before anything is replaced.
      await rejected(fieldDocument({channels:[5]}));
      await rejected(fieldDocument({reference:5}));
      await rejected(fieldDocument({reference:3}));
      await rejected(fieldDocument({bed:[4,4]}));
      await rejected({...fieldDocument(),tracks:[{...fieldDocument().tracks[1],reference:1}]});
      await rejected({id:'bare',duration:600,rate:24000,duck:{threshold:-20,depth:20,attack:0,release:0},
        tracks:[{id:'lav',bus:'voice',wav:fieldTake(),start:0,trim:fieldTrim,length:fieldLength,gain:0,pan:0}]});
      await rejected({...fieldDocument(),tracks:[{...fieldDocument().tracks[0],wav:fieldTake({bits:24,valid:24})}]});
      await rejected({...fieldDocument(),tracks:[{...fieldDocument().tracks[0],wav:fieldTake({valid:20})}]});
      await rejected({...fieldDocument(),tracks:[{...fieldDocument().tracks[0],wav:fieldTake({truncate:2})}]});
      // A float subformat is a format mismatch even if the container is 16-bit.
      const floatTake=fieldTake({subformat:Buffer.from([0x03,0x00,0x00,0x00,0x00,0x00,0x10,0x00,0x80,0x00,0x00,0xaa,0x00,0x38,0x9b,0x71])});
      await rejected({...fieldDocument(),tracks:[{...fieldDocument().tracks[0],wav:floatTake}]});
      // A classic 16-bit integer fmt block with four channels reads the same
      // samples as the WAVE_FORMAT_EXTENSIBLE layout.
      const plainTake=fieldTake({formatTag:1});
      const classic=await preview({...fieldDocument(),tracks:[{...fieldDocument().tracks[0],wav:plainTake}]});
      assert.equal(classic.summary.activeWindows,20);

      // Mono and stereo takes keep their historical shape and pan laws.
      const legacy=session([track('voice','voice',wave(800,()=>.4),{pan:-1})]);
      const legacyShape=await preview(legacy);
      assert.equal(legacyShape.summary.activeWindows,10);
      assert.equal(decodeWave(legacyShape.base64).frames,3200);
      assert.equal(decodeWave(legacyShape.base64).sample(100,0)>.39,true);
    },
  };
}
