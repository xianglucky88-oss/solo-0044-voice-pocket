import { el } from './dom.mjs';
import { channelCount } from './channel-select.mjs';

export function mountImport(container,read,write,onError) {
  const row=el('div',undefined,'wav-import'), picker=el('select'), button=el('button','替换 WAV'), input=el('input');
  button.type='button';input.type='file';input.accept='.wav,audio/wav';input.hidden=true;picker.setAttribute('aria-label','替换目标片段');
  row.append(picker,button,input);container.append(row);
  function refresh(){
    try{
      const tracks=read().tracks, last=picker.value;
      picker.replaceChildren();
      for(const track of tracks){const option=el('option',track.id);option.value=track.id;picker.append(option);}
      if(tracks.some(track=>track.id===last)) picker.value=last;
    }catch{picker.replaceChildren();}
  }
  row.addEventListener('focusin',refresh);
  row.closest('details').addEventListener('toggle',refresh);
  button.onclick=()=>{refresh();if(picker.value)input.click();};
  input.onchange=async()=>{
    const file=input.files[0], id=picker.value;input.value='';
    if(!file)return;
    try{
      if(file.size>2_100_000)throw new Error('WAV 超过导入上限');
      const data=new Uint8Array(await file.arrayBuffer());let raw='';
      for(let i=0;i<data.length;i+=8192)raw+=String.fromCharCode(...data.subarray(i,i+8192));
      const document=read(), track=document.tracks.find(row=>row.id===id);
      if(!track)throw new Error('目标片段已移除');
      track.wav=btoa(raw);
      // A channel selection only applies to a four-channel take; replacing the
      // source with a mono/stereo WAV clears it rather than keeping a route that
      // would point past the new material.
      if(channelCount(track.wav)!==4){delete track.channels;delete track.reference;}
      write(document);    }catch(error){onError(error.message);}
  };
}
