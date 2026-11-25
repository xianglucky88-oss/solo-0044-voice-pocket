export function peaks(left,right) {
  let leftPeak=0,rightPeak=0,clips=0;
  for(let i=0;i<left.length;i++) {
    const l=Math.abs(left[i]),r=Math.abs(right[i]);
    leftPeak=Math.max(l,leftPeak); rightPeak=Math.max(r,rightPeak);
    if(left[i]>32767/32768 || left[i]<-1 || right[i]>32767/32768 || right[i]<-1) clips++;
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
