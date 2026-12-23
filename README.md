# ProgressDeck · 工作进展工作台

**English** | [中文](#中文)

ProgressDeck is a progress workbench plugin for Obsidian. It tracks your ongoing study & research **works** — each work is a note in your vault, the vault is the single source of truth, and every number on the workbench is derived from your documents in real time. Nothing is hand-filled.

It is built for the real pain of running many parallel works at once: which work has moved, which has gone quiet, what the next step is — all on one dashboard.

For the design rationale and how this project iterates, see [docs/设计说明.md](docs/设计说明.md) (中文).

## How a note becomes a work

Write a `status` property on a note with one of the five stages: 计划 (plan) / 进行 (active) / 在用 (in use) / 搁置 (hold) / 完成 (done). Any other value is kept in the note but hidden from the workbench (settled). Optional properties: `domain` (nested domain path), `priority`, `next`, `review`, `parent`. Checklists (`- [ ]`) in the note body become the completion ratio.

## Features

- **Work list** — grouped by domain (tree-shaped: a parent work is followed by its children), search, and a consistency check line at the bottom. A one-line notice surfaces due reviews / stale warnings / missing #Archive and opens the matching sub-list
- **Domain tree** — nested domain paths grow automatically from your works; file works by drag & drop (with undo), create sub-domains (two entries), rename a branch with batch rewrite
- **Two classifications** — switch the left pane between *by domain* and *by assistant*. In assistant mode a rail of assistants (taken from the ledger's 「助手」 column) narrows the domain tree to the domains that assistant touches. Union semantics: a work with sessions from several assistants appears under each of them; works with no session get their own 「无会话」 group
- **In-place editing** — status / priority / domain dropdowns and next-step / review inputs on the detail page write straight back to the note properties
- **Sorting, filtering, folding** — three sort modes (by domain / by name / by priority), filter by domain, assistant or status tab, collapsible groups and parent rows, responsive three-column → single-column layout
- **Sessions (read-only)** — goal-guard sessions hang onto works via document anchors; a Feishu 「会话登记」 ledger can be attached through lark-cli. Both degrade gracefully: unavailable means hidden, nothing breaks
- **Theme friendly** — only Obsidian theme variables, follows light/dark; container queries adapt to sidebars

## Install

- Download `main.js`, `manifest.json`, `styles.css` from Releases into `<vault>/.obsidian/plugins/progressdeck/`, then enable it in Community plugins
- Or with BRAT: add this repository as a beta source

## The Feishu ledger (optional, read-only)

Fill four fields in the plugin settings (lark-cli path / base token / table id / profile) and ProgressDeck reads your 「会话登记」 table via lark-cli: user identity first, bot fallback, results cached for 10 minutes. The table is expected to contain 对话名称 / 助手 / 状态 / OB锚定文档 (the anchor column naming the **local Obsidian note** a session hangs onto; previous field names 锚定文档 / 落档文档 are still accepted) / session ID. Leave anything empty or remove lark-cli and the workbench simply hides the Feishu rows.

## Development

```bash
npm install
npm test          # 60 unit tests
npm run build     # type check + bundle
npm run install:vault -- <vault path>   # build & copy into a vault
```

`demo/index.html` is the standalone design prototype (P0 archive); `src/goalGuardReader.ts` and `src/feishuReader.ts` implement the two session sources.

## License

[MIT](LICENSE)

---

## 中文

ProgressDeck 是一个 Obsidian 工作进展工作台插件，用来跟进**并行进行的学习与研究工作**。每项工作就是库里的一篇文档——vault 是唯一真相源，工作台上的所有数字都由文档字段实时派生，没有手填统计。

设计理念与迭代方式见 [docs/设计说明.md](docs/设计说明.md)。

### 一篇文档怎样成为「工作」

在属性里写 `status`（计划 / 进行 / 在用 / 搁置 / 完成；其它值会沉降——数据保留、工作台不显示）。可选：`domain`（域路径，斜杠分级）、`priority`（高/中/低）、`next`（下一步一句话）、`review`（下次回顾日期）、`parent`（挂到主选题）。正文里的 `- [ ]` 清单自动算出勾选率。

### 功能

- **工作列表**：按域分组（树形，子跟父）、可搜索，三种排序（按域 / 按名称 / 按优先级）；底部口径自洽校验。顶部一行提醒线列出待回顾 / 静默预警 / 待补 #Archive，点击进入对应子列表
- **域树**：多级域路径从工作文档自动生长；拖放归域（带撤销）、右键重命名（批量改前缀）、两个入口新建子域；「全部工作」不接受投放、拖到「未归域」= 清空
- **两种分类**：左栏可在「按域」与「按助手」之间切换——按助手时最左多一列助手标签（取自台账「助手」列），域树收窄为该助手涉足的域；并集口径，一篇工作挂了几个助手的会话就出现在几个组里；没挂会话的工作单独成「无会话」组
- **工作台内修改**：详情页状态下拉 / 优先级下拉 / 域下拉 / 下一步输入 / 回顾日期（带清除），约 1 秒写回文档属性
- **三个跟进信号**：勾选率（正文 `- [ ]`）、最近动静（修改时间 → 静默 N 天）、下一步 + 下次回顾（`review` 到期进提醒线的「待回顾」子列表）；`status: 完成` 却没打 `#Archive` 会进「待补」提醒
- **会话（只读）**：goal-guard 会话按锚定文档挂接；飞书「会话登记」台账按「OB锚定文档」列（指本地 Obsidian 文档）经 lark-cli 挂接（user 优先 bot 兜底、10 分钟缓存）。两源都不可用时自动隐藏，工作台照常
- **布局**：只用 Obsidian 主题变量（深浅色跟随）；三栏 → 单栏自适应，塞进侧边栏也能用

### 安装

- 从 Releases 下载 `main.js`、`manifest.json`、`styles.css` 放进 `<vault>/.obsidian/plugins/progressdeck/`，在第三方插件里启用
- 或用 BRAT 添加本仓库

### 飞书台账（可选，只读）

在设置页填四项（lark-cli 路径 / base token / table id / profile），ProgressDeck 会经 lark-cli 读取你的「会话登记」表：user 身份优先、失败退 bot，结果缓存 10 分钟。表内需含 对话名称 / 助手 / 状态 / OB锚定文档（指向**本地 Obsidian 文档**的锚列；历史列名「锚定文档」「落档文档」仍兼容）/ session ID 字段。任何一项留空或 lark-cli 不在，工作台只是隐藏飞书行，其余照常。

### 开发

```bash
npm install
npm test          # 60 项单元测试
npm run build     # 类型检查 + 打包
npm run install:vault -- <库路径>   # 构建并装进某个库
```

`demo/index.html` 是设计阶段的独立演示稿（P0 存档）；`src/goalGuardReader.ts` 与 `src/feishuReader.ts` 是两个会话数据源的实现。

### License

[MIT](LICENSE)
