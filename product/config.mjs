export const metadata = Object.freeze({
  "slug": "voice-pocket",
  "title": "留声隙",
  "tag": "对白与背景声混音校样",
  "port": 8743,
  "accent": "#f1a7a0",
  "asset": "audio/wav",
  "suffix": "wav",
  "version": 1
});

// Format descriptors shared by the freeze hand-off manifest. The monitor
// master stays 16-bit PCM; the two addend stems are 32-bit IEEE float so
// over-scale addend values survive without saturation.
export const formats = Object.freeze({
  mix: Object.freeze({ container: 'RIFF/WAVE', encoding: 'pcm16', formatTag: 1, bitsPerSample: 16, label: '16 位立体声 PCM WAV' }),
  voice: Object.freeze({ container: 'RIFF/WAVE', encoding: 'float32', formatTag: 3, bitsPerSample: 32, label: '32 位浮点立体声 WAV' }),
  bed: Object.freeze({ container: 'RIFF/WAVE', encoding: 'float32', formatTag: 3, bitsPerSample: 32, label: '32 位浮点立体声 WAV' }),
});
