# 留声隙 · 项目规格

## 使用场景

对白后期混音师使用16 位单/双声道 PCM WAV 与外录的四声道 WAVE_FORMAT_EXTENSIBLE、时间线片段、声像和音量、侧链阈值与渐变时长。在采样轴对齐对白和底声，检测前景活动并以渐变包络压低背景，量测左右峰值后冻结并导出立体声 WAV。
样例在本机合成，页面展示生产工作流，无需外部服务。

## 业务和数据规则

- `duration` 为 100–12,000 ms；输出 `rate` 为 16,000、24,000 或 48,000 Hz。`tracks` 收最多 12 个片段，`wav` 为 Base64 形式的 16 位 PCM RIFF/WAVE，单、双或四声道，8–48 kHz，最长 12 秒；大小与时长上限不因四声道而放宽。四声道通常为 WAVE_FORMAT_EXTENSIBLE 整数 PCM，须 16 位容器与 16 位有效精度；经典 16 位整数 PCM 的四声道同样可读。原声道按帧内存储顺序编号（第 1 路为首个存储声道），单/双声道照旧。
- `start` 是节目起点，`trim` 是 WAV 源起点，`length` 是同单位持续时间，均为整数 ms，按 `[start,start+length)` 混入。源片段必须完全位于素材内。线性重采样，末端不借用裁边之外的输入。适用于短片段校样，不提供高保真抗混叠降采样。
- 增益以 dB 表示；单声道为等功率声像，双声道为电平平衡。`bus` 为 `voice` 或 `bed`。对白以合成后左右均方能量在 10 ms 窗中检测，不分析文本、语义或对白分离。
- 声道选择：同一录音可建多个片段。四声道片段以 `channels` 选一路（按原单声道声像播放）或按左右顺序选两路不同声道（沿用原立体声平衡），送入对白或底声；未选中的声道不入混音。`channels` 缺省时单声道片段的第 1 路、双声道片段的第 1+2 路照旧；四声道片段必须选路。
- 检测参考：四声道对白片段可用 `reference` 另选一路替代本片段的可听声道参与检测，沿用相同裁边、节目位置、增益与单声道声像，参考不入混音。未设参考的对白按可听信号检测；各片段仍合起来对同一门限判定。未选声道既不入混音也不参与检测。
- 冻结保留母源 WAV 与选路；重开版本可直接改选声道，无需重导素材或重设裁边。格式不符、帧不完整或所选声道不存在时拒绝该草稿并保留当前校样。原单、双声道行为不变。
- 检测达到阈值时只调低底声至给定 dB；`attack` 与 `release` 为从满刻度到目标刻度的线性振幅渐变时长，允许 0 ms。此为离线处理，每段窗口内使用该窗口整体 RMS。
- 报告量化前左右峰值及任何声道越界的帧数；WAV 写出时饱和，并不自动做峰值归一。源文档区可替换已有片段的 WAV；需自行确保新源满足原裁边。

## 工作流

| 工作流 | 接口 | 正常结果 | 替代或失败结果 | 生产检查 |
| --- | --- | --- | --- | --- |
| 双总线混音 | `POST /api/preview` | 生成指定采样率的立体声 PCM WAV 与波形 | 无效声源或时间线不产出校样 | `node tools/workflow.mjs proof` |
| 源裁边与混音对齐 | `POST /api/preview 的 tracks` | 严格按源选段和全局节目刻度重采样 | 源读越界或节目段过长拒绝 | `node tools/workflow.mjs trim` |
| 四声道选路与检测参考 | `POST /api/preview 的 tracks.channels、reference` | 每片段按选定声道监听，参考声道只参与检测 | 格式不符、帧不完整或声道不存在时拒绝并保留当前校样 | `node tools/workflow.mjs channels` |
| 对白侧链 | `POST /api/preview 的 duck.threshold、duck.depth` | 对白检测只控制底声；无活动时底声保真 | 非法门限或压低深度拒绝 | `node tools/workflow.mjs duck` |
| 起压与回升 | `POST /api/preview 的 duck.attack、duck.release` | 在活动翻转时从当前增益沿各方向连续变化 | 非法时长拒绝；零时长立即到目标 | `node tools/workflow.mjs slew` |
| 峰值与 PCM 裁限 | `POST /api/preview 的 tracks.gain` | 超幅以量化前信号计数，输出 WAV 饱和到合法值 | 非 PCM 输入拒绝 | `node tools/workflow.mjs clipping` |
| 导入文档 | `POST /api/preview` | 规范输入进入校样计算 | 非法 UTF-8、JSON 或字段直接拒绝；不覆盖已有冻结资产 | `node tools/workflow.mjs import` |
| 冻结校样 | `POST /api/library` | 相同规范输入与产物复用同一摘要；并行提交只创建一次 | 无法规范化的草稿不会签发 | `node tools/workflow.mjs freeze` |
| 下载版本产物 | `GET /api/library/:id/asset` | 返回冻结资产原始字节、正确媒体类型和文件名 | 不存在的资产返回 404 | `node tools/workflow.mjs download` |
| 重启后复取 | `GET /api/library 与 GET /api/library/:id` | 恢复已有规范文档及成品校样摘要 | 未知或无法读取的版本不会替换当前校样 | `node tools/workflow.mjs reopen` |
| 完整性复核 | `GET /api/library/:id[/asset]` | 元数据与媒体字节读取前均核对内容摘要 | 磁盘内容不匹配时返回 409 | `node tools/workflow.mjs integrity` |

## 代码职责

| 模块 | 参与的生产工作流 |
| --- | --- |
| `product/document.mjs` | 双总线混音、源裁边与混音对齐、四声道选路与检测参考、对白侧链、起压与回升、峰值与 PCM 裁限、导入文档 |
| `product/buses.mjs` | 双总线混音、源裁边与混音对齐、四声道选路与检测参考、对白侧链 |
| `product/channels.mjs` | 四声道选路与检测参考、导入文档 |
| `product/mix.mjs` | 双总线混音、源裁边与混音对齐、四声道选路与检测参考、对白侧链、起压与回升、峰值与 PCM 裁限 |
| `product/wave-write.mjs` | 双总线混音、峰值与 PCM 裁限 |
| `product/index.mjs` | 双总线混音、导入文档、冻结校样 |
| `product/wave-read.mjs` | 源裁边与混音对齐、四声道选路与检测参考 |
| `product/resample.mjs` | 源裁边与混音对齐 |
| `product/detector.mjs` | 对白侧链、起压与回升 |
| `product/envelope.mjs` | 对白侧链、起压与回升 |
| `product/meters.mjs` | 峰值与 PCM 裁限 |
| `server/router.mjs` | 导入文档、冻结校样、下载版本产物、重启后复取、完整性复核 |
| `server/request-body.mjs` | 导入文档 |
| `server/library.mjs` | 冻结校样、下载版本产物、重启后复取、完整性复核 |
| `server/canonical.mjs` | 冻结校样、下载版本产物、重启后复取、完整性复核 |
| `server/atomic-write.mjs` | 冻结校样 |
| `server/environment.mjs` | 重启后复取 |

`web/app.mjs`协调编辑与预览生命周期；`web/channel-select.mjs`提供四声道片段的选路与检测参考控件；`web/surface.mjs`装配本产品校样组件。HTML、CSS、DOM、Canvas 或 HTML Audio 均为原生，无前端框架。

## 存储和验证边界

请求 JSON 最多 6 MiB。预览不持久化。冻结摘要绑定规则版本、规范文档、摘要指标和导出字节。单个文件通过同目录临时文件和排他硬链接发布，同内容重复提交复用原版本。复取会校验内容摘要；最近版本列表只显示最新 20 个。临时文件与最终目录需要位于支持硬链接的本机文件系统上。本应用不提供跨机器同步、账号权限或面向网络的部署。

完整自动化测试套件暂缓。`.project-runtime.json` 中的工作流命令从真实路由操作临时工作目录，不改变用户版本库。
