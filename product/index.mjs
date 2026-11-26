import { encodeWave, encodeFloatWave } from './wave-write.mjs';
import { mix } from './mix.mjs';
import { peaks } from './meters.mjs';
export { metadata, formats } from './config.mjs';
export { normalize } from './document.mjs';
export { demo } from './demo.mjs';

export function render(document) {
  const { left,right,voice,bed,report }=mix(document);
  const bytes=encodeWave(left,right,document.rate);
  // Float stems retain the original bus addend levels, including over-scale
  // values; both are stereo and span the full program frame count from zero.
  const voiceBytes=encodeFloatWave(voice[0],voice[1],document.rate,32);
  const bedBytes=encodeFloatWave(bed[0],bed[1],document.rate,32);
  const stemPeaks={voice:peaks(voice[0],voice[1]),bed:peaks(bed[0],bed[1])};
  const summary={id:document.id,rate:document.rate,duration:document.duration,frames:left.length,...report,stemPeaks};
  const stemMeta={rate:document.rate,frames:left.length,channels:2};
  return {
    bytes,
    summary,
    voiceBytes,
    bedBytes,
    // Byte aliases for direct callers/checks.
    voice: voiceBytes,
    bed: bedBytes,
    dialogueBytes: voiceBytes,
    dialogBytes: voiceBytes,
    duckedBedBytes: bedBytes,
    masterBytes: bytes,
    assetBytes: bytes,
    stemMeta,
    // Convenience aggregates used by the server and any direct callers.
    artifacts:{mix:bytes,asset:bytes,master:bytes,voice:voiceBytes,bed:bedBytes,dialogue:voiceBytes},
    stems:{voice:voiceBytes,bed:bedBytes,...stemMeta},
  };
}
