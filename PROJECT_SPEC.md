# 留声隙 · 项目规格

## 使用场景

对白后期混音师使用16 位单/双声道 PCM WAV、时间线片段、声像和音量、侧链阈值与渐变时长。在采样轴对齐对白和底声，检测前景活动并以渐变包络压低背景，量测左右峰值后冻结并导出立体声 WAV。
样例在本机合成，页面展示生产工作流，无需外部服务。

## 业务和数据规则

- 短稿 `duration` 为 100–12,000 ms，走 `POST /api/preview` 的 Base64 内联声源；长稿为 12,001–1,800,000 ms（最长三十分钟），走 `POST /api/sessions` 的 multipart 流式上传。输出 `rate` 为 16,000、24,000 或 48,000 Hz。`tracks` 收最多 12 个片段，`wav` 为 16 位 PCM RIFF/WAVE，单声道或双声道，8–48 kHz，短稿 Base64 最长 12 秒，长稿原录音最长 30 分钟并直接落盘、不整稿入内存。
- `start` 是节目起点，`trim` 是 WAV 源起点，`length` 是同单位持续时间，均为整数 ms，按 `[start,start+length)` 混入。源片段必须完全位于素材内。线性重采样，末端不借用裁边之外的输入，裁边与重采样保留节目轴。适用于短片段校样，不提供高保真抗混叠降采样。
- 增益以 dB 表示；单声道为等功率声像，双声道为电平平衡。`bus` 为 `voice` 或 `bed`。对白以合成后左右均方能量在按节目零点起算的 10 ms 窗中检测，末窗按实际帧数，不分析文本、语义或对白分离。
- 检测达到阈值时只调低底声至给定 dB；`attack` 与 `release` 为从满刻度到目标刻度的线性振幅渐变时长，允许 0 ms。此为离线处理，每段窗口内使用该窗口整体 RMS。
- 报告量化前左右峰值及任何声道越界的帧数；WAV 写出时饱和，并不自动做峰值归一。源文档区可替换已有片段的 WAV；需自行确保新源满足原裁边。
- 长稿混音两遍流式完成：第一遍只渲染对白总线并产出窗口检测表与增益表，第二遍分秒块渲染对白与底声、量化并直接写盘。任意顺序和长度取得的 PCM 都按帧索引纯函数计算，逐帧等于从头连续渲染的对应结果。
- 单份处理从接收、生成到供播，服务端同时持有的音频数据及副本（编码输入输出、解码与中间样本）不超过 5,760,000 字节；未读入内存的磁盘内容不计。交给播放器的是一条 16 位立体声 WAV，头部采样率与音频字节数与实际一致。
- 试听入口在本次服务运行期间对应当次提交，注册表只在内存、重启清空；改稿或重复提交产生新入口，不覆盖旧入口。接手者只持有试听链接，不传原录音、不保持制作页在线、不从头播或先下载整稿，浏览器凭 HTTP Range 任意前后跳转。

## 工作流

| 工作流 | 接口 | 正常结果 | 替代或失败结果 | 生产检查 |
| --- | --- | --- | --- | --- |
| 双总线混音 | `POST /api/preview` | 生成指定采样率的立体声 PCM WAV 与波形 | 无效声源或时间线不产出校样 | `node tools/workflow.mjs proof` |
| 源裁边与混音对齐 | `POST /api/preview 的 tracks` | 严格按源选段和全局节目刻度重采样 | 源读越界或节目段过长拒绝 | `node tools/workflow.mjs trim` |
| 对白侧链 | `POST /api/preview 的 duck.threshold、duck.depth` | 对白检测只控制底声；无活动时底声保真 | 非法门限或压低深度拒绝 | `node tools/workflow.mjs duck` |
| 起压与回升 | `POST /api/preview 的 duck.attack、duck.release` | 在活动翻转时从当前增益沿各方向连续变化 | 非法时长拒绝；零时长立即到目标 | `node tools/workflow.mjs slew` |
| 峰值与 PCM 裁限 | `POST /api/preview 的 tracks.gain` | 超幅以量化前信号计数，输出 WAV 饱和到合法值 | 非 PCM 输入拒绝 | `node tools/workflow.mjs clipping` |
| 导入文档 | `POST /api/preview` | 规范输入进入校样计算 | 非法 UTF-8、JSON 或字段直接拒绝；不覆盖已有冻结资产 | `node tools/workflow.mjs import` |
| 冻结校样 | `POST /api/library` | 相同规范输入与产物复用同一摘要；并行提交只创建一次 | 无法规范化的草稿不会签发 | `node tools/workflow.mjs freeze` |
| 下载版本产物 | `GET /api/library/:id/asset` | 返回冻结资产原始字节、正确媒体类型和文件名 | 不存在的资产返回 404 | `node tools/workflow.mjs download` |
| 重启后复取 | `GET /api/library 与 GET /api/library/:id` | 恢复已有规范文档及成品校样摘要 | 未知或无法读取的版本不会替换当前校样 | `node tools/workflow.mjs reopen` |
| 完整性复核 | `GET /api/library/:id[/asset]` | 元数据与媒体字节读取前均核对内容摘要 | 磁盘内容不匹配时返回 409 | `node tools/workflow.mjs integrity` |
| 长稿流式接收 | `POST /api/sessions` | 原录音 multipart 直接落盘，内存只保留活动写缓冲 | 非 PCM、超 30 分钟或引用缺失拒绝 | `node tools/longform-check.mjs` |
| 长稿生成与内存预算 | `POST /api/sessions` 的两遍流式混音 | 检测表与增益表一次构建，秒块渲染写盘，峰值音频内存 ≤ 5,760,000 字节 | 预算超限或区间非法拒绝 | `node tools/longform-check.mjs` |
| 长稿区间确定性 | 产品层 `renderPrepared` 任意区间 | 任意顺序长度的 PCM 逐帧等于从头连续计算 | 区间越界拒绝 | `node tools/longform-check.mjs` |
| 当次试听与跳转 | `GET /api/sessions/:id/wav` | Range 返回 206 与正确 Content-Range，支持任意前后跳 | 入口随服务结束失效返回 404，非法 Range 返回 416 | `node tools/longform-check.mjs` |
| 末窗与回升 | 长稿 10 ms 窗检测与包络 | 末窗按实际帧数计 RMS，起压 15、回升 300 ms 行为与短稿一致 | 门限不达标窗不触发 | `node tools/longform-check.mjs` |

## 代码职责

| 模块 | 参与的生产工作流 |
| --- | --- |
| `product/document.mjs` | 双总线混音、源裁边与混音对齐、对白侧链、起压与回升、峰值与 PCM 裁限、导入文档 |
| `product/buses.mjs` | 双总线混音、源裁边与混音对齐、对白侧链 |
| `product/mix.mjs` | 双总线混音、源裁边与混音对齐、对白侧链、起压与回升、峰值与 PCM 裁限 |
| `product/wave-write.mjs` | 双总线混音、峰值与 PCM 裁限 |
| `product/index.mjs` | 双总线混音、导入文档、冻结校样 |
| `product/wave-read.mjs` | 源裁边与混音对齐 |
| `product/resample.mjs` | 源裁边与混音对齐 |
| `product/detector.mjs` | 对白侧链、起压与回升 |
| `product/envelope.mjs` | 对白侧链、起压与回升 |
| `product/meters.mjs` | 峰值与 PCM 裁限 |
| `product/budget.mjs` | 长稿生成与供播的音频内存预算台账 |
| `product/wave-stream.mjs` | 长稿流式接收、长稿区间确定性 |
| `product/wave-stream-write.mjs` | 长稿生成与内存预算、峰值与 PCM 裁限 |
| `product/long-document.mjs` | 长稿流式接收、长稿区间确定性 |
| `product/stream-mix.mjs` | 长稿生成与内存预算、长稿区间确定性、末窗与回升 |
| `server/multipart.mjs` | 长稿流式接收 |
| `server/sessions.mjs` | 当次试听与跳转、长稿生成与内存预算 |
| `server/range-serve.mjs` | 当次试听与跳转 |
| `server/router.mjs` | 导入文档、冻结校样、下载版本产物、重启后复取、完整性复核、长稿流式接收、当次试听与跳转 |
| `server/request-body.mjs` | 导入文档 |
| `server/library.mjs` | 冻结校样、下载版本产物、重启后复取、完整性复核 |
| `server/canonical.mjs` | 冻结校样、下载版本产物、重启后复取、完整性复核 |
| `server/atomic-write.mjs` | 冻结校样 |
| `server/environment.mjs` | 重启后复取 |

`web/app.mjs`协调编辑与预览生命周期；`web/surface.mjs`装配本产品校样组件。HTML、CSS、DOM、Canvas 或 HTML Audio 均为原生，无前端框架。

## 存储和验证边界

请求 JSON 最多 6 MiB。短稿预览不持久化。冻结摘要绑定规则版本、规范文档、摘要指标和导出字节。单个文件通过同目录临时文件和排他硬链接发布，同内容重复提交复用原版本。复取会校验内容摘要；最近版本列表只显示最新 20 个。临时文件与最终目录需要位于支持硬链接的本机文件系统上。

长稿原录音与校样落在 `MEDIA_HOME/sessions/<入口标识>/`，服务启动时清空重建；试听注册表只在内存，故入口仅本次运行有效、重启即失效。接收采用 multipart 流式落盘，处理分秒块进行，全程服务端同时持有的音频字节不超过 5,760,000；供播用 HTTP Range 读取磁盘文件，不把整稿读入内存。本应用不提供跨机器同步、账号权限或面向网络的部署。

完整自动化测试套件暂缓。`.project-runtime.json` 中的工作流命令从真实路由操作临时工作目录，不改变用户版本库；`tools/longform-check.mjs` 以 48 kHz、二十分钟另七毫秒的长稿演练接收、预算、区间确定性、末窗检测、回升与 Range 跳转。
