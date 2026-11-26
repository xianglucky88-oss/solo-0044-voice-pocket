import { el } from './dom.mjs';

// Read the channel count out of a clip's WAV header without decoding audio.
// Four-channel takes are WAVE_FORMAT_EXTENSIBLE (or plain 16-bit PCM); either
// way the channel count sits at the same offset in the fmt chunk.
export function channelCount(wav) {
  try {
    const binary=atob(wav), bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
    if(String.fromCharCode(...bytes.subarray(0,4))!=='RIFF') return null;
    const view=new DataView(bytes.buffer);
    for(let i=12;i+8<=bytes.length;) {
      const tag=String.fromCharCode(...bytes.subarray(i,i+4)), size=view.getUint32(i+4,true), start=i+8;
      if(tag==='fmt ' && start+16<=bytes.length) return view.getUint16(start+2,true);
      i=start+size+(size%2);
    }
  } catch {}
  return null;
}

// Channel selection edits the draft JSON directly. A four-channel clip picks one
// audible channel (mono pan law) or two distinct channels in left/right order
// (stereo balance law); a dialogue clip may name one further channel as its
// detection reference. The mother WAV and trim never change, so a frozen version
// can be reopened and reselected without re-importing or re-trimming.
export function mountChannels(container,read,write,onError) {
  const box=el('div',undefined,'channel-select');
  container.replaceChildren(box);
  let signature='', pending=null;

  function routeOf(track,count) {
    // Drafts normally carry an array, but a hand-edited bare number or a
    // left/right object is read the same way the server reads it.
    const raw=track.channels;
    const list=Array.isArray(raw) ? raw
      : Number.isInteger(raw) ? [raw]
      : raw && typeof raw==='object' ? [raw.left,raw.right].filter(value=>Number.isInteger(value))
      : [];
    const usable=list.filter(channel=>Number.isInteger(channel) && channel>=1 && channel<=count);
    return { route:usable.length===2 ? usable : usable.slice(0,1), chosen:usable.length>0 };
  }
  const referenceOf=(track,count)=>Number.isInteger(track.reference) && track.reference>=1 && track.reference<=count
    ? track.reference : null;

  function commit(document,track,channels,reference,field) {
    if(channels.length===2 && channels[0]===channels[1]) return onError('两路声道需要不同编号');
    if(reference!==null && channels.includes(reference)) return onError('检测参考需要另选一路声道');
    track.channels=channels;
    if(reference===null) delete track.reference;
    else track.reference=reference;
    pending={ id:track.id, field };
    write(document);
  }

  // A labelled select whose option values are strings; `onChange` gets the raw
  // string value. An absent choice uses the empty string as its sentinel.
  function choose(options,value,label,onChange,field) {
    const chooser=el('select');
    for(const [optionValue,text] of options) {
      const item=el('option',text); item.value=optionValue; chooser.append(item);
    }
    chooser.value=value;
    chooser.addEventListener('change',()=>onChange(chooser.value));
    const wrapper=el('label',undefined,'channel-field');
    if(label) wrapper.append(el('span',label,'channel-label'));
    wrapper.append(chooser);
    wrapper.dataset.field=field;
    return wrapper;
  }

  function row(document,track,count) {
    const { route, chosen }=routeOf(track,count);
    const numbers=Array.from({length:count},(_,index)=>index+1);
    const routeOptions=numbers.map(number=>[String(number),`第 ${number} 路`]);
    const reference=referenceOf(track,count);
    const wrap=el('div',undefined,'channel-row');
    wrap.dataset.track=track.id;
    wrap.append(el('p',`${track.id} · ${track.bus==='voice'?'对白':'底声'} · ${count} 声道`,'channel-title'));
    if(!chosen) wrap.append(el('p','尚未选择声道；选择后更新校样','note'));

    wrap.append(choose([[1,'一路'],[2,'两路']].map(([value,text])=>[String(value),text]),
      chosen?String(route.length):'', '收听', value=>{
        if(!value) return;
        const first=route[0]??numbers[0];
        const second=route[1]??numbers.find(number=>number!==first)??numbers[1]??first;
        const next=Number(value)===2?[first,second]:[first];
        commit(document,track,next,next.includes(reference)?null:reference,'mode');
      },'mode'));

    wrap.append(choose(chosen?routeOptions:[['','选择声道'],...routeOptions],
      chosen?String(route[0]):'', route.length===2?'左声道':'声道', value=>{
        if(!value) return;
        const selected=Number(value);
        commit(document,track,route.length===2?[selected,route[1]]:[selected],
          reference===selected?null:reference,'left');
      },'left'));

    if(route.length===2) wrap.append(choose(routeOptions,String(route[1]),'右声道',value=>{
      commit(document,track,[route[0],Number(value)],reference,'right');
    },'right'));

    if(track.bus==='voice' && chosen) {
      const options=[['','不设参考'],...numbers.filter(number=>!route.includes(number))
        .map(number=>[String(number),`第 ${number} 路`])];
      wrap.append(choose(options,reference===null?'':String(reference),'检测参考',value=>{
        commit(document,track,route,value===''?null:Number(value),'reference');
      },'reference'));
    }
    return wrap;
  }

  function refresh() {
    let document;
    try { document=read(); }
    catch { box.replaceChildren(el('p','源文档不是有效的 JSON','note')); return; }
    const routed=document.tracks.filter(track=>channelCount(track.wav)===4);
    // Rebuilding on every keystroke would steal focus mid-edit; rebuild only
    // when the selections (or the four-channel clips) actually changed.
    const next=JSON.stringify(routed.map(track=>{
      const { route, chosen }=routeOf(track,4);
      return [track.id,track.bus,chosen?route:[],referenceOf(track,4)];
    }));
    if(next===signature && box.childElementCount) return;
    signature=next;
    box.replaceChildren();
    if(routed.length===0) { box.append(el('p','当前文档没有四声道片段','note')); return; }
    box.append(...routed.map(track=>row(document,track,4)));
    if(pending) {
      const scope=`[data-track="${CSS.escape(pending.id)}"]`;
      const target=box.querySelector(`${scope} [data-field="${pending.field}"] select`)
        ?? box.querySelector(`${scope} select`);
      target?.focus();
      pending=null;
    }
  }

  box.closest('details')?.addEventListener('toggle',refresh);
  refresh();
  return refresh;
}
