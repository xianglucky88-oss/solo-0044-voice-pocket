async function checked(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error ?? `请求失败 (${response.status})`);
  }
  return response;
}

export async function get(path) {
  return (await checked(path)).json();
}

export async function post(path, document) {
  return (await checked(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(document),
  })).json();
}

// 长稿：document 里的 file: 引用对应 FormData 中的原录音字段，服务端流式落盘。
export async function postSession(document, files) {
  const form = new FormData();
  const payload = structuredClone(document);
  for (const track of payload.tracks) {
    if (typeof track.wav === 'string' && track.wav.startsWith('file:')) {
      const field = track.wav.slice(5);
      const file = files.get(field);
      if (!file) throw new Error(`片段 ${track.id} 的原录音缺失，请重新选择 WAV`);
      form.append(field, file, file.name);
      track.wav = `part:${field}`;
    }
  }
  form.append('document', new Blob([JSON.stringify(payload)], { type: 'application/json' }));
  return (await checked('/api/sessions', { method: 'POST', body: form })).json();
}

export async function artifact(id) {
  return (await checked(`/api/library/${id}/asset`)).blob();
}

export function decode(base64, type) {
  return new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type });
}
