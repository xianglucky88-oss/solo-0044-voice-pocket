# 留声隙 · 对白与背景声混音校样

在采样轴对齐对白和底声，检测前景活动并以渐变包络压低背景，量测左右峰值后冻结并导出立体声 WAV。除 16 位单/双声道素材外，也可导入四声道 WAVE_FORMAT_EXTENSIBLE 同期录音，按片段挑选要听的原声道。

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

### 四声道同期录音

四路同期（领夹、备份麦、环境左、环境右）通常是 16 位容器、16 位有效精度的 WAVE_FORMAT_EXTENSIBLE。同一份素材可以建多个片段，每个片段用 `channels` 选择要听的声道，声道按帧内存储顺序从 1 编号：

```json
{ "id": "lav", "bus": "voice", "wav": "…", "start": 0, "trim": 100, "length": 600,
  "gain": 0, "pan": 0, "channels": [3], "reference": 1 }
{ "id": "ambience", "bus": "bed", "wav": "…", "start": 0, "trim": 100, "length": 600,
  "gain": 0, "pan": 0, "channels": [4, 2] }
```

`channels: [n]` 按原单声道声像播放一路；`channels: [左, 右]` 按指定左右顺序播放两路不同声道，沿用原立体声平衡。未选中的声道既不入混音也不参与检测；四声道片段未写 `channels`、或声道不存在时，更新校样会提示并保留当前校样。单、双声道片段不写 `channels` 时照旧。

对白片段可用 `reference` 另选一路只参与检测：它沿用相同裁边、节目位置、增益和单声道声像，但不入混音。未设参考的对白按自己的可听信号检测；所有片段仍合起来对同一个触发门限判定。例如让底声跟随备麦起音而不是领夹：

```json
{ "id": "lav", "bus": "voice", "wav": "…", "channels": [3], "reference": 1 }
```

工作台右侧「声道选择」可直接改选，无需编辑 JSON。冻结版本保留母源与选择，重开后仍可改选，不必重新导入素材或重设裁边。

## 检查

`npm run check` 检查所有 JavaScript 模块语法，`npm run demo` 通过本机 HTTP 服务演练核心产物。完整测试套件暂缓；[项目规格](PROJECT_SPEC.md)列出全部生产工作流检查和输入边界。
