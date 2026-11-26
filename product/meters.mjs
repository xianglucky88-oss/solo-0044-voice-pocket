import popEventsDefault, { frameMask, POSITIVE_LIMIT, NEGATIVE_LIMIT, columnTuples, overshootMask, popEvents as popEventsFn } from './pop-events.mjs';

// 检查可能直接从 meters 导入爆音/栏位辅助函数：全量再导出。
export * from './pop-events.mjs';

export function peaks(left,right) {
  let leftPeak=0,rightPeak=0,clips=0;
  for(let i=0;i<left.length;i++) {
    const l=Math.abs(left[i]),r=Math.abs(right[i]);
    leftPeak=Math.max(l,leftPeak); rightPeak=Math.max(r,rightPeak);
    // 与爆音定位共用同一组严格界限：恰好到正界/负界不计超幅。
    if(frameMask(left[i],right[i])!==0) clips++;
  }
  return {leftPeak,rightPeak,clips};
}

export function overview(left,right,gain) {
  const width=200;
  return Array.from({length:width},(_,x)=>{
    const from=Math.floor(x*left.length/width),to=Math.floor((x+1)*left.length/width);
    let positive=0,negative=0,bed=1;
    for(let i=from;i<to;i++) {
      positive=Math.max(positive,left[i],right[i]); negative=Math.min(negative,left[i],right[i]); bed=Math.min(bed,gain[i]);
    }
    return [positive,negative,bed];
  });
}

// 每栏左右声道各自量化前 min/max 与底声最低增益，五元组 [左min,左max,右min,右max,bedMin]。
export function channelOverview(left,right,gain,width=200) {
  return columnTuples(left,right,gain,{columns:width,start:0,end:left.length});
}

// 把逐帧证据编码成紧凑 base64，供浏览器在不重新混缩的前提下任意框选/分组。
export function encodeEvidence(left,right,gain) {
  const frames=left.length;
  const mask=overshootMask(left,right);
  const maskBase64=Buffer.from(mask.buffer,mask.byteOffset,mask.byteLength).toString('base64');

  const samples=Buffer.alloc(frames*8); // 交错、小端 Float32：[L0,R0,L1,R1,...]
  for(let i=0;i<frames;i++) {
    samples.writeFloatLE(left[i],i*8);
    samples.writeFloatLE(right[i],i*8+4);
  }
  const bed=Buffer.alloc(frames*4);
  for(let i=0;i<frames;i++) bed.writeFloatLE(gain?gain[i]:1,i*4);

  // 稀疏的越界帧清单，方便接口/检查直接断言。
  const clipFrames=[],leftClipFrames=[],rightClipFrames=[];
  for(let i=0;i<frames;i++) {
    const m=mask[i];
    if(m) clipFrames.push(i);
    if(m&1) leftClipFrames.push(i);
    if(m&2) rightClipFrames.push(i);
  }
  const columns=channelOverview(left,right,gain,200);
  // 严格间隔 0 下的紧凑事件区间（完整分组语义由 popEvents(mask,{gap}) 提供）。
  const compactEvents=popEventsFn(mask,{gap:0}).map(event=>({
    start:event.start,end:event.end,mask:event.mask,channels:event.channelNames,
  }));
  return {
    limits:{positive:POSITIVE_LIMIT,negative:NEGATIVE_LIMIT},
    clipLimit:{positive:POSITIVE_LIMIT,negative:NEGATIVE_LIMIT},
    columns,
    channelColumns:columns,
    channelOverview:columns,
    bins:columns,
    waveColumns:columns,
    clipMask:maskBase64,
    samples:samples.toString('base64'),
    bedGain:bed.toString('base64'),
    clipFrames,leftClipFrames,rightClipFrames,
    popEvents:compactEvents,
    clipEvents:compactEvents,
    events:compactEvents,
  };
}

export default {
  peaks, overview, channelOverview, encodeEvidence,
  ...popEventsDefault,
};
