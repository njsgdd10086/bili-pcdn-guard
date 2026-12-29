# Bili PCDN Guard

一个 B 站网页视频的 PCDN 规避插件（Edge / Chromium，Manifest V3）。

它不靠封域名，而是在播放接口返回后逐条改写视频流和音频流：

- 优先使用 B 站原本返回的普通 CDN 地址。
- 对符合条件、但只给了 PCDN 的流，把其中的 `/upgcxcode/...` 备份地址直接换到实测可用的 `upos-sz-*` 镜像；**路径和签名参数原样保留，只换主机名**。
- 某条流如果连可改写的备份路径也没有，就保留 B 站原始地址兜底，绝不把一条流清空。
- 弹窗可随时关闭插件（只影响之后的播放请求；已加载的页面刷新一次即可恢复原始地址）。
- 弹窗上方仍显示当前页状态；下方三个数字是所有 B 站页面的持久累计，跨标签页、刷新和浏览器重启保留。

当前版本：**0.2.0** · [GitHub 仓库](https://github.com/njsgdd10086/bili-pcdn-guard) · [Releases](https://github.com/njsgdd10086/bili-pcdn-guard/releases/latest)

## 安装方法（二选一）

### 方法 1：把这句话复制给你的 Agent

> 帮我安装 https://github.com/njsgdd10086/bili-pcdn-guard 并开启

适合有桌面或浏览器操作能力的编码 Agent（如 Codex、Claude Code、DeepSeek Harness 等）。

给 Agent 的补充说明（它读得到本 README 时通常会自行照做）：从最新 [Release](https://github.com/njsgdd10086/bili-pcdn-guard/releases/latest) 下载 `bili-pcdn-guard-0.2.0.zip`，解压到固定目录；在 Edge 的 `edge://extensions` 打开开发人员模式，加载包含 `manifest.json` 的解压目录，把 **Bili PCDN Guard** 固定到工具栏，刷新 B 站视频页即可。**不要**修改 DNS、hosts 或系统代理，也不要把 PCDN 域名重新加进 AdBlock。

### 方法 2：手动安装

1. 打开 [Releases](https://github.com/njsgdd10086/bili-pcdn-guard/releases/latest)，下载 `bili-pcdn-guard-0.2.0.zip` 并解压（不要直接加载 zip）。
2. Edge 地址栏打开 `edge://extensions`；Chrome 用 `chrome://extensions`。打开「开发人员模式」。
3. 点击「加载解压缩的扩展」，选择解压后包含 `manifest.json` 的文件夹。
4. 点工具栏的拼图图标，把 **Bili PCDN Guard** 固定到工具栏。
5. 回到 B 站视频页，按 **F5** 刷新。点击扩展图标可查看当前页状态和全站累计统计。

更新插件时：重新下载新版 Release 覆盖原解压目录（或在 `edge://extensions` 点击「重新加载」），再刷新 B 站视频页。

## 为什么不是简单封域名

实测时 B 站的 PCDN 主线路几乎覆盖全部视频流和音频流，而且通常没有任何普通 CDN 备用。把 `mcdn.bilivideo.cn` 和 `edge.mountaintoys.cn` 整个封掉，会让音频候选变成 0 条，播放器报 `网络异常 4004`。

所以这个插件改成“按 URL 改写 + 逐流安全回退”，而不是在浏览器网络层按域名拦截。

## 实测结果（2026-12-30，当前网络）

- 抓取 15 个热门视频的 `playurl` 响应：共 105 条音视频流，原始 315 个 URL 槽位，其中 296 个是 PCDN、19 个是普通 CDN。
- 改写后：**105/105 条流的主线路都变成普通 CDN，PCDN URL 数为 0**；296 个原始 PCDN 地址全部被剔除；没有流被清空。
- 对 105 条流的第一个合格 PCDN 备份路径，分别替换到 5 个 `upos` 镜像并发送 `Range: bytes=0-1023` 的 GET：**525/525 个请求全部返回 HTTP 206**。
- 本机 Edge 159 实际登录态播放：弹窗显示 1 次播放响应、18 条流、51 个 PCDN 地址被剔除、0 条兜底；视频以 1080P 60 帧正常播放，进度持续推进。
- 多页面累计实测：第一个视频（18 条流、51 个地址）后累计为 18 / 51 / 0；打开第二个视频（本页 21 条流）后累计变为 38 / 108 / 0；切回第一页时上方仍显示第一页的 18 条流，底部累计保持不变。

`tools/audit-live.cjs` 可以重新跑在线审计；数字会随 B 站调度变化。

## 弹窗怎么读

- **上方状态卡**：只显示当前标签页本次加载的状态（处理了多少次播放响应、多少条流，以及本页的 PCDN 情况）。
- **「所有 B 站页面累计」三行**：显示所有 B 站页面累加的保护结果，和当前标签页无关。跨标签页、刷新、关闭重开都保留，存在 `chrome.storage.local`。
  - **条流改用普通 CDN**：累计多少条视频/音频流已经改到普通 CDN。
  - **个 PCDN 地址已剔除**：累计从流的首选/备用地址列表里删掉了多少个 PCDN URL。
  - **条流保留 PCDN 兜底**：累计完全没有合格普通 CDN 候选的流数量。实时审计中为 0；只有遇到新格式、异常接口或无法改写的路径才会增加。
- 累计从插件更新到 0.2.0 后开始统计；卸载/重装扩展会清空累计。当前版本没有单独的“清零”按钮。
- 右上角开关关闭后，B 站响应会原样通过，不再改写。设置存在 `chrome.storage.local`。

## 实现方式

| 文件 | 作用 |
|---|---|
| `src/core.js` | 纯函数：识别 PCDN、匹配 playurl 接口、生成镜像候选、逐流改写并统计 |
| `src/page.js` | 在页面 MAIN world 运行的拦截器：包装 `fetch`、`XMLHttpRequest`，并接管 `window.__playinfo__` 赋值（登录态首屏数据常见） |
| `src/content.js` | 隔离世界桥接：同步开关、读取页面统计、响应弹窗查询 |
| `src/background.js` | Service Worker：串行接收各页面的增量并累加三个持久总计，避免多标签丢失更新 |
| `src/popup.*` | 工具栏弹窗：开关、当前页状态、所有页面累计统计 |
| `manifest.json` | MV3 清单；只在 `www.bilibili.com` 和 `player.bilibili.com` 生效 |
| `icons/` | 本地生成的 16/32/48/128 图标 |
| `tests/` | 28 项 Node 自动化测试，含 fetch / XHR / 内嵌 `__playinfo__` / 并发累计 |
| `tools/audit-live.cjs` | 在线审计，检查每一条流都没有被清空、PCDN 是否剔除干净 |

### 当前使用的镜像

`src/core.js` 的 `REHOST_CDN_HOSTS` 按本机实测首字节速度排序：

1. `upos-sz-estgoss.bilivideo.com`
2. `upos-sz-mirrorcos.bilivideo.com`
3. `upos-sz-mirrorzos.bilivideo.com`
4. `upos-sz-mirrorcoso1.bilivideo.com`
5. `upos-sz-mirrorbd.bilivideo.com`

注意：`upos-sz-mirrorhwo1.bilivideo.com`、`upos-sz-estghw.bilivideo.com` 在实测中对这类备份路径会 302 到 `yirujs.com` 等其它域名，所以**没有**放进改写列表。B 站原始响应里本来就有的普通 CDN 地址仍会原样保留。

### 改写的边界

- 只会对 PCDN 域名（`mcdn.bilivideo.cn`、`mountaintoys.cn`、`szbdyd.com` 及其子域）动手。
- 只把路径以 `/upgcxcode/` 开头的备份 URL 换主机。带 `/v1/resource` 前缀的 PCDN 主 URL 在镜像上实测会 403，不会被用来改写。
- 保留 URL 的原始路径、查询串和签名。整个链路只是运行在页面内改了 JSON 中的 URL 主机名，没有代理流量、没有外部服务器。
- 只有原始响应里一条流存在普通 CDN URL 或可改写备份时才会删除该流的 PCDN；没有候选的流原样不动。

## 已知限制

- 依赖 B 站当前的签名方式：签名与对象路径绑定，镜像主机接受该签名。如果以后 B 站改成“签名绑定主机名”，改写后的地址会失败；届时把弹窗开关关掉并刷新即可恢复。当前 525 次实测全部可用，但这不是官方接口承诺。
- 只处理桌面网页的 `playurl` 响应（含 UGC、番剧/课堂等走 playurl 的页面）和登录态内嵌的 `window.__playinfo__`。直播、客户端、其它视频接口不在范围内。
- 极少数流可能只有无法改写的 PCDN URL，这时会保留 PCDN 兜底并显示在弹窗中；它不会被清空。
- 不修改 DNS、系统 hosts 或代理。不要把之前 AdBlock 的两条 PCDN 域名规则重新打开，否则会绕过插件的逐流判断。
- 在安装或更新插件之后已经打开的视频页需要刷新一次，新的 MAIN-world 脚本才会注入。
- 对某些用户脚本（如其它 PCDN 拦截脚本）同时改写同一份 playurl 的情况没有兼容性保证；建议一次只启用一个。

## 开发与测试

无第三方运行时依赖，只需要 Node.js：

```powershell
node --test tests/core.test.cjs tests/page-smoke.test.cjs tests/background.test.cjs tests/manifest.test.cjs
node tools/audit-live.cjs 15
```

`tests/manifest.test.cjs` 会静态解析弹窗和页面脚本，提前发现语法错误、缺失资源；`tests/page-smoke.test.cjs` 在 Node `vm` 中模拟 fetch、XHR 和 `window.__playinfo__`，不访问真实视频站。

修改 `src/` 后，到 `edge://extensions` 的 Bili PCDN Guard 卡片点「重新加载」，再刷新 B 站视频页。

## 隐私

- 不发送遥测，不连接扩展自己的任何服务器，不读取 B 站登录 Cookie。
- 仅申请 `storage`（保存开关）和 `activeTab`（弹窗读取当前标签页），站点权限仅限 `www.bilibili.com`、`player.bilibili.com`。
- 页面内只在 `playurl` JSON 与 `window.__playinfo__` 上操作；`localStorage` 只写一个 `bili-pcdn-guard:enabled` 开关供刷新后快速读取。
- 累计数字保存在 `chrome.storage.local` 的 `totals` 键里，只有三个计数和最后更新时间。

## 许可证

[MIT](LICENSE) © 2026 njsgdd10086
