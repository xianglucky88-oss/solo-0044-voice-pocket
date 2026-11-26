import { el, metrics, checklist } from './dom.mjs';
import { waveform } from './waveform.mjs';
import { LinearBlend, BLIND_FADE_MS } from './blind-fader.mjs';

const ROLE_INDEX = { enabled: 0, disabled: 1 };
const OPTION_IDS = ['A', 'B'];

let stableAssignment = null;

export function createAssignment(random = Math.random) {
  const aIsDucked = random() < 0.5;
  return {
    A: aIsDucked ? 'enabled' : 'disabled',
    B: aIsDucked ? 'disabled' : 'enabled',
  };
}

export function getBlindAssignment() {
  if (!stableAssignment) stableAssignment = createAssignment();
  return stableAssignment;
}

export const assignAnonymousOptions = createAssignment;
export const createABAssignment = createAssignment;
export const randomAssignment = createAssignment;

/** Test/reset seam; normal use determines the mapping only once. */
export function resetBlindAssignment(next = null) {
  stableAssignment = next;
}

function base64AudioBuffer(context, base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return context.decodeAudioData(bytes.buffer);
}

export class BlindAudio {
  constructor({ enabledBase64, disabledBase64, initialRole = 0, fadeMs = BLIND_FADE_MS, duration = 0 }) {
    this.listeners = new Map();
    this.base64 = [enabledBase64, disabledBase64];
    this.fader = new LinearBlend({ fadeMs });
    this.fader.settle(initialRole);
    this.role = initialRole;
    this.context = null;
    this.buffers = [];
    this.gains = [];
    this.sources = [];
    this.playing = false;
    this.position = 0;
    this.startWhen = 0;
    this.startOffset = 0;
    this.duration = duration;
    this.frame = 0;
    this.raf = 0;
    this.disposed = false;
  }

  get currentTime() { return this.position; }
  set currentTime(value) { void this.seek(value); }
  get paused() { return !this.playing; }
  get weights() { return this.fader.weightsAt(this.context?.currentTime ?? 0); }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }

  removeEventListener(type, handler) {
    this.listeners.get(type)?.delete(handler);
  }

  dispatchEvent(event) {
    const type = typeof event === 'string' ? event : event?.type;
    if (!type) return true;
    const payload = typeof event === 'string' ? { type, target: this } : event;
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler.call(this, payload);
    return true;
  }

  emit(type, detail) {
    this.dispatchEvent(detail ? { type, detail, target: this } : { type, target: this });
  }

  async ensureContext() {
    if (this.context) {
      if (this.context.state === 'suspended') await this.context.resume();
      return;
    }
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) throw new Error('当前浏览器不支持 Web Audio 盲听换版');
    this.context = new AudioContextClass();
    this.gains = [0, 1].map(index => {
      const gain = this.context.createGain();
      gain.gain.value = this.fader.weightsAt(0)[index];
      gain.connect(this.context.destination);
      return gain;
    });
    this.buffers = await Promise.all(this.base64.map(data => base64AudioBuffer(this.context, data)));
    if (!this.duration) this.duration = Math.min(...this.buffers.map(buffer => buffer.duration));
    if (this.context.state === 'suspended') await this.context.resume();
  }

  async play() {
    await this.ensureContext();
    if (this.disposed) return;
    if (this.playing) return;
    if (this.position >= this.duration - 0.005) this.position = 0;
    this.startSources(this.position);
  }

  startSources(offset) {
    this.stopSources();
    const context = this.context;
    this.fader.settle(this.role);
    this.position = Math.max(0, Math.min(this.duration, offset));
    this.startOffset = this.position;
    this.startWhen = context.currentTime + 0.003;
    this.sources = this.buffers.map((buffer, index) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gains[index]);
      this.gains[index].gain.cancelScheduledValues(context.currentTime);
      this.gains[index].gain.setValueAtTime(index === this.role ? 1 : 0, context.currentTime);
      source.start(this.startWhen, this.position);
      return source;
    });
    this.playing = true;
    this.emitState();
    cancelAnimationFrame(this.raf);
    const tick = () => {
      if (!this.playing) return;
      const position = this.startOffset + context.currentTime - this.startWhen;
      if (position >= this.duration) {
        this.position = this.duration;
        this.finish();
        return;
      }
      this.position = Math.max(0, position);
      this.emit('timeupdate');
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  pause() {
    if (!this.playing || !this.context) return;
    this.position = Math.max(0, Math.min(this.duration,
      this.startOffset + this.context.currentTime - this.startWhen));
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.stopSources();
    // Pausing is not a switch event; settle the inaudible ramp so resume plays
    // exactly the selected proof without moving the program position.
    this.fader.settle(this.role);
    const now = this.context.currentTime;
    this.gains.forEach((gain, index) => {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(index === this.role ? 1 : 0, now);
    });
    this.emit('timeupdate');
    this.emitState();
  }

  finish() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.stopSources();
    this.position = 0;
    this.fader.settle(this.role);
    this.emit('timeupdate');
    this.emit('ended');
    this.emitState();
  }

  stopSources() {
    for (const source of this.sources) {
      source.onended = null;
      try { source.stop(); } catch { /* already stopped */ }
      try { source.disconnect(); } catch { /* already disconnected */ }
    }
    this.sources = [];
  }

  async seek(time) {
    const next = Math.max(0, Math.min(this.duration || Number.MAX_SAFE_INTEGER, Number(time) || 0));
    this.position = next;
    if (this.playing) this.startSources(next);
    this.emit('timeupdate');
    this.emit('seeked');
  }

  selectRole(role) {
    if (role !== 0 && role !== 1) throw new RangeError('盲听版本必须是 0 或 1');
    this.role = role;
    if (!this.context) {
      this.fader.settle(role);
      this.emitState();
      return;
    }
    const now = this.context.currentTime;
    if (this.playing) {
      const weights = this.fader.select(role, now);
      const target = this.fader.target;
      this.gains.forEach((gain, index) => {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(weights[index], now);
        gain.gain.linearRampToValueAtTime(target[index], now + BLIND_FADE_MS / 1000);
      });
    } else {
      this.fader.settle(role);
      this.gains.forEach((gain, index) => {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(index === role ? 1 : 0, now);
      });
    }
    this.emitState();
  }

  select(role) { return this.selectRole(role); }
  switchTo(role) { return this.selectRole(role); }
  choose(role) { return this.selectRole(role); }

  emitState() {
    this.emit('statechange', { role: this.role, playing: this.playing, position: this.position });
  }

  dispose() {
    this.disposed = true;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.stopSources();
    if (this.context) void this.context.close().catch(() => {});
    this.context = null;
  }
}

export function createBlindPlayer(options) {
  return new BlindAudio(options);
}

export const createPlayer = createBlindPlayer;
export const createBlindMixer = createBlindPlayer;
export const createBlindSwitcher = createBlindPlayer;
export const BlindMixer = BlindAudio;
export const BlindSwitcher = BlindAudio;
export const mountBlindProof = presentBlind;
export const presentBlindProof = presentBlind;
export const mountBlindComparison = presentBlind;
export const presentBlindComparison = presentBlind;
export function mountBlind(stage, blind, document, inspect) {
  return presentBlind({ stage, blind, document, inspect });
}
export function createBlindPanel(options) {
  return presentBlind(options);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '00:00';
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

function mergedSummary(blind, document) {
  const [a, b] = [blind.enabled.summary, blind.disabled.summary];
  return {
    ...b,
    duration: document.duration,
    leftPeak: Math.max(a.leftPeak, b.leftPeak),
    rightPeak: Math.max(a.rightPeak, b.rightPeak),
    clips: a.clips + b.clips,
  };
}

export function presentBlind(options = {}) {
  const stage = options.stage ?? options.container ?? options.root ?? options.mount ?? document.getElementById('stage');
  const inspect = options.inspect ?? options.inspector ?? document.createElement('div');
  const blind = options.blind ?? options.proof ?? options.data ?? options.payload?.blind;
  const ordinary = options.ordinary ?? null;
  const doc = options.document ?? options.doc ?? {};
  const suppliedAssignment = options.assignment ?? null;
  const onOrdinary = options.onOrdinary;
  const assignment = suppliedAssignment ?? stableAssignment ?? createAssignment();
  let selectedOption = 'A';
  let revealed = false;

  const roleOfOption = option => ROLE_INDEX[assignment[option]];
  const durationMs = Number(doc.duration) || Number(blind?.duration) || 0;
  const player = new BlindAudio({
    enabledBase64: blind.enabled.base64,
    disabledBase64: blind.disabled.base64,
    initialRole: roleOfOption(selectedOption),
    fadeMs: blind.fadeMs ?? BLIND_FADE_MS,
    duration: durationMs / 1000,
  });

  const summary = mergedSummary(blind, { ...doc, duration: durationMs });
  const canvas = waveform(summary, player);
  canvas.classList.add('blind-waveform');

  const playButton = el('button', '播放盲听', 'accent');
  playButton.type = 'button';
  playButton.id = 'blind-play';
  playButton.dataset.testid = 'blind-play';
  playButton.dataset.action = 'toggle-play';

  const seek = el('input');
  seek.type = 'range';
  seek.min = '0';
  seek.max = String(summary.duration / 1000);
  seek.step = '0.001';
  seek.value = '0';
  seek.id = 'blind-seek';
  seek.setAttribute('aria-label', '盲听播放位置');

  const time = el('span', `00:00 / ${formatTime(summary.duration / 1000)}`, 'mono blind-time');
  const bar = el('div', undefined, 'transport audio-line blind-transport');
  bar.append(playButton, seek, time);

  const group = el('div', undefined, 'blind-options');
  group.id = 'blind-options';
  group.dataset.testid = 'blind-options';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', '两个匿名盲听选项');
  const optionInputs = [];
  const optionButtons = OPTION_IDS.map(option => {
    const wrap = el('div', undefined, 'blind-choice-wrap');
    wrap.id = `choice-${option.toLowerCase()}`;
    wrap.dataset.testid = `choice-${option.toLowerCase()}`;
    wrap.dataset.choice = option;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'blind-option';
    input.id = `blind-choice-${option.toLowerCase()}`;
    input.value = option;
    input.className = 'blind-choice-radio';
    input.checked = option === selectedOption;
    input.setAttribute('aria-label', `匿名盲听单选项 ${option}`);
    input.addEventListener('change', () => { if (input.checked) chooseOption(option); });
    const button = el('button', `选项 ${option}`, 'blind-option');
    button.type = 'button';
    button.id = `blind-option-${option.toLowerCase()}`;
    button.dataset.testid = `blind-option-${option.toLowerCase()}`;
    button.dataset.choice = option;
    button.dataset.key = option;
    button.dataset.blindOption = option;
    button.value = option;
    button.dataset.selected = String(option === selectedOption);
    button.setAttribute('aria-pressed', String(option === selectedOption));
    button.addEventListener('click', event => {
      event.preventDefault();
      input.checked = true;
      chooseOption(option);
    });
    wrap.append(input, button);
    group.append(wrap);
    optionInputs.push(input);
    return button;
  });

  const revealButton = el('button', '揭晓对应关系');
  revealButton.type = 'button';
  revealButton.id = 'blind-reveal';
  revealButton.dataset.testid = 'blind-reveal';
  revealButton.dataset.action = 'reveal-blind';
  const ordinaryButton = el('button', '普通单版校样');
  ordinaryButton.type = 'button';
  ordinaryButton.id = 'ordinary-proof';
  ordinaryButton.dataset.action = 'show-ordinary-proof';
  ordinaryButton.title = '查看不经过盲听共同电平调整的原始单版校样';
  ordinaryButton.addEventListener('click', () => onOrdinary?.());
  if (typeof onOrdinary !== 'function') ordinaryButton.hidden = true;
  const answer = el('output', '', 'blind-answer');
  answer.id = 'blind-answer';
  answer.hidden = true;
  answer.setAttribute('aria-live', 'polite');

  const controls = el('div', undefined, 'blind-controls');
  const optionCaption = el('span', '匿名选项', 'muted blind-option-caption');
  controls.append(optionCaption, group, revealButton, ordinaryButton, answer);

  const panel = el('div', undefined, 'blind-panel');
  panel.id = 'blind-proof';
  panel.dataset.testid = 'blind-proof';
  panel.dataset.blindScale = String(blind.scale);
  panel.dataset.blindFadeMs = String(blind.fadeMs ?? BLIND_FADE_MS);
  panel.dataset.blindCeilingDb = String(blind.ceilingDb ?? -1);
  panel.dataset.selectedOption = selectedOption;
  panel.dataset.playing = 'false';
  panel.dataset.paused = 'true';
  const heading = el('div', undefined, 'blind-heading');
  heading.append(el('h4', '匿名让位盲比'), el('span', 'A/B 同帧 · 5 ms 线性换版 · 比例和为 1', 'muted blind-hint'));
  panel.append(heading, canvas, bar, controls,
    metrics([
      ['左峰值', `${(20 * Math.log10(Math.max(summary.leftPeak, 1e-12))).toFixed(1)} dBFS`],
      ['右峰值', `${(20 * Math.log10(Math.max(summary.rightPeak, 1e-12))).toFixed(1)} dBFS`],
      ['两版超幅帧', summary.clips],
    ]));
  stage.append(panel);

  inspect.append(el('h4', '盲听电平匹配'), checklist([
    `两份校样仅侧链让位开关不同；节目、裁边、声像、增益、采样率与时间轴一致`,
    `两版量化前共用线性倍率 ×${blind.scale.toFixed(6)}（联合最高原峰 ${blind.maxPeak.toFixed(4)}）`,
    `峰值上限 ${blind.ceilingDb} dBFS；${blind.scale === 1 ? '未触发衰减，保持原电平' : '已在量化前共同衰减，两版均无削平痕迹'}`,
    `换版时长 ${blind.fadeMs ?? BLIND_FADE_MS} ms；播放中接续当前比例，暂停换版不移动位置`,
  ]));

  function chooseOption(option) {
    selectedOption = option;
    panel.dataset.selectedOption = option;
    const role = roleOfOption(option);
    player.selectRole(role);
    optionButtons.forEach((button, index) => {
      const active = OPTION_IDS[index] === option;
      button.dataset.selected = String(active);
      button.setAttribute('aria-pressed', String(active));
      optionInputs[index].checked = active;
    });
    if (revealed) renderAnswer();
  }

  function renderAnswer() {
    const label = role => role === 'enabled' ? '按本稿设置让位（开启）' : '不做让位（关闭）';
    answer.hidden = false;
    answer.dataset.revealed = 'true';
    answer.dataset.assignment = JSON.stringify(assignment);
    answer.value = `盲听 A：${label(assignment.A)}；盲听 B：${label(assignment.B)}。当前选择：盲听 ${selectedOption}。`;
    answer.textContent = answer.value;
    OPTION_IDS.forEach((option, index) => {
      const role = assignment[option];
      const button = optionButtons[index];
      button.dataset.role = role;
      button.dataset.variant = role;
      button.dataset.duck = role === 'enabled' ? 'on' : 'off';
      button.dataset.enabled = String(role === 'enabled');
      button.title = `选项 ${option}：${label(role)}`;
    });
    revealButton.textContent = '已揭晓';
    revealButton.disabled = true;
  }

  revealButton.addEventListener('click', () => {
    revealed = true;
    stage.dataset.blindRevealed = 'true';
    renderAnswer();
  });

  async function togglePlay() {
    try {
      if (player.playing) player.pause();
      else {
        playButton.disabled = true;
        await player.play();
      }
    } catch (error) {
      answer.hidden = false;
      answer.dataset.error = 'true';
      answer.textContent = error.message;
    } finally {
      playButton.disabled = false;
      playButton.textContent = player.playing ? '暂停盲听' : '播放盲听';
    }
  }

  playButton.addEventListener('click', togglePlay);
  seek.addEventListener('input', () => { void player.seek(Number(seek.value)); });
  const syncWeights = () => {
    const now = player.context?.currentTime ?? 0;
    const roleWeights = player.fader.weightsAt(now);
    const weightA = roleWeights[ROLE_INDEX[assignment.A]];
    const weightB = 1 - weightA;
    panel.dataset.weightA = weightA.toFixed(6);
    panel.dataset.weightB = weightB.toFixed(6);
    panel.dataset.weightSum = (weightA + weightB).toFixed(6);
  };
  const updateTime = () => {
    seek.value = String(player.currentTime);
    time.textContent = `${formatTime(player.currentTime)} / ${formatTime(player.duration || summary.duration / 1000)}`;
    syncWeights();
  };
  player.addEventListener('timeupdate', updateTime);
  player.addEventListener('statechange', syncWeights);
  player.addEventListener('statechange', () => {
    panel.dataset.playing = String(player.playing);
    panel.dataset.paused = String(!player.playing);
    playButton.dataset.playing = String(player.playing);
  });
  player.addEventListener('seeked', updateTime);
  player.addEventListener('ended', () => {
    playButton.textContent = '播放盲听';
    updateTime();
  });
  updateTime();
  syncWeights();

  const hook = {
    version: 1,
    player,
    audio: player,
    fader: player.fader,
    choose: chooseOption,
    chooseOption,
    selectOption: chooseOption,
    switchOption: chooseOption,
    reveal: () => revealButton.click(),
    play: () => player.play(),
    pause: () => player.pause(),
    get selectedOption() { return selectedOption; },
    get selected() { return selectedOption; },
    get revealed() { return revealed; },
    get assignment() { return revealed ? { ...assignment } : null; },
    get state() {
      return {
        selectedOption,
        revealed,
        role: player.role,
        playing: player.playing,
        currentTime: player.currentTime,
        weights: player.fader.weightsAt(player.context?.currentTime ?? 0),
      };
    },
    /** Non-visual test seam for scenarios that must control random mapping. */
    __assignment: assignment,
  };
  globalThis.__blindProof = hook;
  globalThis.blindProof = hook;
  globalThis.__blind = hook;
  globalThis.__BLIND_PROOF__ = hook;
  globalThis.__blindFader = player.fader;

  return () => {
    player.dispose();
    for (const key of ['__blindProof', 'blindProof', '__blind', '__BLIND_PROOF__']) {
      if (globalThis[key] === hook) delete globalThis[key];
    }
    if (globalThis.__blindFader === player.fader) delete globalThis.__blindFader;
  };
}

export default {
  BlindAudio,
  BlindMixer,
  BlindSwitcher,
  createBlindPlayer,
  createBlindMixer,
  createBlindSwitcher,
  createPlayer,
  presentBlind,
  presentBlindProof,
  mountBlindProof,
  createAssignment,
  assignAnonymousOptions,
  createABAssignment,
  randomAssignment,
  getBlindAssignment,
  resetBlindAssignment,
};
