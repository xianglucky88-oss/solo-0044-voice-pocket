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

## 冻结分轨与续传

一次冻结签发三件音频，均从节目零点起、同采样率同帧数、立体声、保留静音段：

- `GET /api/library/:id/asset`：原有 **16 位 PCM 立体声混音 WAV**（字节与旧版一致）。
- `GET /api/library/:id/voice`：实际混入的对白，**32 位 IEEE 浮点立体声 WAV**，保留超幅电平。
- `GET /api/library/:id/bed`：侧链让位后的底声，同为 **32 位浮点 WAV**。

`GET /api/library/:id` 返回整套状态（`complete`/`stemsComplete`/`handoffable`、每件的字节数、SHA-256、ETag、格式与下载地址）。两轨线性相加后按原规则取整饱和，与监听混音逐样相差不超过一个 LSB。声轨支持 `Range: bytes=<offset>-` 续传（`206`/`Content-Range`），可用 `If-Range`/`If-Match` 或 `digest` 参数核对身份；身份不符返回 4xx。任一件缺失或摘要不符，整套标记为不可交接，三个地址都不再提供字节（状态地址返回 `409` 并附带标记），也不会用当前草稿或其他版本补造。旧的单混音冻结记录仍可在 `/asset` 试听下载，但 `stemsComplete` 为 `false`。相同规范输入重复冻结复用同一版本号与原字节。

## 检查

`npm run check` 检查所有 JavaScript 模块语法，`npm run demo` 通过本机 HTTP 服务演练核心产物。完整测试套件暂缓；[项目规格](PROJECT_SPEC.md)列出全部生产工作流检查和输入边界。
