# dsh-sticky-question

把**当前这一轮的提问**钉在 DSH 聊天区顶部：长回答往下滚，问题一直可见；往回滚到它时自然松开，不会遮住历史消息。

适用于 DeepSeek Harness（DSH）Web / 桌面端的聊天视图。

```
┌───────────────────────────────┐
│  ▸ 你的问题（钉住，滚不走）    │  ← position: sticky
├───────────────────────────────┤
│  回答第一段…                  │
│  回答第二段…（滚到这里）      │
└───────────────────────────────┘
```

## 安装

作为本地 bundle 插件注册进 profile（`shared` 或某个 profile 均可）：

```yaml
# profile 的 cordis.patch.yml 或 package.json 的 dsh.profile.bundles
- insert:
    - id: dsh-sticky-question
      name: dsh-sticky-question
```

或把本仓库目录用 `link:` 挂进 profile 依赖，再把 `dsh-sticky-question` 加进 `dsh.profile.bundles`。

> **必须存在 `cordis.patch.yml`。** 只在 `package.json` 里声明 `dsh.bundle.patch` 而磁盘上没有这个文件时，DSH 不会插入本插件，host 与 client 两半都不会加载，而且**不报错**——现象就是"装了但没反应"。0.1.0 踩的就是这个坑。

加载后无需刷新页面即可生效（客户端模块随页面启动注入）；**升级客户端代码后按 `Ctrl+R` 刷新页面即可**，
只有宿主半（`index.js`）改了才需要重开 DSH。

## 它怎么工作

DSH 2.x 聊天流的真实结构：

```
<滚动容器>
└── <div data-chat-flow-key="…" data-chat-turn="…">   每一轮一行
      └── … <div data-message-bubble>…</div>          用户消息气泡
```

- 源码里**没有** `data-chat-flow` 这个属性。0.1.0 用它做选择器，`querySelector` 恒为 null，所以永远钉不住；
- 分组行另有 `data-chat-group-key`。0.4.0 以为 sticky 只能用于滚动容器的直接子节点，于是上溯；真实结构是 `.scroll > .column[data-chat-flow] > 行`，上溯结果就是钉住整个 `data-chat-flow` 列——这正是「遮住进度和回复」的根因。0.5.0 直接钉问题行本身（sticky 由最近的滚动祖先定位，行在列里照样能钉）；
- 每轮只做三件事：从末尾往前找**最后一个带 `[data-message-bubble]` 的行** → 给**该行本身**加 `data-dsh-pinned-q` → 把**上一根**被钉住的行彻底摘干净（标记、折叠状态、摘要条、工具栏一起清）；
- 折叠只作用于问题内容：给 `[data-message-bubble]` / `[data-message-attachments]` / `referenceSummary` 打 `data-dsq-folded` 隐藏，再插入插件自有的固定高度摘要条；**绝不**给行或任何祖先设 `max-height` / `overflow`；
- 滚动容器靠「向上找到最近的 `overflow-y: auto/scroll` 祖先」定位，所以行被包进 `[data-chat-group-key]` 分组时仍然算得对；
- React 每次流式输出都会换节点，所以标记不写在节点上做缓存，而是由**过滤过的** `MutationObserver`（忽略工具栏自身的改动）+ 120ms 节流 + `requestAnimationFrame` 整轮重算；
- 决策带缓存：键 / 行数 / 展开态 / 尺寸都没变时，不重新测量、不写样式，流式输出不会引发布局抖动；
- 折叠后的行数用原生 `<select>` 选（不是自绘 popup），弹出层由浏览器绘制在 `overflow:hidden` 之外，永远不会被行裁掉，也自带键盘与读屏支持；
- 往回滚到问题上方时，sticky 元素随内容滚出，自动松开，历史消息不会被盖住。

## 配置

```yaml
- insert:
    - id: dsh-sticky-question
      name: dsh-sticky-question
      config:
        logFile: /path/to/dsh-sticky-question.jsonl   # 可选
```

| 键 | 默认值 | 说明 |
|---|---|---|
| `logFile` | `$DSH_HOME/logs/dsh-sticky-question.jsonl`，`$DSH_HOME` 缺失时退到 `~/.dsh/logs/…` | 诊断日志路径；超过 2 MiB 轮转为 `.1` |

## 日志

客户端不直接写盘，事件通过连接层 RPC 通道 `/sticky-question` 交给宿主追加到 JSONL：

| endpoint | 用途 |
|---|---|
| `log` | 追加一行事件 |
| `tail` | 读最近 N 行（默认 100，上限 1000） |
| `info` | 返回日志路径、通道名、版本 |

每行一个 JSON 对象，字段顺序固定：

```json
{"ts":"2026-12-09T05:08:30.412Z","source":"client","event":"repin","version":"0.2.0","state":"pinned:12/34","rows":34,"index":12,"scrollTop":1840}
```

| `event` | 何时出现 | 关键字段 |
|---|---|---|
| `host-loaded` | 插件每次启动 | `channel` |
| `client-loaded` | 页面注入时 | `hasRpc`、`rows` |
| `repin` | 每次钉住决策（同状态节流 1.5s） | `state`、`rows`、`index`、`scrollTop` |
| `apply-failed` / `repin-failed` | 自身异常 | `error` |

`state` 的取值就是排障入口：

| `state` | 含义 | 处理 |
|---|---|---|
| `pinned:<i>/<n>` | 正常，第 i 行被钉住，共 n 行 | — |
| `no-row` | 页面里找不到 `[data-chat-flow-key]` | 客户端版本变了，需按新结构改选择器 |
| `no-bubble:<n>` | 有 n 行，但没有一行带用户气泡 | 会话里还没有用户消息，或气泡标记改名 |
| `unpinnable:<n>` | 0.5.0 起不再产生（改为钉行本身，不再上溯） | — |

同一份信息还会写到 `<html data-dsh-sticky-question="…">`，打开 DevTools 直接看根节点属性即可，不必读日志。

## 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| 完全没反应，日志里也没有 `host-loaded` | 缺 `cordis.patch.yml`，bundle 没插入 | 补 patch 文件后重开 DSH |
| 有 `host-loaded`、没有 `client-loaded` | 客户端模块没注入（`dsh.client` 声明缺失或被 gate 掉） | 检查 `package.json` 的 `dsh.client.platform` |
| `no-row` | DSH 客户端改版，属性名变了 | 按 `app.asar` 里的新属性改 `ROW` |
| 钉住了但滚动时被顶掉 | 祖先链上有 `overflow`/`contain` 打断 sticky | 换成固定浮层方案（见 roadmap） |

## 变更记录

### 0.5.1
- 折叠行数固定为 **1 行**默认值，去掉「留 N 行」选择器（用户 2026-12-14：留一行是默认的，那个按钮就没意义了）——工具栏只剩一个「展开 / 收起」；
- 钉住条背景与回答区分开：主题色 11% 混入的底色 + 左侧 3px 强调边 + 1px 下边框，一眼看得出「上面这条是我的提问」；
- 字号跟随 DSH：不再写死 px，摘要继承聊天正文、工具栏用 ar(--dsw-font-size-sm, 0.875em)，用户改 DSH 字号时一起变；
- 展开态限高 55vh / 480px 并内部滚动（data-dsq-capped），长问题不会把回答挤出屏幕。

### 0.5.0
- **钉住对象改回问题行本身**：0.4.0 一路上溯到滚动容器的直接子节点，在 `.scroll > .column[data-chat-flow] > 行` 里等于钉住并裁剪整列，这是「遮住进度和回复」的根因；
- **行上不再设 `max-height` / `overflow`**：只折叠 `[data-message-bubble]`、`[data-message-attachments]`、`referenceSummary`，用插件自有的固定高度摘要条 `[data-dsq-summary]`（默认 2 行 + 「附件 N」）占位；
- 摘要是独立节点，高度不随文本长度或图片加载变化；进度是 `ChatFlow` 追加的独立行 `[data-chat-running]`，天然不受折叠影响；若将来进度被塞进气泡，则跳过折叠并记 `fold-skipped-running-inside-content`；
- 测量改为「内容签名（节点数 + 字数 + 附件数）比对」，流式改文本不再复用旧高度；`MutationObserver` 增加 `characterData`；
- 多面板时优先选**实际渲染出来**的最后一行，并记录 `stickyParent` / `stickyBlockedBy` 诊断；
- 矮窗口（`innerHeight < 620`）自动收成 1 行；
- `teardown()` 补全：移除 `DOMContentLoaded` 监听、删除自有 `<style>`、清 `<html data-dsh-sticky-question>`、复位 `applied`；
- 工具栏按钮补 `aria-expanded`。

### 0.3.0
- 钉住块可折叠：默认只显示 **3 行**（`max-height` + `overflow: hidden`），右下角工具栏「展开 / 收起」；
- 行数可选 **1/2/3/5/8/不折叠**，选择写进 `localStorage["dsh-sticky-question.lines"]`，刷新后保持；
- 折叠时附件图裁成 56px 窄条，避免一张截图占满视口；
- 只改 `max-height`/`overflow`，`position: sticky` 与钉住判定未变；
- `repin` 日志新增 `clamped / lines / expanded / contentHeight / visibleHeight`。

### 0.4.0
修掉 0.3.0 的四处硬伤（自绘下拉被 `overflow:hidden` 裁掉、旧行残留折叠、分组行选错容器、观察器过宽）：

- 行数选择器改为原生 `<select>`：弹层不再被行裁掉，`aria-label` 自带，焦点不再被 `pointerdown` 的 `preventDefault` 吞掉；
- 记住 `lastPinned`：换轮次 / 换会话时把旧行的标记、`max-height`、工具栏一起清掉，历史提问不会被永久截断；
- 容器改为「最近的 `overflow-y` 祖先」，行数按容器内全部 `[data-chat-flow-key]` 统计，分组行（`data-chat-group-key`）不再只算第一组；
- 工具栏绑定 flow key，React 复用节点换了 key 时重建，避免点了没反应；
- 选「不折叠」时解除折叠、隐藏「展开/收起」、只留下选择器（否则改不回来）；
- `MutationObserver` 过滤工具栏自身改动 + 120ms 节流 + 决策缓存；尺寸变化改由钉住气泡上的 `ResizeObserver` 触发；
- `document.body` 尚未存在时等 `DOMContentLoaded` 再启动；重复 `apply()` 直接返回；
- 日志轮转先删旧 `.1` 再改名（Windows 上 `rename` 到已存在文件会失败，0.3.0 的轮转实际一直没生效）。

### 0.2.0
- 修正选择器：`[data-chat-flow]` → `[data-chat-flow-key]`（旧值在 2.x 里不存在，导致从未生效）；
- 分组行场景上溯到滚动容器直接子节点，避免 sticky 被包在小容器里失效；
- 新增 host 侧日志 sink（RPC 通道 `/sticky-question`，JSONL、2 MiB 轮转）与 `<html data-dsh-sticky-question>` 诊断属性；
- 新增 `client-loaded` / `apply-failed` / `repin-failed` 事件，插件自身异常不再静默。

### 0.1.0
- 首版：给最后一轮用户消息加 `position: sticky`。

## 许可

MIT，见 [LICENSE](LICENSE)。
