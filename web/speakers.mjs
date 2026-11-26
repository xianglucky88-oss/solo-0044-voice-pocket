import { el } from './dom.mjs';

const labels={host:'主持人',guest:'嘉宾',none:'未标记'};

export function mountSpeakers(container,read,write,onError) {
  const list=el('div',undefined,'speaker-mark');
  const note=el('p','标记主持人和嘉宾的对白片段后即可启用抢话交接。','note');
  container.replaceChildren(list,note);
  let document;
  try{document=read();}catch{document=null;}
  const voices=(document?.tracks??[]).filter(track=>track.bus==='voice');
  if(!voices.length){ list.append(el('p','没有对白片段','note')); return; }
  for(const track of voices){
    const row=el('div',undefined,'field'), title=el('label',track.id), picker=el('select');
    title.htmlFor=`speaker-${track.id}`; picker.id=title.htmlFor;
    picker.setAttribute('aria-label',`${track.id} 的发言人`);
    for(const value of ['host','guest','none']) { const option=el('option',labels[value]); option.value=value; picker.append(option); }
    picker.value=track.speaker??'none';
    picker.addEventListener('change',()=>{
      try{
        const next=read(), target=next.tracks.find(item=>item.id===track.id);
        if(picker.value==='none') delete target.speaker; else target.speaker=picker.value;
        write(next);
      }catch(error){onError(error.message);}
    });
    row.append(title,picker); list.append(row);
  }
}
