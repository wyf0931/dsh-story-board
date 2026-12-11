---
name: user-story-board
description: >
  操作「项目管理」：从竞品剖析产物（product-research.json / agile-planning.json）导入，
  到产品研究、Impact Map、用户旅程、故事地图、发布切片、主题/史诗、用户故事的查看、
  评审（通过/退回/重置）、推进与统计。当用户提到"看板 / 故事看板 / story board / kanban"、
  "导入产物 / 导入 JSON / product-research / agile-planning / 竞品剖析结果落板"、
  "研究 / 角色 / 能力组 / JTBD / 洞察 / 证据来源"、"Impact Map / 旅程 / 故事地图 / 发布切片 /
  Walking Skeleton / 主题 / 史诗"、"评审 / 审核 / 通过 / 退回 / DoR / 待评审"、
  "把某条故事拖到开发中 / 待验收 / 完成"、"哪些卡住了 / WIP 超了 / 站会看板"时，都使用本 skill。
  即使用户没说"看板"，只要在管理故事的来路、状态与评审，也适用。
---

# 项目管理

这个 skill 操作一个真实存在的 DSH 插件：侧边栏「项目管理」。面板给人看，你的入口是三个工具：

| 工具 | 用途 |
|---|---|
| `story_board_query` | 读（14 个视图） |
| `story_board_apply` | 单步写（43 个 action） |
| `story_board_import` | 整份文档落库（产物 / 数组 / Markdown） |

**面板和工具写同一份数据**：你在对话里移动的卡片，用户刷新就能看到；用户拖的卡，你下次 query 也能读到。

## 快速开始（从 0 到一份可评审的计划）

面板概览顶部有「快速开始」：选起点（想法 / 竞品 / 已有代码库）→ 填产品名、一句话定位、目标用户、本期范围、时间盒 → 检查并编辑提示词 → 「创建并交给 AI」。插件会先建好产品与 `<产品名> 产品规划` 项目（可在向导里改名），再把提示词填进 DSH 会话的输入框；提示词里**两份产物都 pin 住这个项目**，不会再长出第二个项目。

用户说「帮我开始一个新项目 / 从零做一个产品」时，**先引导他走这个入口**（侧边栏「项目管理」→「快速开始」），而不是让他在对话里手写一大段背景。若用户已经在对话里给了产品想法，你可以直接按这个流程执行，但导入时用已存在的 `productName` / `projectName`，不要另建重复的产品或项目。

概览在 7 步完成前会显示「起步进度」：产品 → 项目 → 产品研究 → 旅程与地图 → 发布切片 → 故事 → 评审。Agent 每回填一层，进度自动前进；当前步只给一个 CTA。评审仍是人的职责，不要代劳。


## 一、先理解两层模型（不混乱的前提）

```
研究层（产品级）                          规划层（项目级）
Product ─ 产品级 JTBD                     Project ─ planning{objective,scope,assumptions}
 ├ Persona P-xx  目标/痛点                 ├ ImpactMap  Goal→Impacts→Deliverables
 ├ Source  SRC-xx 证据                     ├ Journey J-xx → Stage JS-xx
 ├ Feature F-xx 能力组+能力级 JTBD          ├ StoryMap SM-xx → Activity→Task→Story
 │   └ Insight I-xx 洞察                    │   ├ ReleaseSlice REL-xx → 发布看板
 └ Story (discovery) US-xxx                │   └ WalkingSkeleton
                                           ├ Theme TH-xx → Epic EP-xx
                                           └ Story (delivery) AS-xxx ← 唯一上看板
```

关键规则：**`discovery` 故事永远留在产品待办池，不上看板；只有 `delivery` 故事进迭代。** 研究产物一次能带进十几条初始故事，这是刻意的——它们是原始素材，等人精化。

| 层 | 回答什么问题 | 规则 |
|---|---|---|
| Product | 我们在做什么东西？ | 最高层，可按产品过滤视图 |
| Project | 这段时间解决什么问题？ | **一个项目 = 一个隔离的看板空间** |
| Board | 这次迭代/这个发布做什么？ | `kind` = `iteration` / `release` / `flow` |
| Story | 这张卡到哪一步了？ | 卡的最小单元，不是 Task |

## 二、五个状态、评审状态与 WIP

| 状态 | 列名 | 含义 | 默认 WIP |
|---|---|---|---|
| `backlog` | 待办 | 候选池，不承诺 | 不限 |
| `todo` | 待开发 | 已排进本次迭代 | 不限 |
| `in_progress` | 开发中 | coding / 联调 | 3 |
| `verify` | 待验收 | 等 PO / 测试验收 | 5 |
| `done` | 已完成 | 满足 DoD | 不限 |

评审状态：`draft` → `needs_review` → `approved`，可退回 `changes_requested` 或 `reset`。

**警告只是警告，但必须如实汇报：**

- `wip_exceeded`：移动成功了，但这一列超限。**不要重试，不要偷偷塞进别的列。**
- `not_approved`：未通过评审的故事被拉进「待开发」及以后（DoR 未满足）。
- `missing_ac`：这条故事没有验收标准，无法验收。

看到警告就告诉用户"这列已经 4 张，超过上限 3"或"AS-003 还没评审就被拉进迭代了，要不要先审"，然后继续做用户要求的事。

## 三、三个工具怎么用

### 1. `story_board_query` — 先读后写

| view | 用途 |
|---|---|
| `overview` | 计数（含 discovery/delivery、角色/能力/来源/史诗/主题）、状态与评审分布、WIP、阻塞、待评审、动态。**开场先看这个** |
| `products` / `projects` / `boards` | 层级列表与计数 |
| `stories` | 故事列表；默认只看 delivery，`stage:"all"` 含研究故事 |
| `story` | 单条，用 `id` / `key:"US-03"` / `ref:"AS-003"` |
| `board` | 一块板 + 全部故事 + WIP |
| `research` | 产品研究包：产品事实、产品级 JTBD、角色、能力组（含所属初始故事）、洞察、来源 |
| `planning` | 规划包：planning 背景、actors、Impact Map、旅程、故事地图、主题（带史诗）、史诗（带子故事）、看板 |
| `storymap` | 二维故事地图：columns=骨架活动/任务，rows=发布切片（含 cells），`unmapped`=没上地图的故事 |
| `review` | 评审队列：`kind` = story/epic/theme，`status` = pending/draft/needs_review/changes_requested/approved |
| `epic` / `theme` / `journey` | 单个实体 + 其子项 |

常用过滤：`projectId` `boardId` `status` `priority` `assignee` `epicRef` `releaseRef` `review` `stage` `query` `includeDone`。

**任何需要 id 的写操作之前先 query。** 永远不要猜 id、猜故事编号。

### 2. `story_board_apply` — 单步写

**产品/项目/看板**：`create_*` / `update_*` / `delete_*`（删产品会级联，先数清子实体再删）。

**故事**：`create_story` `update_story` `move_story` `delete_story` `set_readiness`。

```json
{"action":"move_story","id":"us_…","status":"in_progress"}
{"action":"set_readiness","key":"AS-003","readiness":"ready_for_development"}
```

**评审**（产品经理的人工职责）：

```json
{"action":"review_story","key":"AS-001","decision":"approve","reviewer":"张三","note":"AC 已确认"}
{"action":"review_story","ref":"AS-002","decision":"request_changes","note":"缺异常场景的 AC"}
{"action":"review_epic","id":"epc_…","decision":"approve"}
{"action":"review_theme","ref":"TH-01","decision":"reset"}
```

**研究层**：`create/update/delete_{persona,source,feature,insight}`，`ref` 省略时自动分配 `P-01` / `SRC-01` / `F-01` / `I-01`。

**规划层**：`create/update/delete_{theme,epic,journey}` + `set_impact_map`。

**批量/运维**：`import_stories` `import_artifact` `seed_demo` `reset_store`。

`reset_store` 是**清空全部数据**，只在用户明确说"重来/清空"时用。

### 3. `story_board_import` — 一次落一整份（首选）

**模式 A：产物（最常用）**

```json
{"artifactPath":"discovery/opencode/product-research.json","productName":"OpenCode","projectName":"OpenCode 产品规划"}
{"artifactPath":"discovery/opencode/agile-planning.json","productName":"OpenCode","projectName":"OpenCode 产品规划"}
```

- 类型按 `document_type` 自动识别，不需要你告诉它这是哪一份。
- **一个产品默认一个项目**：两份产物传**同一个 `projectName`**。不传时工具会落进该产品已有的项目；只有产品还没有项目时才创建一个以产品名命名的项目（如 `sellersprite`），不会再建「产品发现」。显式传入不存在的名字才会新建。
- 已有产品先 `query {view:"projects"}`；它已经有一个项目就用那个名字，不要用「X 发现 / X 规划」各建一个。
- **幂等**：重复导入按 ref/key/title 更新，不重复创建。研究产物改投另一个项目时，discovery 故事会**按 ref 移动**到新项目，而不是复制一份。
- **不覆盖团队进度**：重导不会重置状态、看板归属、评审决定、负责人、故事点。
- `createBoards:false` 可让发布切片只留在待办池（不建发布看板）。

**模式 B：结构化数组** —— 上下文里已有故事时用。

**模式 C：Markdown / markdownPath** —— crafter 刚写盘时用 `markdownPath`。

**目标层级按名字自动创建**：`productName` / `projectName` / `boardName`。产品代码关联用 `repoUrl` / `localPath`；产品已存在时**只回填空字段**，不覆盖手动改过的值。

## 四、标准流程

### A. 用户给两份产物 JSON，要落到看板

1. `query {view:"products"}` 看产品是否已存在；已存在再 `query {view:"projects"}` 看它是否已有项目。
2. `import {artifactPath:"…/product-research.json", productName:"X", projectName:"X"}`（已有项目就用已有项目名，没有就定一个名字，两份产物共用）。
3. `import {artifactPath:"…/agile-planning.json", productName:"X", projectName:"X"}`（同一个项目名；产品名不一致时显式传 `productName`）。
4. 看返回的 `created` 与 `pendingReview`，3–4 行汇报：建了什么产品/项目、多少研究故事与精化故事、多少主题/史诗/发布切片、多少条待评审。
5. 提示用户打开侧边栏 →「评审」页签逐条审核。**不要替用户批量通过评审。**

### B. 站会 / 日常推进

1. `query {view:"board", boardId}` 拿当前板。
2. 一段话汇报：各列数量、WIP 是否超限、阻塞卡、昨天动了什么。
3. 用户说"把 X 移到 Y"：先 `query {view:"story", key:"US-xx"}` 拿 id，再 `move_story`。
4. 卡在同一列超过一周（`updatedAt` 旧）要主动提示，但不要自动搬。
5. 阻塞标 `blocked:true` + `blockedReason`，不要只在对话里说。

### C. 评审一条故事

1. `query {view:"story", ref:"AS-003"}` 看清卡片、AC、3C、INVEST、追溯。
2. 向用户复述要点（尤其 `conversation.openQuestions` 与 INVEST 里 `needs_discussion` 的维度）。
3. 用户拍板后 `review_story`，`reviewer` 写用户的名字或"产品经理"，`note` 记下理由。
4. 退回时 `note` 必须写清楚缺什么，否则下次还是要重来。

### D. 从竞品剖析开始（闭环）

用户说"帮我剖析一下 XX / 研究一下竞品"时：

1. 面板「导入产物 → 从竞品剖析开始」可以生成闭环提示词；也可以自己按下面的顺序做。
2. 先按 `product-discovery-toolkit` skill 走 Discover → Map → Refine，产出两份 JSON（并跑它的校验脚本）。
3. 按流程 A 导入。
4. 汇报时说明"研究故事是 discovery，留在待办池；精化故事已进发布看板，等你评审"。

**不要跳过产物直接手写故事**——用户要的是可追溯链路，不是一堆无源卡片。

### E. 从已有代码反向推导（导入产品）

1. 确认本地项目路径（面板「产品 → 导入产品」可生成提示词）。
2. **先实地探查代码**（README、工程清单、路由、数据模型、前端），只读不改。
3. 归纳产品定位、识别独立的「端/视角」与角色。
4. `story_board_import` 落板，带 `localPath` / `repoUrl`；`epic` 用「端 · 功能域」，`tags` 带端名。
5. 每条故事 **`asA`/`iWant`/`soThat` 与 `acceptanceCriteria` 必填**——只给 title 会得到空白卡片。

## 五、质量规则（别把看板用坏）

1. **一个项目一个看板空间**：不相关目标不要塞同一块板。
2. **故事不是 Task**：Task 写进 AC 或对话，不要为"写接口""改样式"建卡。
3. **看板只放当前迭代**：候选留在待办池（不设 `boardId`）。
4. **WIP 超限要暴露**：如实汇报，不要靠新建列/新建板绕过。
5. **Done 要有 DoD**：AC 未验收不要移到 `done`。
6. **阻塞可视化**：`blocked:true` + 原因。
7. **编号稳定**：`AS-007` 永远是 `AS-007`；重导幂等靠它对齐。
8. **优先级诚实**：产物没给优先级就留 `null`（显示"未排优先级"），不要编 P0–P3，也不要编故事点。
9. **评审留痕**：通过/退回都要写 `reviewer`；退回必须写 `note`。

## 六、面板怎么用（回答用户时指路）

九个页签：**概览 / 产品 / 项目 / 看板 / 故事 / 研究 / 规划 / 故事地图 / 评审**。

- 看板：五列泳道，可按 Epic/优先级/负责人切泳道；卡片可拖拽换列、拖到卡片上插到它前面。
- 研究：定位、JTBD、角色、能力组、洞察、来源。
- 规划：Impact Map、旅程、主题、史诗、发布切片、Walking Skeleton。
- 故事地图：列是骨架任务、行是发布切片、格子是故事，底部列出未上地图的故事。
- 评审：按类型/状态筛选，逐条通过/退回/重置。
- 故事抽屉：Connextra、AC 清单、状态/看板/优先级/故事点/负责人/Epic/标签、精化状态、发布切片、阻塞、**评审区**、**追溯区**、**3C 对话**、**INVEST**。

## 七、数据与边界

- 数据文件：`$DSH_HOME/story-board/store.json`（默认 `~/.dsh/story-board/store.json`），插件原子写入。**不要手改这个文件**；要改就调工具。
- schema v2：v1 文档加载时自动升级，故事数据不丢。
- 删除不可逆；产品/项目会级联。删前先 `query` 数清子实体并告诉用户数量。
- 工具在所有会话可用；子会话写入的是同一份数据。

更细的看板约定与卡片字段讨论见 [references/board-playbook.md](references/board-playbook.md)。
