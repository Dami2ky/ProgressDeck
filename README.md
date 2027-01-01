# ProgressDeck · 工作进展工作台

**English** | [中文](#中文)

ProgressDeck is a progress workbench plugin for Obsidian. It tracks your ongoing study & research **works** — each work is a note in your vault, the vault is the single source of truth, and every number on the workbench is derived from your documents in real time. Nothing is hand-filled.

It is built for the real pain of running many parallel works at once: which work has moved, which has gone quiet, what the next step is — all on one dashboard.

For the design rationale and how this project iterates, see [docs/设计说明.md](docs/设计说明.md) (中文).

## How a note becomes a work

Write a `status` property on a note with one of the five stages: 计划 (plan) / 进行 (active) / 在用 (in use) / 搁置 (hold) / 完成 (done). Any other value is kept in the note but hidden from the workbench (settled). Optional properties: `domain` (nested domain path), `priority`, `next`, `review`, `parent`. Checklists (`- [ ]`) in the note body become the completion ratio.

## Features

- **Focus work (default tab)** — lists high-priority works; a work that has a high-priority descendant is pulled in on the way up as a faint ancestor row. Toggle between 「高优先级」 and 「全部未结项」. A global switch 「显示已完成 / 搁置」 (off by default) uses one definition across lists, sidebar counts and empty states
- **By domain** — domain tree grown from `domain` paths with live counts; drag & drop (with undo), rename branch, create sub-domains; the page title is the current domain name. A dedicated 「‹ 收起左栏 / › 展开左栏」 button in the page header collapses the rail into a 28px vertical strip showing the currently selected domain's full path (or 「全部工作」); switching domains does not change the collapsed state, and clicking the strip brings the rail back; inside each domain group, works are laid out as a tree using the same rule as the tree sort: within each level, works without children come first and works with children come after, and only then are they ordered by name / priority; a parent stays above and its children nest indented under it (multi-level, same on assistant pages), while a child whose parent is filtered out or sits in another domain stays a top-level row
- **By assistant** — the rail lists agent instances derived from the ledger's 「助手」×「设备」: assistants in the 「共享多端助手」 setting (default `豆包工作`) merge across devices into one agent, every other assistant splits by device (e.g. `Hermes@MBP14` and `Hermes@ECS` are separate agents; the rail tags each instance with its device only when an assistant has more than one). The rail is 164px wide, no hierarchy, fits `DeepSeekHarness`, topped by 「全部智能体」 which lists every assistant-attached work grouped by agent; a dedicated 「‹ 收起左栏 / › 展开左栏」 button in the page header collapses the rail into a 28px strip showing the selected agent (device · assistant, or 「全部智能体」) without changing the main view; selecting an agent groups by the 「智能体项目」 column, header reads `device · assistant` (missing device falls back to `MBP14`); only ledger rows whose 「OB锚定文档」 points at the work note itself count on this page — parent/child document anchors are not inherited (the detail page's related-sessions list keeps its wider reach)
- **Compact rows** — title, status, priority badge (hidden when unset), latest activity (mtime → today / yesterday / N days ago), ↗ open note in split, › detail page
- **Group collapse** — group headers on the By domain / By assistant pages have a ▸ toggle: click to fold the whole group (header and count stay), click again to unfold; per-session memory that survives tab switching
- **Retire & domain cascade** — a work that is 「完成」+ #Archive'd + leaf gets a 「清理」 button (visible with 「显示已完成 / 搁置」 on): one click removes `status / domain / parent / next / review / priority` from the frontmatter (body and #Archive stay, 10-second undo restores all six); changing a parent work's domain cascades to every descendant work (notes without status untouched), and the notice undo restores each note's own previous value
- **Detail page** — next-step editor, review / stale / domain / parent grid, task checklist (completed items are hidden; ticking an open item writes the `- [ ]` line back to the note body using its original index), related sessions, child documents — one card per row; the review date commits on blur / Enter and accepts years 2000–2100 only; status / priority / domain / parent still edit in place
- **Search** — title filter in the topbar, applies to all three tabs, IME-safe
- **Sessions (read-only)** — goal-guard sessions hang onto works via document anchors; a Feishu 「会话登记」 ledger can be attached through lark-cli. The assistant page tells apart three ledger states: not configured (with an 「打开设置 →」 button) / read failed (with a retry button) / ready but empty; both degrade gracefully
- **Theme friendly** — only Obsidian theme variables, follows light/dark; container queries adapt to sidebars

## Install

- Download `main.js`, `manifest.json`, `styles.css` from Releases into `<vault>/.obsidian/plugins/progressdeck/`, then enable it in Community plugins
- Or with BRAT: add this repository as a beta source
- **Mobile (read-only viewing)**: works on phones — the workbench runs on vault data, so the Focus / Domain pages, work details and task checklists are all there; the Feishu ledger side needs `lark-cli` + `child_process` (neither exists in the mobile sandbox), so the Assistant page and the session card simply come up empty. Install it into `<vault>/.obsidian/plugins/progressdeck/` (mobile only reads `.obsidian/`, not per-device config dirs). Edits made on the phone do write back to the notes — tap carefully if you only mean to look.

## The Feishu ledger (optional, read-only)

Fill four fields in the plugin settings (lark-cli path / base token / table id / profile) and ProgressDeck reads your 「会话登记」 table via lark-cli: user identity first, bot fallback, results cached for 10 minutes. The table is expected to contain 对话名称 / 助手 / 状态 / OB锚定文档 (the anchor column naming the **local Obsidian note** a session hangs onto; previous field names 锚定文档 / 落档文档 are still accepted; an `obsidian://open?…` link pasted with a leading `http://` / `https://` is tolerated since 0.9.8) / 智能体项目 (grouping key on the assistant page) / 设备 / session ID. The 「共享多端助手」 setting lists assistants whose devices share one dataset (default: 豆包工作); every other assistant is split per device into its own agent instance. Leave anything empty or remove lark-cli and the workbench simply hides the Feishu rows.

## Development

```bash
npm install
npm test          # 104 unit tests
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

- **聚焦工作（默认页签）**：列出优先级为「高」的工作；任意后代为高优先级时，祖先一路带入（显示为弱化的「父工作」行）。可切换「高优先级 / 全部未结项」；全局开关「显示已完成 / 搁置」默认关，列表、左栏计数与空态同一口径
- **主题域**：域树由 `domain` 路径自动生长并带计数；拖放归域（带撤销）、右键重命名、两个入口新建子域；页面标题即当前域名；页头独立按钮「‹ 收起左栏 / › 展开左栏」把左栏收起为 28px 竖排窄提示条，窄条显示当前选中域的全路径（全部时为「全部工作」）；切换域不改变收起状态，点窄条可展开；组内按父子关系排成树（沿用树形排序既有口径：同层先按有无子任务分档——无子任务的在前、带子任务的垫后，再在档内按名称 / 优先级排）——父工作在上、子文档缩进挂在父下（多层递归，智能体页分组同样适用），父工作被过滤或属别的域时子文档当根行列出
- **智能体**：左栏按「助手 × 设备」列出智能体实例（无分级，164px，完整显示 DeepSeekHarness）——设置里「共享多端助手」名单内的助手（默认 `豆包工作`）多台设备合并为一个智能体，其余助手按设备拆实例（如 `Hermes@MBP14` 与 `Hermes@ECS` 是两个独立智能体；同一助手出现多个实例时左栏带设备小标）；顶部有「全部智能体」行（点击主区按智能体分组列出全部已归属工作，不改变左栏收起状态）；页头独立按钮「‹ 收起左栏 / › 展开左栏」把左栏收起为窄条，窄条显示当前选中的智能体（`设备 · 智能体`，全部时为「全部智能体」）；选中某智能体时按「智能体项目」列分组，标题为 `设备 · 智能体`（缺设备默认 `MBP14`）；此页只认锚定文档指向工作文档本身的登记行——不继承父/子文档锚（详情页「关联会话」仍保留宽口径挂接）
- **列表行**：只留标题、状态、优先级徽标（未设不显示）、最新动静（修改时间 → 今天 / 昨天 / N 天前）、↗ 分屏打开文档、› 详情
- **分组折叠**：主题域 / 智能体页的分组头左侧 ▸ 点一下整组收起（组头保留、计数照显），再点展开；会话内记忆，切页不丢
- **退出与域联动**：「完成 + #Archive + 无子文档」的工作出现「清理」小按钮（打开「显示已完成 / 搁置」开关后可见），一键删 frontmatter 的 `status / domain / parent / next / review / priority` 六个字段（10 秒可撤销，正文与 #Archive 保留）；改父工作的域时其子工作域自动跟着改（多层递归、非工作子文档不动、撤销按各篇改前值恢复）
- **详情页**：下一步输入大卡、回顾日期 / 静默 / 所属域 / 父工作四格、任务清单（已完成项不再显示；勾选未完成项按原始索引直接写回正文 `- [ ]` 对应行）、关联会话、相关资料（子文档）各占一行；回顾日期失焦 / 回车才写回、年份限 2000–2100；状态 / 优先级 / 域 / 父工作仍可就地写回属性
- **搜索**：顶栏「按标题筛选」，三页通用，兼容输入法
- **会话（只读）**：goal-guard 会话按锚定文档挂接；飞书「会话登记」台账按「OB锚定文档」列（指本地 Obsidian 文档）经 lark-cli 挂接（user 优先 bot 兜底、10 分钟缓存）。智能体页区分三种台账状态——未配置（带「打开设置 →」）/ 读取失败（带「刷新重试」）/ 正常为空，左栏与详情页关联会话同源提示；两源都不可用时自动降级，工作台照常
- **布局**：只用 Obsidian 主题变量（深浅色跟随）；三栏 → 单栏自适应，塞进侧边栏也能用

### 安装

- 从 Releases 下载 `main.js`、`manifest.json`、`styles.css` 放进 `<vault>/.obsidian/plugins/progressdeck/`，在第三方插件里启用
- 或用 BRAT 添加本仓库
- **手机上用（只读浏览）**：手机可用——工作台跑在 vault 数据上，聚焦页 / 主题域页、工作详情与任务清单都在；飞书台账一侧需要 `lark-cli` + `child_process`（手机沙箱两者都没有），所以智能体页与关联会话卡为空。插件要装进 `<vault>/.obsidian/plugins/progressdeck/`（手机只读 `.obsidian/`，不读按设备分的配置目录）。手机上的改动会写回文档——只想看就别点。

### 飞书台账（可选，只读）

在设置页填四项（lark-cli 路径 / base token / table id / profile），ProgressDeck 会经 lark-cli 读取你的「会话登记」表：user 身份优先、失败退 bot，结果缓存 10 分钟。表内需含 对话名称 / 助手 / 状态 / OB锚定文档（指向**本地 Obsidian 文档**的锚列；历史列名「锚定文档」「落档文档」仍兼容；0.9.8 起 `obsidian://open?…` 链接带 `http://` / `https://` 前缀也能认）/ 智能体项目（智能体页分组键）/ 设备 / session ID 字段。「共享多端助手」设置列出多台设备共享一份数据的助手（默认 `豆包工作`），其余助手按设备拆成独立的智能体实例。任何一项留空或 lark-cli 不在，工作台只是隐藏飞书行，其余照常。

### 开发

```bash
npm install
npm test          # 104 项单元测试
npm run build     # 类型检查 + 打包
npm run install:vault -- <库路径>   # 构建并装进某个库
```

`demo/index.html` 是设计阶段的独立演示稿（P0 存档）；`src/goalGuardReader.ts` 与 `src/feishuReader.ts` 是两个会话数据源的实现。

### License

[MIT](LICENSE)
