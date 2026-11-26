async function checked(path, options) {
  const response = await fetch(path,options);
  if (!response.ok) {
    const payload=await response.json().catch(()=>({}));
    throw new Error(payload.error ?? `请求失败 (${response.status})`);
  }
  return response;
}

export async function get(path) {
  return (await checked(path)).json();
}

export async function post(path,document) {
  return (await checked(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(document)})).json();
}

export async function artifact(id) {
  return (await checked(`/api/library/${id}/asset`)).blob();
}

// Original recording frames of one dialogue track over a program-time range,
// read from a frozen version so drafts and page state do not affect it.
export async function sourceClip(id,track,from,to) {
  const response=await checked(`/api/library/${id}/source?track=${encodeURIComponent(track)}&from=${from}&to=${to}`);
  return {
    blob:await response.blob(),
    rate:Number(response.headers.get('X-Source-Rate')),
    channels:Number(response.headers.get('X-Source-Channels')),
    frames:Number(response.headers.get('X-Source-Frames')),
  };
}

export function decode(base64,type) {
  return new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type});
}
