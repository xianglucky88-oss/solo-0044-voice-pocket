// 标记重排交接台：读取带 cue / LIST-adtl 标记的立体声 WAV，按标识重排、
// 重复入选，试听并下载带全新成品标记的 WAV。所有状态限定在 #conform-root。

const $ = id => document.getElementById(id);

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? `请求失败（${response.status}）`);
  return payload;
}

const state = {
  fileName: 'marked.wav',
  wavBase64: null,
  info: null,
  sequence: [],
  busy: false,
  currentUrl: null,
  hasProof: false,
};

function setMessage(message, isError = false) {
  const note = $('cf-message');
  if (!note) return;
  note.textContent = message;
  note.dataset.error = String(isError);
}

function renderMarkers() {
  const picker = $('cf-markers');
  picker.replaceChildren();
  if (!state.info) {
    picker.append(el('p', '尚未载入带标记的 WAV。', 'cf-muted'));
    return;
  }
  for (const marker of state.info.markers) {
    const row = el('div', undefined, 'cf-marker-row');
    const label = el('span', `标识 ${marker.id}`, 'cf-marker-id');
    const detail = el('span',
      marker.start == null || marker.length == null
        ? '标记不完整'
        : `源帧 ${marker.start} · ${marker.length} 帧`,
      'cf-marker-detail mono');
    const add = el('button', '加入序列', 'cf-mini');
    add.type = 'button';
    add.disabled = marker.start == null || marker.length == null || state.busy;
    add.addEventListener('click', () => {
      state.sequence.push(marker.id);
      renderSequence();
    });
    row.append(label, detail, add);
    picker.append(row);
  }
}

function renderSequence() {
  const list = $('cf-sequence');
  list.replaceChildren();
  state.sequence.forEach((id, index) => {
    const row = el('li', undefined, 'cf-seq-row');
    row.append(el('span', `#${index + 1}`, 'cf-occ mono'));
    row.append(el('span', `标识 ${id}`, 'cf-seq-id'));
    const controls = el('span', undefined, 'cf-seq-controls');

    const up = el('button', '上移', 'cf-mini');
    up.type = 'button';
    up.disabled = index === 0 || state.busy;
    up.addEventListener('click', () => {
      [state.sequence[index - 1], state.sequence[index]] = [state.sequence[index], state.sequence[index - 1]];
      renderSequence();
    });

    const repeat = el('button', '重复', 'cf-mini');
    repeat.type = 'button';
    repeat.disabled = state.busy;
    repeat.addEventListener('click', () => {
      state.sequence.splice(index + 1, 0, id);
      renderSequence();
    });

    const down = el('button', '下移', 'cf-mini');
    down.type = 'button';
    down.disabled = index === state.sequence.length - 1 || state.busy;
    down.addEventListener('click', () => {
      [state.sequence[index + 1], state.sequence[index]] = [state.sequence[index], state.sequence[index + 1]];
      renderSequence();
    });

    const remove = el('button', '移除', 'cf-mini cf-danger');
    remove.type = 'button';
    remove.disabled = state.busy;
    remove.addEventListener('click', () => {
      state.sequence.splice(index, 1);
      renderSequence();
    });

    controls.append(up, repeat, down, remove);
    row.append(controls);
    list.append(row);
  });
  $('cf-seq-count').textContent = `${state.sequence.length} 次入选`;
  $('cf-id-input').value = state.sequence.join(',');
}

function renderCuts(summary) {
  const table = $('cf-cuts');
  table.replaceChildren();
  if (!summary) return;
  const head = el('div', undefined, 'cf-cut-row cf-cut-head');
  for (const text of ['入选', '源标识', '源起点', '源帧数', '成品起帧', '成品帧数']) {
    head.append(el('span', text));
  }
  table.append(head);
  summary.cuts.forEach((cut, index) => {
    const row = el('div', undefined, 'cf-cut-row mono');
    row.append(
      el('span', `#${index + 1}`),
      el('span', String(cut.id)),
      el('span', String(cut.sourceStart)),
      el('span', String(cut.sourceFrames)),
      el('span', String(cut.start)),
      el('span', String(cut.frames)),
    );
    table.append(row);
  });
}

async function onPickFile(file) {
  if (!file) return;
  setMessage(`正在读取 ${file.name}…`);
  try {
    const buffer = new Uint8Array(await file.arrayBuffer());
    state.wavBase64 = bytesToBase64(buffer);
    state.fileName = file.name;
    state.info = await postJson('/api/markers', { wav: state.wavBase64 });
    state.sequence = state.info.markers
      .filter(m => m.start != null && m.length != null)
      .map(m => m.id);
    $('cf-source-meta').textContent =
      `${state.info.rate} Hz · ${state.info.channels} 声道 · ${state.info.frames} 帧 · 约 ${(state.info.durationMs / 1000).toFixed(2)} s`;
    if (state.info.ambiguities?.length) {
      setMessage(`标记存在歧义：${state.info.ambiguities.join('；')}。请先修正源文件。`, true);
    } else {
      setMessage(`已读取 ${state.info.markers.length} 个标识，默认按标识顺序入选。`);
    }
    renderMarkers();
    renderSequence();
  } catch (error) {
    state.wavBase64 = null;
    state.info = null;
    setMessage(error.message, true);
    renderMarkers();
  }
}

async function renderHandoff() {
  if (state.busy) return;
  if (!state.wavBase64) {
    setMessage('请先选择带标记的 WAV。', true);
    return;
  }
  // Allow the text input to override the chip list.
  const typed = $('cf-id-input').value.trim();
  if (typed) state.sequence = typed.split(/[\s,>+]+/).filter(Boolean).map(v => (/^\d+$/.test(v) ? Number(v) : v));
  if (!state.sequence.length) {
    setMessage('播放序列至少需要一个标识。', true);
    return;
  }
  state.busy = true;
  $('cf-generate').disabled = true;
  setMessage('正在重排并校验交接上限…');
  try {
    const rateValue = $('cf-rate').value;
    const payload = {
      mode: 'conform',
      wav: state.wavBase64,
      sequence: state.sequence,
    };
    if (rateValue) payload.rate = Number(rateValue);
    const result = await postJson('/api/conform', payload);
    const blob = new Blob([Uint8Array.from(atob(result.base64), c => c.charCodeAt(0))], { type: 'audio/wav' });
    if (state.currentUrl) URL.revokeObjectURL(state.currentUrl);
    state.currentUrl = URL.createObjectURL(blob);
    state.hasProof = true;
    const audio = $('cf-audio');
    audio.src = state.currentUrl;
    const download = $('cf-download');
    download.href = state.currentUrl;
    const stem = state.fileName.replace(/\.wav$/i, '');
    download.download = `${stem}.handoff.wav`;
    download.hidden = false;
    $('cf-result-meta').textContent =
      `${result.summary.rate} Hz 立体声 · ${result.summary.frames} 帧 · ${(result.summary.frames / result.summary.rate).toFixed(3)} s · 新标识 ${result.summary.markers.length} 个`;
    renderCuts(result.summary);
    setMessage('校样已更新，可试听或下载带新标记的 WAV。');
  } catch (error) {
    // Deliberately leave the previous proof / download in place.
    setMessage(`${error.message}（当前校样已保留，未生成半成品）`, true);
  } finally {
    state.busy = false;
    $('cf-generate').disabled = false;
    renderMarkers();
    renderSequence();
  }
}

export function mountConformPanel() {
  const root = $('conform-root');
  if (!root) return;
  root.innerHTML = `
    <div class="cf-head">
      <div>
        <span class="eyebrow">标记重排 · 交接</span>
        <h2> cue / adtl 对白重排台</h2>
      </div>
      <div class="cf-actions">
        <button id="cf-pick" type="button">选择带标记 WAV</button>
        <input id="cf-file" type="file" accept=".wav,audio/wav" hidden>
        <button id="cf-generate" class="accent" type="button">生成试听 / 交接件</button>
        <a id="cf-download" hidden download>下载带新标记 WAV</a>
      </div>
    </div>
    <output id="cf-message" class="cf-message" role="status" aria-live="polite">载入一份带 cue 与 LIST/adtl 标记的 16 位立体声 WAV。</output>
    <div class="cf-grid">
      <section class="cf-col">
        <h3>源标记 <small id="cf-source-meta" class="cf-muted"></small></h3>
        <div id="cf-markers" class="cf-markers"></div>
      </section>
      <section class="cf-col">
        <h3>播放序列 <span id="cf-seq-count" class="cf-muted"></span></h3>
        <ol id="cf-sequence" class="cf-sequence"></ol>
        <label class="cf-idline">按标识直接输入（逗号分隔）
          <input id="cf-id-input" type="text" inputmode="numeric" placeholder="23,17,23" spellcheck="false">
        </label>
        <label class="cf-idline">成品采样率
          <select id="cf-rate">
            <option value="">与源同率（逐帧拼接）</option>
            <option value="16000">16 kHz</option>
            <option value="24000" selected>24 kHz</option>
            <option value="48000">48 kHz</option>
          </select>
        </label>
      </section>
      <section class="cf-col cf-preview">
        <h3>试听与成品标记</h3>
        <audio id="cf-audio" controls preload="none"></audio>
        <p id="cf-result-meta" class="cf-muted"></p>
        <div id="cf-cuts" class="cf-cuts"></div>
      </section>
    </div>`;

  $('cf-pick').addEventListener('click', () => $('cf-file').click());
  $('cf-file').addEventListener('change', event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void onPickFile(file);
  });
  $('cf-generate').addEventListener('click', () => void renderHandoff());
  $('cf-id-input').addEventListener('change', () => {
    const typed = $('cf-id-input').value.trim();
    if (typed) {
      state.sequence = typed.split(/[\s,>+]+/).filter(Boolean).map(v => (/^\d+$/.test(v) ? Number(v) : v));
      renderSequence();
    }
  });
  renderMarkers();
  renderSequence();
}

mountConformPanel();
