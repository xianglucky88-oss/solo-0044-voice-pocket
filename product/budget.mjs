// 单份处理从接收、生成到供播，服务端同时持有的音频数据及副本的字节上限。
// 编码输入输出、解码样本与中间样本都计入；未读入内存的磁盘内容不计。
export const AUDIO_BUDGET = 5_760_000;

export function makeBudget(label = '音频') {
  let used = 0;
  let peak = 0;
  const ledger = new Map();
  function account(name, bytes) {
    if (!Number.isInteger(bytes) || bytes < 0) throw new Error(`${label}预算只接受非负整数字节`);
    used += bytes;
    peak = Math.max(peak, used);
    ledger.set(name, (ledger.get(name) ?? 0) + bytes);
    if (used > AUDIO_BUDGET) throw new Error(`${label}内存预算超限：持有 ${used} 字节，上限 ${AUDIO_BUDGET}`);
  }
  return {
    get used() { return used; },
    get peak() { return peak; },
    retain(bytes, name = 'buffer') {
      account(name, bytes);
      let freed = false;
      return () => {
        if (freed) return;
        freed = true;
        used -= bytes;
        const left = (ledger.get(name) ?? 0) - bytes;
        if (left <= 0) ledger.delete(name); else ledger.set(name, left);
      };
    },
    hold(array, name) { return this.retain(array.byteLength, name); },
    snapshot() { return { used, peak, limit: AUDIO_BUDGET, items: Object.fromEntries(ledger) }; },
  };
}
