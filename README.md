# 留声隙 · 对白与背景声混音校样

在采样轴对齐对白和底声，检测前景活动并以渐变包络压低背景，量测左右峰值后冻结并导出立体声 WAV。

## 启动

需要 Node.js 20 或更新版本，无需安装第三方依赖。

```sh
npm start
```

浏览器打开 `http://127.0.0.1:8743`。项目只监听本机回环地址；用 `PORT` 可换端口。`MEDIA_HOME` 可指定数据目录，默认 `.local/`，不进 Git。

## 校样

播放样例，比较压低幅度为 0 和 15 dB 时的背景包络。示例对白与底声都是合成音。

可以导入 JSON，或者在「源文档」区域编辑。获取可导入样例：`curl -s http://127.0.0.1:8743/api/demo | node -e 'process.stdin.on("data",c=>s+=c).on("end",()=>console.log(JSON.stringify(JSON.parse(s).document,null,2)));let s=""'`。
更新校样只计算不落盘；冻结会写入版本库，下载原始 `.wav` 资产。可在「冻结版本」中复取已保存版本。

## 检查

`npm run check` 检查所有 JavaScript 模块语法，`npm run demo` 通过本机 HTTP 服务演练核心产物。完整测试套件暂缓；[项目规格](PROJECT_SPEC.md)列出全部生产工作流检查和输入边界。

## 标记重排与交接（cue / LIST-adtl）

接手一份带标记的 16 位立体声 PCM WAV 时，可按 cue 标识重排对白、重复入选，并导出带全新标记的立体声 WAV 交给下一位剪辑。页面底部「cue / adtl 对白重排台」可选择源 WAV、调整播放序列、试听并下载。

标记约定：

- 起点读 `cue ` 点位（标准写入 `dwSampleOffset`，只写 `dwPosition` 的文件也兼容）。
- 区段帧数读 `LIST/adtl` 中同标识 `ltxt` 的 `dwSampleLength`。
- 同标识出现多个 cue 或多个 ltxt 判为「标识歧义」；标识缺失、缺少 ltxt、`起点+帧数` 越源末尾、换率后某入选段为 0 个成品帧、累计时长/大小超过原 12 s 与 6 MiB 上限，都会返回中文原因且不产出半成品；工作台保留当前校样。

帧与时点规则（与规格给定数字一致）：

- 同采样率：左右 PCM 逐帧复制拼接，不做混音/让位/重采样，位级一致。
- 换率：设前 k 段累计源帧为 S_k，接点成品帧 `b_k = ceil(S_k · rate_out / rate_in)`（整数运算，避免浮点在整数接点进位错误）。接点起及之后的首帧归后段；总帧数为 `ceil(S_total · rate_out / rate_in)`，不含终点。
- 32 kHz 源、两段各 1603 帧、输出 24 kHz：接点为 0、1203、2405，共 3607 帧，末段 1202 帧。每次入选在成品中写独立新标识（从 1 起）及实际成品起帧/帧数；解析成品最后一个标记即可独立复剪最后 1202 帧。
- 降采样使用 Kaiser 窗 sinc 抗混叠，核函数严格限制在该次入选源区段内，区段外样本（含邻接的强脉冲）不参与计算。通带 `f ≤ 0.8·Nq_out` 的同时刻逐样误差、阻带 `f ≥ 1.15·Nq_out`（且低于源奈奎斯特）的残余峰值，均优于原幅度的 1%（实测通常 < 0.1%）；中间为过渡带。

编程接口（无第三方依赖）：

```js
import { conformMarkedWav, createHandoff, listMarkers } from './product/surface.mjs';

const info = listMarkers(wavBufferOrBase64);        // {rate, frames, markers:[{id,start,length}]}
const handoff = conformMarkedWav(wav, [23, 17, 23], { rate: 24000 });
handoff.bytes;        // Buffer：带 cue + LIST/adtl 新标记的立体声 WAV
handoff.summary;      // {frames:3607, cuts:[{id,sourceStart,start,frames,...}], markers:[...]}
createHandoff({ wav, ids: '23,17,23', targetRate: 24000 }); // 宽容对象形式
```

命令行：

```sh
node tools/conform.mjs source.wav --markers
node tools/conform.mjs source.wav --ids 23,17,23 --rate 24000 --out handoff.wav
node tools/conform.mjs --job job.json
```

HTTP（服务启动后）：

- `POST /api/conform`：JSON `{wav:<base64|data-url>, sequence|ids:[23,17,23], rate|targetRate:24000}` → `{summary, base64}`；加 `?format=wav` 直接回 WAV。
- `POST /api/conform?ids=23,17,23&rate=24000`：`audio/wav`/二进制请求体直接回 WAV。
- `POST /api/markers`：解析 `{wav}` 的标识清单。
- 同一份 conform JSON 也可提交到 `POST /api/preview`（得校样）与 `POST /api/library`（冻结并在 `/api/library/:id/asset` 复取带标记 WAV）；失败不写版本。
- 别名：`/api/handoff`、`/api/resequence`、`/api/sequence`、`/api/edl`、`/api/markers/conform` 等。

自检：

```sh
node tools/conform-check.mjs        // 规格帧算术、1% 容差 DSP、隔离与全部错误类别
node tools/conform-http-check.mjs   // 真实回环 HTTP / 冻结 / 下载 / 失败不留版本
npm test
```
