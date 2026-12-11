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
		'你是一名资深产品经理兼敏捷教练。下面是一个**已经存在的本地项目**，请你反向推导出它的用户故事（User Story），并直接落到「项目管理」上。',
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
		'- projectName: "产品现状梳理"（若该产品已存在且已有项目，先用 story_board_query 查项目名并改用已有项目，避免多建一个）',
		'- boardName: "产品现状梳理"',
		'- defaultStatus: "backlog"',
		'- stories: [ { title, asA, iWant, soThat, acceptanceCriteria: [...], priority, estimate, epic, tags }, ... ]',
		'  每条故事都要把 asA / iWant / soThat / acceptanceCriteria / epic / tags 填满，不要只给 title。示例：',
		'  { title: "通过邀请码注册并登录", asA: "新用户", iWant: "用邀请码注册并登录学习账号", soThat: "快速开始跟读学习", acceptanceCriteria: ["Given 打开注册页 When 输入有效邀请码并提交 Then 创建账号并自动登录"], epic: "用户端 · 账号", tags: ["用户端", "注册"], priority: "P0", estimate: 3 }',
		'',
		'**仅当某个端是真正独立的产品面、且它的故事较多（比如 ≥ 6 条）时**，才为它单独开一块看板：再调一次 story_board_import（productName / projectName 保持不变，boardName 改成按该端命名，如「运营端」），只把该端的故事放进这一次调用。不要为每个端都开看板，避免看板碎片化；拿不准就只用一块看板 + epic 区分。',
		'',
		'## 第五步：汇报',
		'用 3 行以内告诉我：建了哪个产品 / 项目、多少条故事、有没有 WIP 提示。完成后提示我打开侧边栏「项目管理」查看。'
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
		'- projectName: "Current-state import" (if this product already exists with a project, query it first and reuse that name instead of creating a second)',
		'- boardName: "Current-state import"',
		'- defaultStatus: "backlog"',
		'- stories: [ { title, asA, iWant, soThat, acceptanceCriteria: [...], priority, estimate, epic, tags }, ... ]',
		'  Fill in asA / iWant / soThat / acceptanceCriteria / epic / tags for every story — never just a title. Example:',
		'  { title: "Sign up and log in with an invite code", asA: "new user", iWant: "register and log in with an invite code", soThat: "start practicing right away", acceptanceCriteria: ["Given the sign-up page When I submit a valid invite code Then an account is created and I am logged in"], epic: "End user · Account", tags: ["End user", "signup"], priority: "P0", estimate: 3 }',
		'',
		'**Only when a surface is a genuinely separate product face with many stories (say ≥ 6)**, give it its own board: call story_board_import again (same productName / projectName, boardName named after that surface, e.g. "Ops"), passing only that surface’s stories. Do not open a board for every surface — that fragments the board; when in doubt use one board + epics.',
		'',
		'## Step 5 — Report back',
		'In 3 lines or fewer tell me: which product / project you created, how many stories, and any WIP warning. Then tell me to open the "Project Management" panel in the sidebar.'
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
		'你是资深产品经理 + 敏捷教练。请对 **' + product + '** 走完一次「竞品/产品剖析 → 用户故事」的闭环，并把结果落到「项目管理」上接受人工评审。',
		'',
		url === '' ? null : '官方入口：' + url,
		focus === '' ? null : '本次重点关注：' + focus,
		'输出目录：' + outputDir + '（相对当前工作区；先确保目录存在）',
		'项目：两份产物都落在同一个项目——导入工具会复用「' + product + '」已有的项目，没有就建一个以产品名命名的项目；若它已有多个项目，先 `story_board_query {view:"projects"}` 选一个，并在两次导入都传同一个 projectName。',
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
		'   → 产品研究、角色、能力组、来源、初始故事（discovery 阶段，留在项目待办池）。',
		'2. `story_board_import { artifactPath: "' + outputDir + '/agile-planning.json", productName: "' + product + '" }`',
		'   → Impact Map、旅程、故事地图、主题、史诗、精化故事；每条 release slice 会自动变成一块「发布看板」，其中的故事进入待开发列。',
		'3. 若两个产物的产品名与第一步不一致，用 productName / projectName 显式对齐；重复导入是幂等的，不会产生重复故事。',
		'',
		'## 第三步：汇报，并把人放到评审位上',
		'用 4 行以内汇报：建了什么产品/项目、多少条研究故事与精化故事、多少个主题/史诗/发布切片、有多少条故事待评审。',
		'然后明确告诉我：打开侧边栏「项目管理」→「评审」页签逐条审核（通过 / 退回 / 重置），审核通过的故事才会在 DoR 上放行进入迭代。**不要替我批量通过评审**——评审是产品经理的人工职责。'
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
		'Project: both artifacts land in ONE project — the importer reuses the project the product already has and creates a product-named project when none exists; if the product has several, query `story_board_query {view:"projects"}` first and pass the chosen projectName on both imports.',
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
		'   → research, personas, capabilities, sources, and discovery-stage stories (kept in the project backlog).',
		'2. `story_board_import { artifactPath: "' + outputDir + '/agile-planning.json", productName: "' + product + '" }`',
		'   → impact map, journeys, story map, themes, epics, refined stories; each release slice becomes a release board with its stories committed to it.',
		'3. If the artifact product name differs from step 1, align with productName / projectName. Re-importing is idempotent.',
		'',
		'## Step 3 — Report, and put the human in the reviewer’s seat',
		'In 4 lines or fewer: what product/project you created, how many discovery vs refined stories, how many themes/epics/slices, and how many stories await review.',
		'Then tell me to open the "Project Management" panel → "Review" tab and approve/return each item. Only approved stories pass the Definition-of-Ready gate. **Do not bulk-approve on my behalf** — review is the product manager’s job.'
	].filter((line) => line !== null);
}

/* -------------------------------------------------------------------------- */
/* Quickstart: idea → research + planning → first reviewable board            */
/* -------------------------------------------------------------------------- */

/** The product-derived workspace folder a quickstart writes its artifacts to. */
export function startOutputDir(product) {
	const text = String(product ?? '').trim();
	if (text === '') throw new Error('startOutputDir: product is required');
	const ascii = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
	if (ascii !== '') return `discovery/${ascii}`;
	// A non-Latin name still needs a stable, collision-free folder instead of
	// every Chinese product sharing `discovery/product`.
	let hash = 0;
	for (const character of text) hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
	return `discovery/p${hash.toString(36).slice(0, 6)}`;
}

/** The default quickstart project name, shared by the route and the panel. */
export function startProjectName(product, language) {
	const text = String(product ?? '').trim();
	if (text === '') throw new Error('startProjectName: product is required');
	const suffix = language === 'en' ? 'planning' : '产品规划';
	return `${text} ${suffix}`.slice(0, 80);
}

/**
 * Compose the "start a product" prompt used by the overview quickstart.
 *
 * Two starting points share one destination: a first, reviewable plan on the
 * board. `idea` begins from the user's own product brief (no external product
 * to tear down), `product` begins from a real product or competitor. Both pin
 * the product and project that the panel has already created, so the agent
 * imports into that skeleton instead of creating duplicates.
 *
 * @param {object} config
 * @param {'idea'|'product'} [config.mode]
 * @param {string} config.product             Product name (required).
 * @param {string} [config.projectName]       Existing project the plan lands in.
 * @param {string} [config.idea]              One-line problem statement (idea mode).
 * @param {string} [config.audience]          Target users (idea mode).
 * @param {string} [config.scope]             This release's scope (idea mode).
 * @param {string} [config.url]               Official entry point (product mode).
 * @param {string} [config.focus]             Emphasis from the user (product mode).
 * @param {string} [config.startDate]
 * @param {string} [config.endDate]
 * @param {string} [config.outputDir]         Artifact directory, workspace-relative.
 * @param {boolean} [config.existing]         The product/project already hold content.
 * @param {'zh'|'en'} [config.language]
 * @returns {string} The full prompt text.
 */
export function composeStartPrompt(config) {
	const product = String(config?.product ?? '').trim();
	if (product === '') throw new Error('composeStartPrompt: product is required');
	const language = config?.language === 'en' ? 'en' : 'zh';
	const mode = config?.mode === 'product' ? 'product' : 'idea';
	const projectName = String(config?.projectName ?? '').trim() || startProjectName(product, language);
	const outputDir = String(config?.outputDir ?? '').trim() || startOutputDir(product);
	const shared = {
		product,
		projectName,
		outputDir,
		idea: String(config?.idea ?? '').trim(),
		audience: String(config?.audience ?? '').trim(),
		scope: String(config?.scope ?? '').trim(),
		url: String(config?.url ?? '').trim(),
		focus: String(config?.focus ?? '').trim(),
		startDate: String(config?.startDate ?? '').trim(),
		endDate: String(config?.endDate ?? '').trim(),
		existing: config?.existing === true
	};
	const lines = language === 'zh'
		? (mode === 'product' ? startProductPromptZh(shared) : startIdeaPromptZh(shared))
		: (mode === 'product' ? startProductPromptEn(shared) : startIdeaPromptEn(shared));
	return lines.join('\n');
}

/** Shared Chinese import + hand-off sections, so both modes end identically. */
function startHandoffZh({ product, projectName, outputDir }) {
	return [
		'',
		'## 第二步：导入看板（必须调用工具，不要只在对话里复述）',
		'产品与项目已经在面板里建好，先 `story_board_query {view:"products"}` 确认，然后：',
		'1. `story_board_import { artifactPath: "' + outputDir + '/product-research.json", productName: "' + product + '", projectName: "' + projectName + '" }`',
		'   → 产品研究、personas、能力组、来源、初始故事（discovery 阶段：留在项目待办池，不上看板）。',
		'2. `story_board_import { artifactPath: "' + outputDir + '/agile-planning.json", productName: "' + product + '", projectName: "' + projectName + '" }`',
		'   → Impact Map、旅程、故事地图、主题、史诗、精化故事；每条 release slice 会自动变成一块发布看板。',
		'3. 不要新建重复的产品 / 项目；重复导入是幂等的，已有故事会被更新而不是复制。',
		'',
		'## 第三步：汇报并交棒',
		'- 用 4 行以内汇报：产品 / 项目、研究数量、故事 / 史诗 / 切片数量、有多少条待评审。',
		'- 列出你最不确定的 3 个假设，并且只问我 1 个需要拍板的问题。',
		'- 最后告诉我：打开侧边栏「项目管理」→「评审」逐条通过 / 退回。**不要替我批量通过**——评审是产品经理的人工职责。'
	];
}

/** Shared English import + hand-off sections. */
function startHandoffEn({ product, projectName, outputDir }) {
	return [
		'',
		'## Step 2 — Import onto the board (call the tool, do not just print)',
		'The product and project already exist in the panel. Confirm with `story_board_query {view:"products"}`, then:',
		'1. `story_board_import { artifactPath: "' + outputDir + '/product-research.json", productName: "' + product + '", projectName: "' + projectName + '" }`',
		'2. `story_board_import { artifactPath: "' + outputDir + '/agile-planning.json", productName: "' + product + '", projectName: "' + projectName + '" }`',
		'   → each release slice becomes a release board. Do not create duplicate products or projects; re-importing is idempotent.',
		'',
		'## Step 3 — Report and hand back',
		'- In 4 lines or fewer: product/project, research counts, stories/epics/slices, and how many await review.',
		'- List your 3 riskiest assumptions and ask me exactly 1 decision question.',
		'- Tell me to open "项目管理" → "评审" and approve or return each item. **Do not bulk-approve on my behalf.**'
	];
}

/** Chinese product brief block shared by both starters. */
function startBriefZh({ idea, audience, scope, url, focus, startDate, endDate, existing }) {
	const timebox = startDate === '' && endDate === ''
		? null
		: '时间盒：' + (startDate === '' ? '未定' : startDate) + ' → ' + (endDate === '' ? '未定' : endDate);
	return [
		idea === '' ? null : '一句话：' + idea,
		audience === '' ? null : '目标用户：' + audience,
		scope === '' ? null : '本期范围：' + scope,
		timebox,
		url === '' ? null : '官方入口：' + url,
		focus === '' ? null : '本次重点关注：' + focus,
		existing ? '看板里已经有这个产品 / 项目的内容：这次是**补齐与更新**，沿用已有 id，不要新建重复的产品 / 项目。' : null
	].filter((line) => line !== null);
}

/** English product brief block. */
function startBriefEn({ idea, audience, scope, url, focus, startDate, endDate, existing }) {
	const timebox = startDate === '' && endDate === ''
		? null
		: 'Timebox: ' + (startDate === '' ? 'open' : startDate) + ' → ' + (endDate === '' ? 'open' : endDate);
	return [
		idea === '' ? null : 'One-liner: ' + idea,
		audience === '' ? null : 'Target users: ' + audience,
		scope === '' ? null : 'Scope for this release: ' + scope,
		timebox,
		url === '' ? null : 'Official entry point: ' + url,
		focus === '' ? null : 'Focus for this pass: ' + focus,
		existing ? 'The product/project already contains work: this pass **completes and updates** it; reuse existing ids and do not create duplicates.' : null
	].filter((line) => line !== null);
}

/** Chinese idea → plan prompt. */
function startIdeaPromptZh(config) {
	const { product, projectName, outputDir } = config;
	const brief = startBriefZh(config);
	return [
		'你是资深产品经理 + 敏捷教练，也是我的 AI PM。我们要把「' + product + '」从零做成第一版**可评审、可交付**的计划。',
		'',
		'## 产品简报（来自我的口述）',
		...brief,
		'- 产品 / 项目：' + product + ' / ' + projectName + '（已在面板中建好）',
		'- 产物目录：' + outputDir + '（相对当前工作区；先创建目录）',
		'',
		'规则：简报内容属于 user_provided；你的推断一律标注 analyst_hypothesis；拿不准的写成 assumptions / openQuestions。**没有外部来源时不要编造来源或引用。**',
		'',
		'## 第一步：产品发现（先方法，后结论）',
		'- 如果当前会话有 `product-discovery-toolkit` skill，**先加载它**，严格遵循它的 Discover → Map → Refine 流程与 JSON 契约；没有就按下面的等价清单执行，不要自由发挥。',
		'- 在 ' + outputDir + ' 下写出两个文件（写完用 skill 自带的校验脚本校验）：',
		'  1. product-research.json —— document_type = product_feature_jtbd_user_story_analysis：产品定位、personas（不超过 3 个，标注假设）、能力组（3–6 个）及各组 JTBD、初始用户故事 US-001…、来源 SRC-xx（无外部来源时用 user_provided）。',
		'  2. agile-planning.json —— document_type = agile_product_planning：Impact Map（目标 → 影响 → 交付物）、用户旅程（含阶段）、故事地图（backbone + release slices + walking skeleton）、themes、epics、精化故事 AS-001…（3C + INVEST + Given/When/Then + origin_story_ids）。',
		'- 硬性要求：',
		'  - 范围纪律：只做「本期范围」内的能力；范围外的写进 exclusions，不要偷偷扩展。',
		'  - 第一版只保留能端到端证明价值的 6–12 条精化故事；其余放进后续 release slice。',
		'  - 不编造优先级、故事点、排期或团队承诺；宁可留空，也不要编。',
		'  - ID 稳定可追溯：AS-xxx 用 origin_story_ids 回指 US-xxx。',
		...startHandoffZh(config)
	];
}

/** English idea → plan prompt. */
function startIdeaPromptEn(config) {
	const { product, projectName, outputDir } = config;
	const brief = startBriefEn(config);
	return [
		'You are a senior product manager and agile coach — my AI PM. Turn **' + product + '** from an idea into a first **reviewable, buildable** plan.',
		'',
		'## Product brief (from me)',
		...brief,
		'- Product / project: ' + product + ' / ' + projectName + ' (already created in the panel)',
		'- Artifact directory: ' + outputDir + ' (workspace-relative; create it first)',
		'',
		'Rules: the brief is user_provided; label every inference analyst_hypothesis; record doubt as assumptions/openQuestions. **Never invent external sources or citations.**',
		'',
		'## Step 1 — Product discovery (method first)',
		'- If this session has the `product-discovery-toolkit` skill, **load it** and follow Discover → Map → Refine and its JSON contracts exactly. Otherwise use the checklist below.',
		'- Write both files under ' + outputDir + ' and run the skill’s validators:',
		'  1. product-research.json — document_type = product_feature_jtbd_user_story_analysis: positioning, personas (max 3, assumptions labelled), 3–6 capability groups with JTBD, initial stories US-001…, sources SRC-xx (user_provided when there is no external source).',
		'  2. agile-planning.json — document_type = agile_product_planning: impact map (goal → impacts → deliverables), journeys with stages, story map (backbone + release slices + walking skeleton), themes, epics, refined stories AS-001… (3C, INVEST, Given/When/Then, origin_story_ids).',
		'- Hard requirements:',
		'  - Scope discipline: only capabilities inside the stated scope; list exclusions instead of quietly expanding.',
		'  - The first release keeps only 6–12 refined stories that prove the value end to end; later work goes into later release slices.',
		'  - Never invent priority, story points, schedules or team commitments — leave them empty.',
		'  - Stable traceable IDs: AS-xxx points back to US-xxx via origin_story_ids.',
		...startHandoffEn(config)
	];
}

/** Chinese product/competitor → plan prompt. */
function startProductPromptZh(config) {
	const { product, projectName, outputDir } = config;
	const brief = startBriefZh(config);
	return [
		'你是资深产品经理 + 敏捷教练，也是我的 AI PM。请对 **' + product + '** 走完一次「产品剖析 → 用户故事 → 首版规划」的闭环，并把结果落到「项目管理」上接受人工评审。',
		'',
		'## 剖析对象',
		...brief,
		'- 产品 / 项目：' + product + ' / ' + projectName + '（已在面板中建好）',
		'- 产物目录：' + outputDir + '（相对当前工作区；先创建目录）',
		'',
		'规则：能力主张尽量有官方来源（SRC-xx）；拿不到来源的判断标注 analyst_hypothesis，**不要编造引用**。',
		'',
		'## 第一步：产品发现（事实先于解释）',
		'- 如果当前会话有 `product-discovery-toolkit` skill，**先加载它**，严格遵循 Discover → Map → Refine 与 JSON 契约；没有就按下面的等价清单执行。',
		'- 在 ' + outputDir + ' 下写出两个文件（写完用 skill 自带的校验脚本校验）：',
		'  1. product-research.json —— document_type = product_feature_jtbd_user_story_analysis：产品事实与版本、personas（不超过 3 个）、能力组（3–6 个）及各组 JTBD、初始用户故事 US-001…、来源 SRC-xx。',
		'  2. agile-planning.json —— document_type = agile_product_planning：Impact Map、用户旅程（含阶段）、故事地图（backbone + release slices + walking skeleton）、themes、epics、精化故事 AS-001…（3C + INVEST + Given/When/Then + origin_story_ids）。',
		'- 硬性要求：',
		'  - 偏推断的能力必须能找到来源；没有来源就降级为 analyst_hypothesis。',
		'  - 第一版只保留能端到端证明价值的 6–12 条精化故事；其余放进后续 release slice。',
		'  - 不要编造优先级、故事点、排期或团队承诺。',
		...startHandoffZh(config)
	];
}

/** English product/competitor → plan prompt. */
function startProductPromptEn(config) {
	const { product, projectName, outputDir } = config;
	const brief = startBriefEn(config);
	return [
		'You are a senior product manager and agile coach — my AI PM. Run one closed loop of **product/competitor teardown → user stories → first plan** for **' + product + '**, landing the result on the board for human review.',
		'',
		'## Subject',
		...brief,
		'- Product / project: ' + product + ' / ' + projectName + ' (already created in the panel)',
		'- Artifact directory: ' + outputDir + ' (workspace-relative; create it first)',
		'',
		'Rules: ground capability claims in official sources (SRC-xx); label anything without a source as analyst_hypothesis. **Never invent citations.**',
		'',
		'## Step 1 — Product discovery (evidence before interpretation)',
		'- If this session has the `product-discovery-toolkit` skill, **load it** and follow Discover → Map → Refine and its JSON contracts exactly.',
		'- Write both files under ' + outputDir + ' and run the skill’s validators:',
		'  1. product-research.json — document_type = product_feature_jtbd_user_story_analysis: product facts and version, personas (max 3), 3–6 capability groups with JTBD, initial stories US-001…, sources SRC-xx.',
		'  2. agile-planning.json — document_type = agile_product_planning: impact map, journeys with stages, story map (backbone + release slices + walking skeleton), themes, epics, refined stories AS-001… (3C, INVEST, Given/When/Then, origin_story_ids).',
		'- Hard requirements:',
		'  - Every inferred capability needs a source; without one it becomes analyst_hypothesis.',
		'  - The first release keeps only 6–12 refined stories that prove the value end to end.',
		'  - Never invent priority, story points, schedules or team commitments.',
		...startHandoffEn(config)
	];
}
