# 更新日志

> 以下为本机自用版的全中文修改记录，整理自 README 的变更记录。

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
