import { mix } from './mix.mjs';
import { encodeFloatWave } from './wave-write.mjs';

// Build the two frozen addend stems (actual mixed dialogue and the ducked
// bed) as 32-bit float stereo WAV bytes, plus the raw Float64 addends.
export function buildStems(document) {
  const mixed = mix(document);
  const voice = encodeFloatWave(mixed.voice[0], mixed.voice[1], document.rate, 32);
  const bed = encodeFloatWave(mixed.bed[0], mixed.bed[1], document.rate, 32);
  return {
    voice,
    bed,
    voiceBytes: voice,
    bedBytes: bed,
    voiceBuffers: mixed.voice,
    bedBuffers: mixed.bed,
    rate: document.rate,
    frames: mixed.left.length,
    channels: 2,
  };
}

export const renderStems = buildStems;
export const stems = buildStems;
export function stemWaves(document) {
  const result = buildStems(document);
  return { voice: result.voice, bed: result.bed };
}

export default buildStems;
