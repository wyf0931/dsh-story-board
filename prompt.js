/**
 * dsh-story-board — reverse-engineering prompt composer.
 *
 * The "import product from an existing project" flow picks a local checkout and
 * needs a prompt that makes the agent explore that checkout and land derived
 * user stories on the board. This module owns that prompt so the Host route and
 * the unit tests share one authoritative text; it depends on nothing.
 *
 * The prompt deliberately separates "read the code" from "derive value" from
 * "call the tool": models that skip straight to inventing stories produce
 * plausible-but-wrong cards, so the exploration step is mandatory and read-only.
 */

/** A short, uppercase product key derived from a folder name (`dsh-story-board` → `DSHSTORYBOARD`). */
export function deriveProductKey(pathLike) {
	const base = String(pathLike ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
	const upper = base.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
	return upper.slice(0, 16);
}

/** A human product name derived from a folder name (`dsh-story-board` → `dsh-story-board`). */
export function deriveProductName(pathLike) {
	const base = String(pathLike ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
	return base.slice(0, 80);
}

/**
 * Build the reverse-engineering prompt for one local project.
 *
 * @param {object} config
 * @param {string} config.path         Absolute local project root (required).
 * @param {string} [config.productName]
 * @param {string} [config.productKey]
 * @param {string} [config.repoUrl]    Optional repository link to record on the product.
 * @param {string} [config.focus]      Optional free-text emphasis from the user.
 * @param {'zh'|'en'} [config.language]
 * @returns {string} The full prompt text.
 */
export function composeProjectImportPrompt(config) {
	const projectPath = String(config?.path ?? '').trim();
	if (projectPath === '') throw new Error('composeProjectImportPrompt: path is required');
	const language = config?.language === 'en' ? 'en' : 'zh';
	const name = String(config?.productName ?? '').trim() || deriveProductName(projectPath);
	const key = String(config?.productKey ?? '').trim() || deriveProductKey(projectPath);
	const repoUrl = String(config?.repoUrl ?? '').trim();
	const focus = String(config?.focus ?? '').trim();

	const lines = language === 'zh'
		? zhPrompt({ projectPath, name, key, repoUrl, focus })
		: enPrompt({ projectPath, name, key, repoUrl, focus });
	return lines.join('\n');
}

/** Chinese prompt body. */
function zhPrompt({ projectPath, name, key, repoUrl, focus }) {
	const head = [
		'你是一名资深产品经理兼敏捷教练。下面是一个**已经存在的本地项目**，请你反向推导出它的用户故事（User Story），并直接落到「用户故事看板」上。',
		'',
		'项目本地路径：' + projectPath,
		repoUrl === '' ? null : '代码仓库：' + repoUrl,
		'产品名：' + name + '（Key：' + key + '）',
		focus === '' ? null : '用户重点关注：' + focus,
		''
	];
	const body = [
		'## 第一步：先读懂项目（不要凭空编）',
		'用读文件 / 列目录 / 搜索等工具**实地探查**这个目录，至少覆盖：',
		'- 根目录清单，README 与文档；',
		'- 工程清单（package.json / pyproject.toml / go.mod / pom.xml / Cargo.toml 等）：从名字、脚本、依赖推断技术栈；',
		'- 入口与配置（main / index、路由、config、.env.example）；',
		'- 对外能力（HTTP 路由 / RPC / CLI 命令 / 事件 / 定时任务）；',
		'- 数据模型（schema / model / migration / 实体）；',
		'- 前端页面与组件（如果存在）。',
		'**只读，不要修改任何文件。**',
		'',
		'## 第二步：归纳产品、视角（端）与角色',
		'- 用 2-3 句话概括：这个产品为谁解决什么问题；',
		'- 识别这个项目有哪几个**独立的「端 / 视角」**——不同人群使用的不同界面或入口。常见的有：终端用户端、运营 / 管理后台、开放平台 / 集成方、内部工具。小项目可能只有一个端，这完全正常，不要硬拆；',
		'- 对每个端，列出使用它的主要角色。',
		'',
		'## 第三步：按端推导用户故事',
		'从「用户价值」出发（而不是从技术模块出发），把核心能力写成用户故事：',
		'- **故事数量由项目实际功能决定，不要人为设上限，也不要为了凑数硬加**：项目有多少条值得独立成卡的能力，就写多少条；',
		'- 每条用 Connextra 三段式：作为一个<角色> / 我想要<能力> / 以便于<价值>；',
		'- 每条配 2-4 条**可观测、可测试**的验收标准（优先 Given / When / Then）；',
		'- **asA / iWant / soThat 与 acceptanceCriteria 都是必填**：只给 title 会得到一张空白卡片。篇幅紧张时宁可少几条故事，也要保证每条都有完整三段式与验收标准；',
		'- **epic 用「端 · 功能域」**（例如「用户端 · 叫车决策」「运营端 · 订单履约」）——这样看板按 Epic 泳道分组时，不同端的需求天然分开，不会混成一列；',
		'- **tags 里带上端名**（例如「用户端」「运营端」），再补充功能标签；',
		'- 标注 priority（P0-P3）、合理的 estimate（故事点 1-8）；',
		'- 遵循 INVEST：独立、有价值、可估算、够小、可测试；',
		'- **不要写纯技术故事**（例如“接入 Redis”“重构某模块”）；把它们转成用户可感知的价值，或并入某条故事的验收标准；',
		'- 覆盖主干 happy path 与关键的异常 / 边界场景，但不要为每个细枝末节都建卡。',
		'',
		'## 第四步：落板（必须调用工具，不要只在对话里打印）',
		'**默认只用一块看板**：把所有端的故事放进同一块看板（看板名用项目名），靠 epic 泳道区分端。调用一次 story_board_import，参数：',
		'- productName: "' + name + '"',
		'- productKey: "' + key + '"',
		repoUrl === '' ? null : '- repoUrl: "' + repoUrl + '"',
		'- localPath: "' + projectPath + '"',
		'- description: <你在第二步归纳的产品一句话定位>',
		'- projectName: "产品现状梳理"',
		'- boardName: "产品现状梳理"',
		'- defaultStatus: "backlog"',
		'- stories: [ { title, asA, iWant, soThat, acceptanceCriteria: [...], priority, estimate, epic, tags }, ... ]',
		'  每条故事都要把 asA / iWant / soThat / acceptanceCriteria / epic / tags 填满，不要只给 title。示例：',
		'  { title: "通过邀请码注册并登录", asA: "新用户", iWant: "用邀请码注册并登录学习账号", soThat: "快速开始跟读学习", acceptanceCriteria: ["Given 打开注册页 When 输入有效邀请码并提交 Then 创建账号并自动登录"], epic: "用户端 · 账号", tags: ["用户端", "注册"], priority: "P0", estimate: 3 }',
		'',
		'**仅当某个端是真正独立的产品面、且它的故事较多（比如 ≥ 6 条）时**，才为它单独开一块看板：再调一次 story_board_import（productName / projectName 保持不变，boardName 改成按该端命名，如「运营端」），只把该端的故事放进这一次调用。不要为每个端都开看板，避免看板碎片化；拿不准就只用一块看板 + epic 区分。',
		'',
		'## 第五步：汇报',
		'用 3 行以内告诉我：建了哪个产品 / 项目、多少条故事、有没有 WIP 提示。完成后提示我打开侧边栏「用户故事看板」查看。'
	];
	return [...head, ...body].filter((line) => line !== null);
}

/** English prompt body. */
function enPrompt({ projectPath, name, key, repoUrl, focus }) {
	const head = [
		'You are a senior product manager and agile coach. Below is an **existing local project**. Reverse-engineer its user stories and land them directly on the user-story board.',
		'',
		'Local project path: ' + projectPath,
		repoUrl === '' ? null : 'Repository: ' + repoUrl,
		'Product name: ' + name + ' (key: ' + key + ')',
		focus === '' ? null : 'User focus: ' + focus,
		''
	];
	const body = [
		'## Step 1 — Understand the project first (do not invent)',
		'Use the file-read / list-directory / search tools to **actually explore** this directory, covering at least:',
		'- Root listing, README and docs;',
		'- Build manifests (package.json / pyproject.toml / go.mod / pom.xml / Cargo.toml …): infer the stack from the name, scripts and dependencies;',
		'- Entry points and configuration (main / index, routes, config, .env.example);',
		'- Outward capabilities (HTTP routes / RPC / CLI commands / events / scheduled jobs);',
		'- Data model (schema / model / migrations / entities);',
		'- Frontend pages and components, if any.',
		'**Read only — do not modify any file.**',
		'',
		'## Step 2 — Summarize the product, its surfaces, and its roles',
		'- In 2-3 sentences: who is this for and what problem does it solve;',
		'- Identify the distinct **surfaces / perspectives** — separate UIs or entry points used by different audiences. Common ones: end-user app, admin / operations console, public API / integrators, internal tools. A small project may have just one surface — that is fine, do not split artificially;',
		'- For each surface, list the primary roles that use it.',
		'',
		'## Step 3 — Derive the user stories, organized by surface',
		'Start from **user value** (not from technical modules) and express core capabilities as stories:',
		'- **Let the project’s real feature density decide the story count — impose no cap and do not pad to hit a number**: write as many stories as there are capabilities worth a card;',
		'- Use the Connextra form for each: As a <role> / I want <capability> / so that <value>;',
		'- Add 2-4 **observable, testable** acceptance criteria each (prefer Given / When / Then);',
		'- **asA / iWant / soThat and acceptanceCriteria are mandatory**: a title alone produces a blank card. If space is tight, write fewer stories rather than leaving fields empty;',
		'- **epic uses "surface · feature area"** (e.g. "End user · Booking", "Ops · Fulfillment") — so the board’s Epic swimlanes separate the surfaces naturally instead of mixing them into one column;',
		'- **tags include the surface name** (e.g. "End user", "Ops") plus feature tags;',
		'- Set priority (P0-P3) and a sensible estimate (1-8 points);',
		'- Follow INVEST: independent, valuable, estimable, small, testable;',
		'- **No purely technical stories** (e.g. "add Redis", "refactor module"); translate them into user-perceivable value or fold them into a story’s acceptance criteria;',
		'- Cover the main happy path and the key error / edge cases, but do not create a card for every trivial detail.',
		'',
		'## Step 4 — Land them (you must call the tool, not just print)',
		'**Default to a single board**: put every surface’s stories on one board (named after the project) and let the Epic swimlanes separate the surfaces. Call story_board_import once with:',
		'- productName: "' + name + '"',
		'- productKey: "' + key + '"',
		repoUrl === '' ? null : '- repoUrl: "' + repoUrl + '"',
		'- localPath: "' + projectPath + '"',
		'- description: <your one-line positioning from step 2>',
		'- projectName: "Current-state import"',
		'- boardName: "Current-state import"',
		'- defaultStatus: "backlog"',
		'- stories: [ { title, asA, iWant, soThat, acceptanceCriteria: [...], priority, estimate, epic, tags }, ... ]',
		'  Fill in asA / iWant / soThat / acceptanceCriteria / epic / tags for every story — never just a title. Example:',
		'  { title: "Sign up and log in with an invite code", asA: "new user", iWant: "register and log in with an invite code", soThat: "start practicing right away", acceptanceCriteria: ["Given the sign-up page When I submit a valid invite code Then an account is created and I am logged in"], epic: "End user · Account", tags: ["End user", "signup"], priority: "P0", estimate: 3 }',
		'',
		'**Only when a surface is a genuinely separate product face with many stories (say ≥ 6)**, give it its own board: call story_board_import again (same productName / projectName, boardName named after that surface, e.g. "Ops"), passing only that surface’s stories. Do not open a board for every surface — that fragments the board; when in doubt use one board + epics.',
		'',
		'## Step 5 — Report back',
		'In 3 lines or fewer tell me: which product / project you created, how many stories, and any WIP warning. Then tell me to open the "User Story Board" panel in the sidebar.'
	];
	return [...head, ...body].filter((line) => line !== null);
}
/**
 * Build the closed-loop prompt: competitor/product discovery → two artifacts →
 * board import → review queue.
 *
 * This is the "one button" entry point that ties the `product-discovery-toolkit`
 * skill to the plugin: the skill owns the method and the JSON contract, the
 * plugin owns the import and the review. The prompt names both so a fresh
 * session can finish the loop without the user re-explaining anything.
 *
 * @param {object} config
 * @param {string} config.product      Product or competitor to analyze (required).
 * @param {string} [config.url]        Official site / docs entry point.
 * @param {string} [config.focus]      Optional emphasis from the user.
 * @param {string} [config.outputDir]  Where to write the two artifacts (workspace-relative ok).
 * @param {'zh'|'en'} [config.language]
 * @returns {string}
 */
export function composeDiscoveryPrompt(config) {
	const product = String(config?.product ?? '').trim();
	if (product === '') throw new Error('composeDiscoveryPrompt: product is required');
	const language = config?.language === 'en' ? 'en' : 'zh';
	const url = String(config?.url ?? '').trim();
	const focus = String(config?.focus ?? '').trim();
	const slug = product.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'discovery';
	const outputDir = String(config?.outputDir ?? '').trim() || `discovery/${slug}`;
	return (language === 'zh'
		? discoveryPromptZh({ product, url, focus, outputDir })
		: discoveryPromptEn({ product, url, focus, outputDir })).join('\n');
}

/** Chinese closed-loop prompt body. */
function discoveryPromptZh({ product, url, focus, outputDir }) {
	return [
		'你是资深产品经理 + 敏捷教练。请对 **' + product + '** 走完一次「竞品/产品剖析 → 用户故事」的闭环，并把结果落到「用户故事看板」上接受人工评审。',
		'',
		url === '' ? null : '官方入口：' + url,
		focus === '' ? null : '本次重点关注：' + focus,
		'输出目录：' + outputDir + '（相对当前工作区；先确保目录存在）',
		'',
		'## 第一步：用 product-discovery-toolkit skill 产出两份产物',
		'如果当前会话有 `product-discovery-toolkit` skill，**先加载它并严格遵循它的三段流程**（Discover → Map → Refine）与 JSON 契约；没有该 skill 时按下面的等价清单执行，不要自由发挥。',
		'最终必须在 ' + outputDir + ' 下写出两个文件（写完后用 skill 自带的校验脚本校验）：',
		'1. product-research.json —— document_type = product_feature_jtbd_user_story_analysis：产品事实与版本、能力组、产品级与能力级 JTBD、personas、初始用户故事（US-001…）、来源 SRC-xx。',
		'2. agile-planning.json —— document_type = agile_product_planning：Impact Map、用户旅程（含阶段）、故事地图（backbone + release slices + walking skeleton）、themes、epics、精化后的故事（AS-001…，含 3C、INVEST、Given/When/Then 验收标准、origin_story_ids 回指 US-xx）。',
		'硬性要求：',
		'- 事实先于解释：能力主张必须有官方来源；推断必须标注 analyst_hypothesis；',
		'- 不要编造优先级、故事点、排期或团队承诺——这两个产物本来就不该有优先级和故事点；',
		'- 每条精化故事必须有：title、card.statement、conversation、confirmation.acceptance_criteria（Given/When/Then）、invest_assessment、readiness_state、origin_story_ids；',
		'- ID 稳定且可追溯：AS-xxx 通过 origin_story_ids 回指 US-xxx，epic/theme/journey/feature/source 用各自前缀。',
		'',
		'## 第二步：直接导入看板（必须调用工具，不要只在对话里复述）',
		'先调 `story_board_query {view:"products"}` 看该产品是否已存在，避免重复建产品。然后：',
		'1. `story_board_import { artifactPath: "' + outputDir + '/product-research.json", productName: "' + product + '" }`',
		'   → 产品研究、角色、能力组、来源、初始故事（discovery 阶段，留在产品待办池）。',
		'2. `story_board_import { artifactPath: "' + outputDir + '/agile-planning.json", projectName: "' + product + ' 产品规划" }`',
		'   → Impact Map、旅程、故事地图、主题、史诗、精化故事；每条 release slice 会自动变成一块「发布看板」，其中的故事进入待开发列。',
		'3. 若两个产物的产品名与第一步不一致，用 productName / projectName 显式对齐；重复导入是幂等的，不会产生重复故事。',
		'',
		'## 第三步：汇报，并把人放到评审位上',
		'用 4 行以内汇报：建了什么产品/项目、多少条研究故事与精化故事、多少个主题/史诗/发布切片、有多少条故事待评审。',
		'然后明确告诉我：打开侧边栏「用户故事看板」→「评审」页签逐条审核（通过 / 退回 / 重置），审核通过的故事才会在 DoR 上放行进入迭代。**不要替我批量通过评审**——评审是产品经理的人工职责。'
	].filter((line) => line !== null);
}

/** English closed-loop prompt body. */
function discoveryPromptEn({ product, url, focus, outputDir }) {
	return [
		'You are a senior product manager and agile coach. Run one closed loop of **competitor/product discovery → user stories** for **' + product + '**, and land the result on the user-story board for human review.',
		'',
		url === '' ? null : 'Official entry point: ' + url,
		focus === '' ? null : 'Focus for this pass: ' + focus,
		'Output directory: ' + outputDir + ' (relative to the workspace; create it first)',
		'',
		'## Step 1 — Produce the two artifacts with the product-discovery-toolkit skill',
		'If this session has the `product-discovery-toolkit` skill, **load it and follow its three stages** (Discover → Map → Refine) and JSON contracts exactly. Without the skill, follow the checklist below — do not improvise a different format.',
		'Write both files under ' + outputDir + ' and validate them with the skill’s own validators:',
		'1. product-research.json — document_type = product_feature_jtbd_user_story_analysis: product facts and version, capability groups, product- and feature-level JTBD, personas, initial stories (US-001…), sources (SRC-xx).',
		'2. agile-planning.json — document_type = agile_product_planning: impact map, user journeys with stages, story map (backbone + release slices + walking skeleton), themes, epics, refined stories (AS-001… with 3C, INVEST, Given/When/Then criteria and origin_story_ids).',
		'Rules:',
		'- Evidence before interpretation: capability claims need an official source; label inferences analyst_hypothesis.',
		'- Never invent priority, story points, schedules or team commitments — these artifacts deliberately contain none.',
		'- Every refined story needs title, card.statement, conversation, confirmation.acceptance_criteria (Given/When/Then), invest_assessment, readiness_state and origin_story_ids.',
		'- Stable, traceable IDs: AS-xxx points back to US-xxx; epics/themes/journeys/features/sources keep their own prefixes.',
		'',
		'## Step 2 — Import straight onto the board (call the tool, do not just print)',
		'Query `story_board_query {view:"products"}` first so you do not create a duplicate product. Then:',
		'1. `story_board_import { artifactPath: "' + outputDir + '/product-research.json", productName: "' + product + '" }`',
		'   → research, personas, capabilities, sources, and discovery-stage stories (kept in the product backlog).',
		'2. `story_board_import { artifactPath: "' + outputDir + '/agile-planning.json", projectName: "' + product + ' planning" }`',
		'   → impact map, journeys, story map, themes, epics, refined stories; each release slice becomes a release board with its stories committed to it.',
		'3. If the artifact product name differs from step 1, align with productName / projectName. Re-importing is idempotent.',
		'',
		'## Step 3 — Report, and put the human in the reviewer’s seat',
		'In 4 lines or fewer: what product/project you created, how many discovery vs refined stories, how many themes/epics/slices, and how many stories await review.',
		'Then tell me to open the "User Story Board" panel → "Review" tab and approve/return each item. Only approved stories pass the Definition-of-Ready gate. **Do not bulk-approve on my behalf** — review is the product manager’s job.'
	].filter((line) => line !== null);
}
