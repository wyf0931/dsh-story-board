# dsh-story-board

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
[![](https://img.shields.io/badge/license-MIT-2EA043?style=flat-square)](LICENSE)
[![](https://img.shields.io/badge/node-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)

[中文](README.md) | [English](#english)

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的**产品发现 → 交付**插件：把竞品剖析产出的两份 JSON（`product-research.json` / `agile-planning.json`）直接灌进一个可评审、可拖拽的故事看板，并让 Agent 用同一套工具读写同一份数据。

它把「一份研究文档 + 一份规划文档」变成「一条可追溯的链路」：真相 → 角色 → 能力 → 旅程 → 故事地图 → 发布切片 → 史诗/故事 → 评审 → 迭代。

![项目管理：五列状态泳道、卡片、WIP 与筛选](docs/board.png)

---

## 它解决什么

敏捷落地时最常见的四个断点：

1. **研究做完了，故事没人认领**：竞品剖析写出一份漂亮的 JSON，然后就躺在文件夹里。
2. **故事没有来路**：说不清这张卡是从哪条洞察、哪个能力组、哪段旅程推出来的。
3. **评审靠嘴**：故事能不能进迭代，全凭口头一句"我觉得可以"，没有留痕。
4. **看板和对话是两套数据**：AI 说"已更新"，面板里却没变。

这个插件用一条链路解决：**面板、Agent 工具、导入器读写同一个 JSON store**，且每个故事都保留 `originRefs` / `featureRefs` / `sourceRefs` 等可追溯引用。

## 快速开始（从 0 到一个可评审的计划）

概览顶部的「快速开始」把 AI PM 的完整闭环挂到看板上，而不是先让用户填一堆元数据：

1. **选起点** —— 从想法开始 / 剖析一个产品（竞品）/ 已有代码项目；
2. **给 AI 一点方向** —— 产品名、一句话定位、目标用户、本期范围、时间盒，或官网与关注点；
3. **确认并启动** —— 提示词可编辑；点「创建并交给 AI」后插件先建好产品与项目，再把提示词填进 DSH 会话输入框。

| 起点 | 适合 | AI 会做 |
|---|---|---|
| 从想法开始 | 只有一句话的假设 | 产品发现（personas / 能力组 / JTBD）→ 用户旅程 → 故事地图与发布切片 → 6–12 条可评审故事 |
| 剖析一个产品 / 竞品 | 已有对标产品 | 先建立事实与来源，再推导 JTBD、旅程与故事 |
| 已有代码项目 | 接手存量系统 | 探查代码 → 反推产品现状与故事（复用「导入产品」向导） |

启动时的三个约定，保证人机不打架：

- **先建骨架再交给 AI**：`产品` 与 `<产品名> 产品规划` 项目立刻出现在面板里，提示词里 pin 住这两个名字，**研究产物与规划产物都导入同一个项目**，Agent 不会另建第二个项目。
- **提示词自带护栏**：只用「本期范围」内的能力、推断标 `analyst_hypothesis`、没有外部来源不编造、第一版只留 6–12 条可端到端验证的故事、**不要替人批量通过评审**。
- **产物可编辑**：提示词在最后一步是文本框，可以改完再运行。

![快速开始：从想法、竞品或代码库出发](docs/quickstart.png)

![三步向导：起点 → 方向 → 交接](docs/quickstart-wizard.png)

### 起步进度（7 步，完成前常驻概览）

`产品 → 项目 → 产品研究 → 旅程与地图 → 发布切片 → 故事 → 评审`

进度由 snapshot 推导，不需要手工打勾；当前步高亮并只给一个 CTA（让 AI 做研究 / 让 AI 补齐规划 / 新建看板 / 新建故事 / 去评审）。Agent 回填后，面板重新获得焦点即刷新。7 步全部完成后面板自动收起，回到常规的 KPI / WIP / 阻塞 / 动态。

![起步进度：7 步推导，当前步只给一个 CTA](docs/kickoff-progress.png)

### 人与 AI 的分工

AI 只产出初稿：研究、旅程、地图、故事、验收标准都能改；评审、优先级、排期与推进状态始终由人决定。快速开始不会锁死任何旧入口——手动建产品/项目、导入 JSON、拖拽看板、编辑故事抽屉都照常可用。

![交接单：AI 会做 / 你负责，提示词可编辑](docs/quickstart-handoff.png)

## 数据模型

```
研究层（产品级，discovery）
  Product  ── positioning · publisher · platform · currentVersion · researchNotes · productJtbd
    ├── Persona  P-01   goals[] · painPoints[]
    ├── Source   SRC-01 title · url · publisher · usedFor      ← 每条主张的证据
    ├── Feature  F-01   capability · userTrigger · userPain · jtbd{when,iWantTo,soICan,…}
    │     └── Insight I-01  insight · evidence · productImplication
    └── Story (stage=discovery)  US-001 → 留在产品待办池，不上看板

规划层（项目级，delivery）
  Project ── planning{mode,objective,scope,assumptions[],exclusions[]}
    ├── ImpactMap   Goal → Impacts(行为改变) → Deliverables
    ├── Journey  J-01 → Stage JS-01…（userGoal / actions / touchpoints / painPoints / opportunities）
    ├── StoryMap SM-01 → Activity ACTIVITY-01 → Task TASK-01 → Story AS-001
    │     └── ReleaseSlice REL-01 → 一块 kind=release 的发布看板
    │     └── WalkingSkeleton  端到端验证路径
    ├── Theme TH-01 → Epic EP-01 → 子故事
    └── Story (stage=delivery)  AS-001 AS-002 …  ← 唯一能上看板的阶段
```

**双阶段是刻意设计**：`discovery` 故事是研究的原始素材，永远留在产品待办池；只有 `delivery` 故事（经过 3C 对话与 INVEST 检查）才进入看板与迭代。研究产物一次能带进 19 条初始故事，不会污染迭代。

## 导入两份 JSON

面板「产品 → 导入产物」，或 Agent 调用 `story_board_import { artifactPath }`。类型按 `document_type` 自动识别，映射如下：

**项目默认规则（v0.4.1）**：一个产品默认只有一个项目。两份产物请传**同一个 `projectName`**；不传时导入会落进该产品已有的项目，只有在产品还没有任何项目时才创建一个**以产品名命名的项目**（例如 `sellersprite`）。显式指定一个不存在的项目名仍会新建。研究产物改投另一个项目时，discovery 故事会按 `ref` **移动**过去，不会复制一份。

| 产物字段 | 落成什么 |
|---|---|
| `product` + `research_notes` + `product_level_jtbd` | 产品事实、研究口径、产品级 JTBD |
| `personas[]` | `P-xx` 角色卡（目标 / 痛点） |
| `sources[]` | `SRC-xx` 证据来源（可点外链） |
| `feature_groups[]` | `F-xx` 能力组 + 能力级 JTBD + 用户动机 + 设计原则 |
| `feature_groups[].user_stories[]` | `US-xxx` **discovery** 故事（含 Given/When/Then AC） |
| `cross_feature_product_insights[]` | `I-xx` 跨能力洞察 |
| `strategic_alignment.impact_map` | 项目级 Impact Map（Goal / Impacts / Deliverables） |
| `user_journeys[]` | `J-xx` 旅程 + `JS-xx` 阶段 |
| `story_maps[].backbone` | `ACTIVITY-xx` / `TASK-xx` 骨架 |
| `story_maps[].release_slices[]` | `REL-xx` 发布切片 **+ 自动建一块发布看板** |
| `story_maps[].walking_skeleton` | Walking Skeleton（端到端步骤） |
| `themes[]` / `epics[]` | `TH-xx` 主题 / `EP-xx` 史诗（含拆分状态） |
| `story_items[]` | `AS-xxx` **delivery** 故事：卡片 + 3C 对话 + INVEST + Given/When/Then + `originRefs` 回指 `US-xxx` |

工程上的四个保证：

- **幂等**：重复导入按 `ref`（其次 key、其次标题）更新，不会重复建故事/看板。
- **不覆盖团队进度**：重导只刷新产物拥有的字段，**永不重置** `status`、`boardId`、评审决定、`assignee`、`estimate`。
- **不伪造数据**：产物没有优先级就写 `null`（面板显示"未排优先级"），不补故事点、不编排期。
- **容忍漂移**：`"pass"` 裸字符串 / `{status,rationale}`、`needs_discussion` / `needs_refinement`、`ACT-01` 与 `P-01` 混用都能吃下并归一。

用真实 OpenCode 产物实测：研究产物落 4 角色 / 17 能力组 / 4 洞察 / 38 来源 / 19 条 US；规划产物落 6 主题 / 8 史诗 / 4 旅程 / 4 故事地图 / 19 条 AS / 8 块发布看板，`AS-001.originRefs = ["US-001"]`，`missingRefs = 0`。

## 九个页签

| 页签 | 内容 |
|---|---|
| 概览 | **快速开始 + 起步进度**；产品/项目/看板/故事（含 discovery vs delivery）、故事点、角色/能力/来源/史诗/主题计数，状态与评审分布，WIP 超限，阻塞，待评审数，最近动态 |
| 产品 | 产品卡（Key、项目/看板/角色/能力/故事数、代码仓库与本地路径），新建/编辑/删除 |
| 项目 | 目标、日期、看板数、故事数、完成度，一键打开看板 |
| 看板 | 五列状态泳道；按 Epic/优先级/负责人切泳道；筛选、拖拽、WIP 计数；发布看板标 `releaseRef` |
| 故事 | 表格视图，多条件筛选，可直接改状态 |
| **研究** | 定位、研究口径、产品级 JTBD、角色、能力组（含能力级 JTBD 与所属初始故事）、洞察、来源 |
| **规划** | 规划背景/假设/排除项、Impact Map（可追溯到故事）、旅程阶段、主题、史诗（拆分状态+子故事）、发布切片、Walking Skeleton |
| **故事地图** | 二维网格：列＝骨架活动/任务，行＝发布切片，格子放故事；底部列出未上地图的故事 |
| **评审** | 按类型（故事/史诗/主题）与状态筛选的审核队列，逐条通过/退回/重置 |

故事抽屉在 Connextra + AC 之外新增三块：**评审**（状态、通过/退回/重置、备注）、**追溯**（ref、阶段、角色、史诗、主题、发布切片、能力组、来源、原始故事、旅程/任务定位、证据依据、卡片原文）、**3C 对话**与 **INVEST** 六维评估。

## 评审与 DoR

评审是产品经理的人工职责，插件只负责把它变成有留痕的状态机：

```
draft ──▶ needs_review ──▶ approved
              ▲   │
              │   ▼
           reset  changes_requested
```

- `review_story` / `review_epic` / `review_theme`：`decision` = `approve` | `request_changes` | `reset`，带 `reviewer` 与 `note`；通过时自动把故事的 `readiness` 抬到至少 `refined`。
- **DoR 网关**：未通过评审的 delivery 故事被拉进「待开发」及以后时，工具返回 `not_approved`；没有验收标准返回 `missing_ac`。都是**警告不硬拦**——看板不该静默拒绝一次拖拽，但警告必须如实汇报。
- 产物导入时的 `confirmation.status` 会映射到评审状态（`confirmed` → `approved`，`needs_review` → `needs_review`），**已存在的评审决定不会被重导覆盖**。

## Agent 工具

三个工具，全部注册在 Host 侧，与面板共用同一个 `StoryBoardStore`。

### `story_board_query` — 只读，14 个视图

`overview` · `products` · `projects` · `boards` · `stories` · `story` · `board` · `research` · `planning` · `storymap` · `review` · `epic` · `theme` · `journey`

过滤：`productId` `projectId` `boardId` `status` `priority` `assignee` `epic` `epicRef` `releaseRef` `review` `stage`（默认仅 delivery，`all` 含研究故事）`query` `includeDone`。

### `story_board_apply` — 43 个 action

| 组 | action |
|---|---|
| 产品/项目/看板 | `create/update/delete_{product,project,board}`（9） |
| 故事 | `create_story` `update_story` `move_story` `delete_story` `set_readiness`（5） |
| 评审 | `review_story` `review_epic` `review_theme`（3） |
| 研究层 | `create/update/delete_{persona,source,feature,insight}`（12） |
| 规划层 | `create/update/delete_{theme,epic,journey}` + `set_impact_map`（10） |
| 批量/运维 | `import_stories` `import_artifact` `seed_demo` `reset_store`（4） |

### `story_board_import` — 一次落一整份

三种输入：`artifactPath`/`artifact`（两份 JSON，自动识别）、`stories[]`（结构化）、`markdown`/`markdownPath`（crafter 写的 Markdown）。目标层级按名字自动创建；`createBoards:false` 可让发布切片只留在待办池。

示例：

```json
{"artifactPath":"discovery/opencode/product-research.json","productName":"OpenCode","projectName":"OpenCode 产品规划"}
```

```json
{"artifactPath":"discovery/opencode/agile-planning.json","productName":"OpenCode","projectName":"OpenCode 产品规划"}
```

两份产物用**同一个 `projectName`**；已有产品就用它已有的项目名。省略 `projectName` 也能落在同一个项目（复用现有项目，没有则以产品名建一个），但显式写出来更不容易出错。

```json
{"action":"review_story","key":"AS-001","decision":"approve","reviewer":"张三","note":"AC 已确认"}
```

## 与 product-discovery-toolkit skill 一体化

插件提供一个「从竞品剖析开始」的入口（面板「导入产物 → 从竞品剖析开始」），生成一段闭环提示词，把 skill 和插件接起来：

```
竞品剖析 → product-discovery-toolkit(Discover/Map/Refine)
        → product-research.json + agile-planning.json（并跑校验脚本）
        → story_board_import（两次，按产物各一次）
        → 评审队列交给产品经理人工审核
```

提示词里明确写了三条约束：产物必须遵守 JSON 契约且跑校验、**不得编造优先级/故事点/排期**、**不得替用户批量通过评审**。提示词可以直接预填进一个新对话（`uiWorkspace`），按 Enter 就开始跑。

## 安装

### 要求

- Node >= 22
- DSH `^0.2.2-rc.5`（在 `0.2.2-rc.5` 的 Web 壳中验证）
- 无第三方运行时依赖，无需构建

```bash
git clone git@github.com:wyf0931/dsh-story-board.git
```

用 Plugin Manager 安装 bundle，`target` 指向仓库绝对路径：

```text
plugin_manager → action: install_bundle
                 target: /absolute/path/to/dsh-story-board
```

或 CLI：

```bash
dsh plugin --profile <profile> add /absolute/path/to/dsh-story-board
```

- **浏览器半**：刷新页面后侧边栏出现「项目管理」。
- **Host 半**：工具与路由在安装结果 `application: applied` 后可用。改 `index.js` / `store.js` / `artifact.js` 需重装 bundle 或重启应用；改 `client.js` 刷新页面即可。
- 安装是链接（link）安装：改仓库文件无需重新发布。

## 数据与备份

```text
$DSH_HOME/story-board/store.json        # 默认 ~/.dsh/story-board/store.json
```

- 单文件、原子写入（临时文件 + rename），同进程写操作串行化，跨进程按 mtime 刷新。
- `DSH_STORY_BOARD_STORE=/path/store.json` 可覆盖位置（测试或多 store）。
- **schema v2**：v1 文档加载时自动升级——旧故事补 `stage:"delivery"`、空评审状态、空 `ref`，产品补研究字段、项目补规划字段，**故事数据不丢**。
- 备份：复制该文件；重置：删除后由 Agent 调 `reset_store`。不要把 store 放进 git。

## 仓库结构

```text
dsh-story-board/
├── index.js                 # Host：3 个工具 + 5 条 /api 路由
├── store.js                 # 领域层：文档模型、命令、WIP、DoR、评审、查询视图、导入
├── artifact.js              # 产物适配层：两份 JSON → 导入计划（纯函数，无 I/O）
├── prompt.js                # 提示词生成：反向推导导入 / 竞品剖析闭环（纯函数）
├── client.js                # 浏览器半：9 个页签、看板、抽屉、对话框
├── cordis.patch.yml         # 一行 Loader 条目
├── locale/{zh,en}.json      # 插件元数据
├── icon.svg
├── skills/user-story-board/ # 看板 skill（Agent 操作手册）
├── docs/                    # 截图（v0.2 运行实拍）
├── test/                    # 领域 / 产物 / 路由 / 提示词 / jsdom 冒烟
└── .github/workflows/test.yml
```

## 开发与测试

```bash
npm test          # 56 个测试
npm run check     # 语法检查 + 全部测试
```

测试分层：

| 文件 | 覆盖 |
|---|---|
| `test/store.test.mjs` | 层级/编号、状态与 WIP、排序、Markdown 解析、幂等导入、级联删除、持久化、并发串行化、跨实例刷新、写失败回滚 |
| `test/artifact.test.mjs` | 产物识别、Connextra 中英解析、两份产物的字段映射、schema 漂移归一、幂等重导、评审不覆盖、DoR 警告、14 个查询视图、**真实 OpenCode 产物**、v1→v2 迁移、级联完整性与孤儿清理 |
| `test/routes.test.mjs` | 工具与路由注册、`import-artifact`（成功/缺参/缺文件/坏 JSON/错类型）、`compose-discovery` 双语、`command` 评审与未知 action |
| `test/prompt.test.mjs` | 两段提示词的结构与关键约束 |
| `test/host.test.mjs` | 原生目录选择器能力探测 |
| `test/client.smoke.mjs` | jsdom 真实 React：概览 → 产品 → 故事文档导入 → 看板 → 抽屉 |
| `test/discovery.smoke.mjs` | jsdom 真实 React：研究 / 规划 / 故事地图 / 评审四个新页签、评审通过动作、导入对话框结构 |

浏览器冒烟测试从同工作区的 `dsh-superagent` 借用 React 18 / jsdom；该检出不存在时自动跳过，插件本身不引入这些依赖。

## 已知限制 / 路线图

- 单机单文件 store；跨进程同时写没有锁，需要多人同时写应换带锁后端（SQLite/服务端）。
- 看板列固定五列；不支持自定义列。
- 无燃尽图/累积流图/前置时间统计。
- 拖拽只改状态与同列顺序；跨泳道改 Epic/负责人请用抽屉。
- 窄窗口可用但没有移动端专门布局。
- 故事地图/规划渲染为只读视图（编辑走工具或抽屉），后续可加内联编辑。
- 后续：`story_board_export`（导出 Markdown/CSV）、迭代指标、批量选择移动、批量评审、迭代燃尽图。
- `purge_orphans` 只清理"拥有者已不存在"的行；v0.3.0 及更早版本留下的孤儿需要手动调一次。

## 参考

- PMI《敏捷实践指南》— Epic/Story 分层、看板与 Scrum 混合、WIP 与流动效率
- Jeff Patton《User Story Mapping》— backbone 与 release slices
- Gojko Adzic《Impact Mapping》— goal → actor → impact → deliverable
- Bill Wake INVEST、3C（Card/Conversation/Confirmation）、Given/When/Then
- DSH `cordis-plugin-development` 指南：bundle manifest、main/sidebar 槽位、主题 token、locale、effect 清理

---

## English

A **product-discovery → delivery** bundle for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It imports the two JSON artifacts a competitor teardown produces (`product-research.json`, `agile-planning.json`) into a reviewable story board, and gives the agent three tools over the same store the panel reads.

- **Two stages.** Research stories (`US-xxx`) stay `discovery` in the product backlog; only refined `delivery` stories (`AS-xxx`) reach a board. Importing research never pollutes an iteration.
- **Traceable.** Every refined story keeps `originRefs` → `US-xxx`, plus `featureRefs`, `sourceRefs`, `journeyRef/stageRef/activityRef/taskRef`, `epicRef`, `themeRef`, `releaseRef`.
- **Release slices become release boards.** Each `REL-xx` gets a `kind:"release"` board; its stories are committed to the todo column.
- **Human review is first class.** `review_story|epic|theme` with approve / request_changes / reset, reviewer and note. Re-import never resets a review decision, status or board assignment.
- **Definition-of-Ready gate.** An unapproved story moved into a board, or a story without acceptance criteria, returns an advisory `not_approved` / `missing_ac` warning — surfaced, never a silent block.
- **No invented data.** An artifact without priority yields `priority: null`; no story points, no schedules.

Nine tabs (overview, products, projects, board, stories, research, planning, story map, review), three tools (`story_board_query` with 14 views, `story_board_apply` with 43 actions, `story_board_import` with three input modes), and five authenticated `/api` routes.

`npm test` runs 56 tests: domain, artifact mapping against the real OpenCode artifacts, host routes, prompt composition, and two jsdom panel smokes.

Data lives in `~/.dsh/story-board/store.json` (schema v2, auto-upgrades v1). No runtime dependencies.

## License

[MIT](LICENSE)
