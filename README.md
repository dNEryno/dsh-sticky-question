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

加载后无需刷新页面即可生效（客户端模块随页面启动注入）；升级插件版本需要重开 DSH。

## 它怎么工作

DSH 2.x 聊天流的真实结构：

```
<滚动容器>
└── <div data-chat-flow-key="…" data-chat-turn="…">   每一轮一行
      └── … <div data-message-bubble>…</div>          用户消息气泡
```

- 源码里**没有** `data-chat-flow` 这个属性。0.1.0 用它做选择器，`querySelector` 恒为 null，所以永远钉不住；
- 分组行另有 `data-chat-group-key`；`position: sticky` 只对**滚动容器的直接子节点**生效，气泡若被包在分组里，需要先上溯到那个子节点；
- 每帧只做三件事：清掉旧标记 → 从末尾往前找**最后一个带 `[data-message-bubble]` 的行** → 给该行的直接祖先（滚动容器的子节点）加 `data-dsh-pinned-q`；
- React 每次流式输出都会换节点，所以标记不写在节点上做缓存，而是由 `MutationObserver` + `requestAnimationFrame` 防抖后整轮重算；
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
| `unpinnable:<n>` | 找到气泡但上溯不到滚动容器的直接子节点 | 分组结构变了 |

同一份信息还会写到 `<html data-dsh-sticky-question="…">`，打开 DevTools 直接看根节点属性即可，不必读日志。

## 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| 完全没反应，日志里也没有 `host-loaded` | 缺 `cordis.patch.yml`，bundle 没插入 | 补 patch 文件后重开 DSH |
| 有 `host-loaded`、没有 `client-loaded` | 客户端模块没注入（`dsh.client` 声明缺失或被 gate 掉） | 检查 `package.json` 的 `dsh.client.platform` |
| `no-row` | DSH 客户端改版，属性名变了 | 按 `app.asar` 里的新属性改 `ROW` |
| 钉住了但滚动时被顶掉 | 祖先链上有 `overflow`/`contain` 打断 sticky | 换成固定浮层方案（见 roadmap） |

## 变更记录

### 0.2.0
- 修正选择器：`[data-chat-flow]` → `[data-chat-flow-key]`（旧值在 2.x 里不存在，导致从未生效）；
- 分组行场景上溯到滚动容器直接子节点，避免 sticky 被包在小容器里失效；
- 新增 host 侧日志 sink（RPC 通道 `/sticky-question`，JSONL、2 MiB 轮转）与 `<html data-dsh-sticky-question>` 诊断属性；
- 新增 `client-loaded` / `apply-failed` / `repin-failed` 事件，插件自身异常不再静默。

### 0.1.0
- 首版：给最后一轮用户消息加 `position: sticky`。

## 许可

MIT，见 [LICENSE](LICENSE)。
