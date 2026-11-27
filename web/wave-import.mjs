import { el } from './dom.mjs';

// 短稿仍走 Base64；超过短稿上限的原录音只在浏览器里保留 File 引用，
// 提交长稿时以 multipart 流式上传，制作页不持有整份音频字节。
export const SHORT_WAV_LIMIT = 2_100_000;
export const LONG_WAV_LIMIT = 600 * 1024 * 1024;
const fileRegistry = new Map();

export function referencedFile(trackId) {
  return fileRegistry.get(trackId) ?? null;
}

export function clearReferences() {
  fileRegistry.clear();
}

export function isFileReference(value) {
  return typeof value === 'string' && value.startsWith('file:');
}

export function mountImport(container, read, write, onError) {
  const row = el('div', undefined, 'wav-import');
  const picker = el('select');
  const button = el('button', '替换 WAV');
  const input = el('input');
  button.type = 'button';
  input.type = 'file';
  input.accept = '.wav,audio/wav';
  input.hidden = true;
  picker.setAttribute('aria-label', '替换目标片段');
  row.append(picker, button, input);
  container.append(row);

  function refresh() {
    try {
      const tracks = read().tracks;
      const last = picker.value;
      picker.replaceChildren();
      for (const track of tracks) {
        const option = el('option', track.id);
        option.value = track.id;
        picker.append(option);
      }
      if (tracks.some(track => track.id === last)) picker.value = last;
    } catch {
      picker.replaceChildren();
    }
  }
  row.addEventListener('focusin', refresh);
  row.closest('details').addEventListener('toggle', refresh);
  button.onclick = () => { refresh(); if (picker.value) input.click(); };
  input.onchange = async () => {
    const file = input.files[0];
    const id = picker.value;
    input.value = '';
    if (!file) return;
    try {
      if (file.size > LONG_WAV_LIMIT) throw new Error('WAV 超过长稿导入上限（600 MB）');
      const document = read();
      const track = document.tracks.find(row => row.id === id);
      if (!track) throw new Error('目标片段已移除');
      if (file.size <= SHORT_WAV_LIMIT) {
        const data = new Uint8Array(await file.arrayBuffer());
        let raw = '';
        for (let i = 0; i < data.length; i += 8192) raw += String.fromCharCode(...data.subarray(i, i + 8192));
        track.wav = btoa(raw);
        fileRegistry.delete(id);
      } else {
        fileRegistry.set(id, file);
        track.wav = `file:${id}`;
      }
      write(document);
    } catch (error) {
      onError(error.message);
    }
  };
}
