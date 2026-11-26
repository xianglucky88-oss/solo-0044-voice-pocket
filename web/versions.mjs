import { get, sourceClip } from './api.mjs';
import { el } from './dom.mjs';

// Original-speech recovery for one frozen version. It reads only the frozen
// record, so it survives draft edits and a closed/refreshed page.
function recoveryPanel(id,record,onError,onLoaded) {
  const panel=el('div',undefined,'recovery-box');
  const voice=(record.document?.tracks??[]).filter(track=>Array.isArray(track.sync)&&track.sync.length);
  panel.append(el('h4','原声复取'));
  if(!voice.length) { panel.append(el('p','该冻结版没有同步标记的对白','note')); return panel; }

  const form=el('div',undefined,'recovery');
  const picker=el('select'), from=el('input'), to=el('input'), button=el('button','取回原声');
  picker.setAttribute('aria-label','复取对白片段');
  for(const track of voice){
    const option=el('option',`${track.id} · ${track.start}–${track.start+track.length} ms`);
    option.value=track.id; picker.append(option);
  }
  from.type=to.type='number'; from.step=to.step='1';
  from.placeholder='起'; to.placeholder='止';
  from.setAttribute('aria-label','节目起点 ms'); to.setAttribute('aria-label','节目终点 ms');
  button.type='button';
  const output=el('div',undefined,'recovery-out');

  const clamp=()=>{
    const track=voice.find(row=>row.id===picker.value); if(!track) return;
    const low=track.start,high=track.start+track.length;
    if(from.value==='')from.value=String(low);
    if(to.value==='')to.value=String(high);
    for(const input of [from,to]){[input.min,input.max]=[low,high];}
  };
  picker.addEventListener('change',()=>{from.value=to.value='';clamp();output.replaceChildren();});
  clamp();

  button.addEventListener('click',async()=>{
    button.disabled=true; output.replaceChildren(el('p','正在取回…','note'));
    try{
      const clip=await sourceClip(id,picker.value,Number(from.value),Number(to.value));
      const link=el('a',`原声 WAV · ${clip.frames.toLocaleString()} 帧`,'mono');
      link.href=URL.createObjectURL(clip.blob);
      link.download=`${id.slice(0,12)}-${picker.value}-${from.value}-${to.value}.wav`;
      output.replaceChildren(link,el('p',`${clip.rate} Hz · ${clip.channels} 声道`,'note'));
      onError(''); onLoaded?.(clip);
    }catch(error){output.replaceChildren(); onError(error.message);}
    finally{button.disabled=false;}
  });

  form.append(picker,from,to,button);
  panel.append(form,output);
  return panel;
}

export async function refreshVersions(container,open) {
  const versions=await get('/api/library');
  if(!versions.length) { container.replaceChildren(el('p','暂无冻结版本','note')); return; }
  container.replaceChildren(...versions.map(({id,time})=>{
    const button=el('button',undefined,'version');
    button.type='button'; button.title=id;
    button.append(el('span',id.slice(0,12),'mono'),el('time',new Date(time).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})));
    button.addEventListener('click',()=>open(id));
    return button;
  }));
}

export async function mountRecovery(container,id,onError,onLoaded) {
  const record=await get(`/api/library/${id}`);
  container.replaceChildren(recoveryPanel(id,record,onError,onLoaded));
  return record;
}
