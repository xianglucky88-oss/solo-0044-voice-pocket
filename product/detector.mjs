export function detect([left,right],rate,threshold) {
  const window=rate/100; // 10 ms RMS windows
  const flags=new Uint8Array(Math.ceil(left.length/window));
  for(let k=0;k<flags.length;k++) {
    const start=k*window,end=Math.min(start+window,left.length);
    let square=0;
    for(let i=start;i<end;i++) square+=(left[i]**2+right[i]**2)/2;
    flags[k]=square/(end-start)>=threshold**2 ? 1 : 0;
  }
  return { flags,window };
}

// 分带检测的实现位于 bands.mjs；这里再导出，方便从 detector 模块取用。
export {
  detectBand,
  detectBands,
  bandDetect,
  bandLevels,
  splitBands,
  rmsStereo as bandRms,
} from './bands.mjs';
