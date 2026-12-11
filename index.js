/**
 * dsh-story-board — Host half.
 *
 * One file-backed document (products → projects → boards → stories) behind
 * three agent tools and the authenticated /api routes for the Web panel. The
 * domain lives in `store.js`; this module only wires it to Cordis.
 *
 * The deliberate split, copied from the Harness user-action guidance: the UI
 * button and the agent tool call the exact same store method, so a card the
 * model moves and a card the user drags cannot diverge. WIP limits are
 * returned as warnings instead of refusals — the board surfaces a breach
 * rather than silently blocking the drop.
 */

import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { PRIORITIES, REVIEW_STATUSES, STATUSES, StoryBoardStore } from './store.js';
import { composeDiscoveryPrompt, composeProjectImportPrompt, composeStartPrompt, deriveProductKey, deriveProductName, startOutputDir, startProjectName } from './prompt.js';

/** Cordis plugin id and the loader row id in cordis.patch.yml. */
export const name = 'dsh-story-board';

/** Where the document lives; `DSH_STORY_BOARD_STORE` overrides for tests or shared stores. */
export function storeFilePath() {
	const explicit = process.env.DSH_STORY_BOARD_STORE;
	if (typeof explicit === 'string' && explicit.trim() !== '') return resolve(explicit.trim());
	const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
		? process.env.DSH_HOME
		: join(homedir(), '.dsh');
	return resolve(home, 'story-board', 'store.json');
}

/** The five status ids accepted by the tools. */
const STATUS_ENUM = STATUSES.map((status) => status.id);

/** Text shared by both tools: the hierarchy, statuses, and where data lives. */
const MODEL = `Data model (one product-discovery → delivery document):

Research layer (product-scoped)
- Product: what is being built. key, name, description, color, repoUrl, localPath, plus research facts: positioning, publisher, platform, currentVersion, researchAsOf, homepage, researchNotes{scope,versionInterpretation,featureAccessCaveat,analysisMethod,notInScope}, productJtbd{coreJob,functionalJobs,emotionalJobs,socialJobs,strategyHypothesis}.
- Persona: ref "P-01", name, context, goals[], painPoints[]. Who has the job.
- Source: ref "SRC-01", title, url, publisher, publishedAt, usedFor. The evidence registry every claim traces back to.
- Feature: ref "F-01", category, name, tier, tierNote, capability, userTrigger, userPain, jtbd{when,iWantTo,soICan,functionalJob,emotionalJob,socialJob}, productMotivation, userMotivation, productGoal, designPrinciples[].
- Insight: ref "I-01", insight, evidence, productImplication.

Planning layer (project-scoped)
- Project: a time-boxed initiative under one product. Plus planning{mode,objective,scope,asOf,researchArtifact,assumptions[],exclusions[]}, actors (ACT-01 = the impact-map actor), impactMap{goal{statement,basis,metric,target,sourceRefs},impacts,deliverables}.
- Theme: ref "TH-01", name, rationale. A grouping label, not a release.
- Epic: ref "EP-01", title, desiredOutcome, themeRef, childStoryRefs[], decompositionStatus (not_decomposed|partially_decomposed|decomposed), decompositionNote.
- Journey: ref "J-01", personaRef, jobStatement, scenario, entryTrigger, exitOutcome, stages[{ref:"JS-01",name,order,userGoal,userActions[],touchpoints[],painPoints[],opportunities[]}].
- StoryMap: ref "SM-01", journeyRef, backbone[{ref:"ACTIVITY-01",name,order,stageRefs[],tasks[{ref:"TASK-01",name,order,storyRefs[]}]}], releaseSlices[{ref:"REL-01",name,sequence,intent,userOutcome,includedStoryRefs[],excludedScope[],basis}], walkingSkeleton{releaseSliceRef,userOutcome,validationGoal,steps[],excludedScope[]}.
- Board: one iteration, one release slice (kind "release", created from REL-xx), or a continuous flow. Stories with no board live in the project backlog.
- Story: the card.
  key = per-project stable short code ("US-01" manual, "US-001"/"AS-001" from an artifact).
  ref = artifact id (discovery "US-001"; delivery "AS-001"). stage = discovery | delivery.
  title, asA/iWant/soThat (Connextra), statement (verbatim card text), acceptanceCriteria (strings, {text,done}, or {scenario,given,when,then}).
  priority (P0-P3 or null = not prioritised — artifacts deliberately carry no priority), estimate, assignee, tags.
  epic/epicRef, themeRef, releaseRef, personaRef, featureRefs[], sourceRefs[], originRefs[], journeyRef/stageRef/activityRef/taskRef, evidenceBasis.
  conversation{context,businessRules[],edgeCases[],assumptions[],openQuestions[],dependencyNotes[]}, invest{independent,negotiable,valuable,estimable,small,testable,overall} (each {status,rationale}), readiness (draft|needs_conversation|refined|ready_for_development), review{status,reviewer,reviewedAt,note}, status, blocked/blockedReason.

Status meanings: backlog = 待办 (candidate pool), todo = 待开发 (committed to this board), in_progress = 开发中 (WIP 3), verify = 待验收 (WIP 5), done = 已完成 (meets DoD). WIP limits are advisory: a move succeeds and returns a wip_exceeded warning.
Review meanings: draft | needs_review | changes_requested | approved. A delivery story that is not approved but sits in todo or later returns a not_approved warning (Definition of Ready); a story with no acceptance criteria returns missing_ac. Only delivery stories are board-eligible — discovery stories stay in the product backlog as the raw material a PM refines.`;

/** Query tool: read before writing so ids and existing keys are real. */
const QUERY_DESCRIPTION = `Read the product-discovery → delivery model: research, planning, story map, review queue, board, and stories.

Call this before any write that needs an id, and whenever the user asks "what's on the board / what's blocked / what's in progress / what needs review / which stories exist". Never guess ids or story keys.

Views:
- overview — counts (products/projects/boards/stories, discovery vs delivery, points, personas/features/sources/epics/themes), status and review distribution, WIP breaches, blocked stories, pending reviews, recent activity.
- products — products with project/board/persona/feature/story counts.
- projects — projects with counts; filter by productId.
- boards — boards with story counts and per-column WIP; filter by projectId. kind is "iteration", "release" or "flow"; release boards carry releaseRef "REL-xx".
- stories — delivery stories by default; filter by projectId, boardId, status, priority, assignee, epic, epicRef, releaseRef, review, query; pass stage:"discovery" or "all" to see research-stage stories.
- story — one story by id, key ("US-03"), ref ("AS-003") or query, with its project, board, epic and theme.
- board — one board with all its stories and WIP counts, ready to render.
- research — the product research bundle: product facts, product-level JTBD, personas, features (each with its discovery stories), insights, sources.
- planning — the project planning bundle: planning context, actors, impact map (goal → impacts → deliverables), journeys with stages, story maps, themes (with epic refs), epics (with child stories), boards.
- storymap — the story map grid for a project: columns are backbone activities/tasks, rows are release slices with their cells, plus stories not placed on the map (unmapped). Pass journeyRef to pick one story map.
- review — the review queue: stories (delivery), epics and themes by review status; filters projectId, kind (story|epic|theme), status (draft|needs_review|changes_requested|approved, or "pending" for anything not approved).
- epic — one epic by id or ref with its child stories and theme.
- theme — one theme by id or ref with its epics and stories.
- journey — one journey by id or ref with its stories.

${MODEL}

Pass filters at the top level. Results are JSON; story records include asA/iWant/soThat, the acceptance-criteria checklist, review state and traceability refs.`;

/** Apply tool: every mutation, one action at a time. */
const APPLY_DESCRIPTION = `Create, update, delete, move, review, or seed entities in the discovery → delivery model.

Workflow: call story_board_query first, then one action. To import a whole document (Markdown, stories array, or a discovery-toolkit JSON artifact), use story_board_import instead of many create_story calls.

Products / projects / boards:
- create_product {name, key?, description?, color?, repoUrl?, localPath?} → product
- update_product {id, name?, key?, description?, color?, repoUrl?, localPath?} — pass an empty string to clear a code link
- delete_product {id, cascade?} — cascade:true also deletes its projects, boards, stories and research rows (personas/sources/features/insights), plus those projects' journeys/story maps/themes/epics (default true; set false to refuse when children exist)
- create_project {productId, name, key?, description?, objective?, startDate?, endDate?}
- update_project {id, ...same fields}
- delete_project {id, cascade?} — same rule as above
- create_board {projectId, name, goal?, startDate?, endDate?, wip?, kind?, releaseRef?} — wip overrides e.g. {"in_progress":4}
- update_board {id, name?, goal?, startDate?, endDate?, status?, wip?}
- delete_board {id, moveTo?} — moveTo:"backlog" (default) keeps stories in the project backlog; "delete" removes them

Stories:
- create_story {projectId, boardId?, title, asA?, iWant?, soThat?, acceptanceCriteria?, priority?, estimate?, assignee?, epicRef?, themeRef?, releaseRef?, personaRef?, featureRefs?, sourceRefs?, originRefs?, journeyRef?, stageRef?, activityRef?, taskRef?, tags?, status?, stage?, readiness?, review?, conversation?, invest?, ref?, key?}
- update_story {id|key|ref, ...any story field} — changing status here is allowed
- move_story {id, status, boardId?, beforeStoryId?|afterStoryId?} — the drag-and-drop path; returns from/to and warnings
- set_readiness {id|key|ref, readiness} — draft | needs_conversation | refined | ready_for_development
- delete_story {id}

Review (the PM's manual gate — one decision per entity):
- review_story {id|key|ref, decision: "approve"|"request_changes"|"reset", reviewer?, note?}
- review_epic {id, decision, reviewer?, note?}
- review_theme {id, decision, reviewer?, note?}
Approving a story raises its readiness to at least "refined". Re-importing an artifact never overwrites an existing review decision, status or board assignment.

Research layer:
- create_persona {productId, ref?, name, context?, goals?, painPoints?} / update_persona / delete_persona
- create_source {productId, ref?, title, url?, publisher?, publishedAt?, usedFor?} / update_source / delete_source
- create_feature {productId, ref?, name, category?, tier?, tierNote?, capability?, userTrigger?, userPain?, jtbd?, productMotivation?, userMotivation?, productGoal?, designPrinciples?} / update_feature / delete_feature
- create_insight {productId, ref?, insight, evidence?, productImplication?} / update_insight / delete_insight
Refs are assigned automatically (P-01, SRC-01, F-01, I-01) when omitted.

Planning layer:
- create_theme {projectId, ref?, name, rationale?, review?} / update_theme / delete_theme
- create_epic {projectId, ref?, title, desiredOutcome?, themeRef?, childStoryRefs?, decompositionStatus?, decompositionNote?} / update_epic / delete_epic
- create_journey {projectId, ref?, personaRef?, jobStatement?, scenario?, entryTrigger?, exitOutcome?, stages:[...]} / update_journey / delete_journey
- set_impact_map {projectId, goal?, impacts?, deliverables?} — upserts the project's impact map
Story-map backbone and release slices arrive through story_board_import (they describe a whole map, not one card).

Other:
- import_stories {} — same engine as story_board_import, structured array or Markdown
- import_artifact {document} — same engine as story_board_import with an already-parsed artifact object
- seed_demo {} — creates the nine-story 滴滴赶车 demo product/project/board (no-op if it already exists)
- purge_orphans {} — removes rows whose owning product/project no longer exists (left behind by an older build's incomplete cascade). Reports per-collection counts.
- reset_store {seedDemo?} — DESTRUCTIVE: clears everything. Pass seedDemo:false to stay empty; defaults to reseeding the demo. Only when the user explicitly asks to start over.

Story rules:
- title is required; use a verb phrase ("预估到达时间"), not a ticket number.
- asA/iWant/soThat are the Connextra sentence; acceptanceCriteria is an array of strings, {text,done}, or {scenario,given,when,then}. Write observable, testable criteria.
- A story created with a boardId defaults to status "todo"; without one it defaults to "backlog".
- Never invent a priority: leave it null when the source has none. Do not add story points the user did not ask for.
- Prefer moving existing stories over creating duplicates. Call story_board_query first.

${MODEL}

Returns {ok, value, warnings}. A wip_exceeded warning means the move succeeded but the column is over its limit — report it, do not retry. A not_approved or missing_ac warning is a Definition-of-Ready gap: report it and offer to review or add criteria.`;

/** Import tool: the bridge from a crafted document or artifact to a live model. */
const IMPORT_DESCRIPTION = `Import a whole document into the model in one call. Three input modes:

1. Artifact (the product-discovery-toolkit handoff — preferred):
   - artifactPath: path to product-research.json or agile-planning.json.
   - artifact: the already-parsed JSON object.
   Auto-detected by document_type. product-research.json fills personas, sources, features, insights, product JTBD and the initial discovery stories (US-001…). agile-planning.json fills the impact map, journeys, story maps, release slices, themes, epics and the refined delivery stories (AS-001… with INVEST, conversation, Given/When/Then criteria and origin refs).
   Options: productId|productName, repoUrl, localPath, description, color (product), projectId|projectName, createBoards (default true — every release slice becomes a release board and its stories are committed to it; pass false to keep everything in the backlog).\n   Project default: a named project is reused by name and created when missing; when you name none, the artifact lands in the project the product already has (its first project when it has several — pass projectName to choose). A product gets ONE default project (named after the product) instead of one per artifact — pass the same projectName for product-research.json and agile-planning.json. Re-importing research into a different project moves its discovery stories (matched by ref/key/title) instead of duplicating them.
   Idempotent: re-import refreshes artifact-owned fields and never resets status, board or review decisions.

2. Structured stories:
   - stories: array of story objects (key?, ref?, title, asA?, iWant?, soThat?, acceptanceCriteria?, priority?, estimate?, assignee?, epic?, epicRef?, tags?, status?, …).
   - markdown: the full Markdown text ("**US-01：标题**" + Connextra + "AC" bullets is recognised).
   - markdownPath: a workspace-relative or absolute path to that Markdown file; this tool reads it.

3. Target (for modes 1 and 2, the hierarchy is created on demand when names are given):
   - productId | productKey | productName
   - projectId | projectKey | projectName
   - boardId | boardName (a board is always ensured for document import: pass boardName to name it, otherwise it defaults to the project name so the import never lands board-less)
   Product metadata (repoUrl, localPath, description, color) is applied when the product is created or backfilled; on an existing product only empty fields are filled.

Behavior:
- Idempotent: an existing story with the same ref, key or title is updated, not duplicated. Discovery stories are matched across the product's projects, so correcting the target project moves them instead of cloning them.
- defaultStatus applies to new document-import stories; it defaults to "todo" when a board is targeted and "backlog" otherwise.
- Returns created/updated counts per collection, the resolved product/project/board, the story list, the review backlog, and WIP warnings.

Use artifactPath when the two JSON files exist on disk; use stories/markdown when the document was just written. After an artifact import, tell the user how many stories are waiting for review and offer to open the review queue.`;

/** JSON Schema for the read tool. */
const QUERY_PARAMETERS = {
	type: 'object',
	properties: {
		view: {
			type: 'string',
			enum: ['overview', 'products', 'projects', 'boards', 'stories', 'story', 'board', 'research', 'planning', 'storymap', 'review', 'epic', 'theme', 'journey'],
			description: 'Which slice to read.'
		},
		productId: { type: 'string', description: 'Filter projects/stories/research by product id.' },
		projectId: { type: 'string', description: 'Filter boards/stories/planning by project id.' },
		boardId: { type: 'string', description: 'Filter stories by board id, or select the board for view "board".' },
		id: { type: 'string', description: 'Entity id for the single-entity views (story, epic, theme, journey).' },
		key: { type: 'string', description: 'Story key like "US-03" for view "story".' },
		ref: { type: 'string', description: 'Artifact ref like "AS-003" or "EP-02" for the single-entity views.' },
		status: { type: 'string', enum: [...STATUS_ENUM, 'pending'], description: 'Story status filter; "pending" selects anything awaiting review in view "review".' },
		priority: { type: 'string', enum: [...PRIORITIES], description: 'Filter stories by priority.' },
		assignee: { type: 'string', description: 'Filter stories by assignee (exact match).' },
		epic: { type: 'string', description: 'Filter stories by epic label (exact match).' },
		epicRef: { type: 'string', description: 'Filter stories by epic ref like "EP-02".' },
		releaseRef: { type: 'string', description: 'Filter stories by release slice ref like "REL-01".' },
		review: { type: 'string', enum: [...REVIEW_STATUSES], description: 'Filter stories by review status.' },
		stage: { type: 'string', enum: ['discovery', 'delivery', 'all'], description: 'Story stage; defaults to delivery for view "stories".' },
		kind: { type: 'string', enum: ['story', 'epic', 'theme'], description: 'Entity kind for view "review".' },
		journeyRef: { type: 'string', description: 'Pick one journey/story map for view "storymap".' },
		query: { type: 'string', description: 'Free-text filter over key, ref, title, Connextra text, tags, epic.' },
		includeDone: { type: 'boolean', description: 'Set false to hide done stories. Defaults to true.' }
	},
	required: ['view']
};

/** JSON Schema for the write tool. */
const APPLY_PARAMETERS = {
	type: 'object',
	properties: {
		action: {
			type: 'string',
			enum: [
				'create_product', 'update_product', 'delete_product',
				'create_project', 'update_project', 'delete_project',
				'create_board', 'update_board', 'delete_board',
				'create_story', 'update_story', 'move_story', 'delete_story', 'set_readiness',
				'review_story', 'review_epic', 'review_theme',
				'create_persona', 'update_persona', 'delete_persona',
				'create_source', 'update_source', 'delete_source',
				'create_feature', 'update_feature', 'delete_feature',
				'create_insight', 'update_insight', 'delete_insight',
				'create_theme', 'update_theme', 'delete_theme',
				'create_epic', 'update_epic', 'delete_epic',
				'create_journey', 'update_journey', 'delete_journey',
				'set_impact_map',
				'import_stories', 'import_artifact',
				'purge_orphans',
				'seed_demo', 'reset_store'
			],
			description: 'The single mutation to apply.'
		},
		id: { type: 'string', description: 'Target entity id for update/delete/move/review.' },
		ref: { type: 'string', description: 'Artifact ref (P-01, F-02, EP-01, AS-003 …) when creating or resolving.' },
		productId: { type: 'string' },
		projectId: { type: 'string' },
		boardId: { type: 'string', description: 'Target board; null moves a story to the project backlog.' },
		name: { type: 'string' },
		key: { type: 'string', description: 'Human key (product/project) or story key such as US-07.' },
		description: { type: 'string' },
		color: { type: 'string', enum: ['blue', 'green', 'amber', 'red', 'slate'] },
		objective: { type: 'string', description: 'The one-sentence goal of a project.' },
		goal: { type: 'string', description: 'The one-sentence goal of an iteration board.' },
		startDate: { type: 'string', description: 'YYYY-MM-DD.' },
		endDate: { type: 'string', description: 'YYYY-MM-DD.' },
		wip: { type: 'object', description: 'Board WIP overrides, e.g. {"in_progress":4,"verify":6}.', additionalProperties: { type: ['number', 'null'] } },
		kind: { type: 'string', enum: ['iteration', 'release', 'flow'], description: 'Board kind for create_board.' },
		releaseRef: { type: 'string', description: 'Release slice ref (REL-01) a board implements, or the slice a story belongs to.' },
		title: { type: 'string', description: 'Story or epic title (verb phrase for a story).' },
		asA: { type: 'string', description: 'Connextra role: "作为一个<角色>".' },
		iWant: { type: 'string', description: 'Connextra want: "我想要<功能>".' },
		soThat: { type: 'string', description: 'Connextra value: "以便于<价值>".' },
		statement: { type: 'string', description: 'Verbatim card sentence (kept beside asA/iWant/soThat).' },
		acceptanceCriteria: {
			type: 'array',
			items: { type: ['string', 'object'] },
			description: 'Acceptance criteria: strings, {text,done}, or Given/When/Then objects.'
		},
		priority: { type: ['string', 'null'], enum: [...PRIORITIES, null], description: 'Story priority; null means not prioritised.' },
		estimate: { type: 'number', description: 'Story points.' },
		assignee: { type: 'string' },
		epic: { type: 'string', description: 'Epic label (legacy swimlane grouping).' },
		epicRef: { type: 'string', description: 'Epic ref like "EP-02".' },
		themeRef: { type: 'string', description: 'Theme ref like "TH-02".' },
		personaRef: { type: 'string', description: 'Persona or actor ref like "P-01" / "ACT-01".' },
		featureRefs: { type: 'array', items: { type: 'string' } },
		sourceRefs: { type: 'array', items: { type: 'string' } },
		originRefs: { type: 'array', items: { type: 'string' }, description: 'Research story refs this story refines (US-001).' },
		journeyRef: { type: 'string' },
		stageRef: { type: 'string', description: 'Journey stage ref like "JS-04".' },
		activityRef: { type: 'string', description: 'Story-map activity ref like "ACTIVITY-02".' },
		taskRef: { type: 'string', description: 'Story-map task ref like "TASK-03".' },
		evidenceBasis: { type: 'string', description: 'observed_capability | user_research | user_provided | publicly_stated | analyst_hypothesis.' },
		stage: { type: 'string', enum: ['discovery', 'delivery'], description: 'Story stage.' },
		format: { type: 'string', enum: ['user_story', 'job_story'] },
		readiness: { type: 'string', enum: ['draft', 'needs_conversation', 'refined', 'ready_for_development'] },
		review: { type: 'object', description: 'Review record {status, reviewer?, note?}.' },
		decision: { type: 'string', enum: ['approve', 'request_changes', 'reset'], description: 'Review decision for review_* actions.' },
		reviewer: { type: 'string', description: 'Who made the review decision.' },
		note: { type: 'string', description: 'Review note / requested changes.' },
		conversation: { type: 'object', description: '3C conversation {context, businessRules[], edgeCases[], assumptions[], openQuestions[], dependencyNotes[]}.' },
		invest: { type: 'object', description: 'INVEST assessment; each dimension is {status, rationale} or a status string.' },
		tags: { type: 'array', items: { type: 'string' } },
		status: { type: 'string', enum: [...STATUS_ENUM, ...REVIEW_STATUSES], description: 'Story status (or review status where the action reviews).' },
		beforeStoryId: { type: 'string', description: 'For move_story: insert before this story in the target column.' },
		afterStoryId: { type: 'string', description: 'For move_story: insert after this story in the target column.' },
		blocked: { type: 'boolean' },
		blockedReason: { type: 'string' },
		cascade: { type: 'boolean', description: 'For deletes: also remove children. Defaults to true.' },
		moveTo: { type: 'string', enum: ['backlog', 'delete'], description: 'For delete_board: what to do with its stories.' },
		force: { type: 'boolean', description: 'For seed_demo: create another demo even when one exists.' },
		// Research / planning entity fields.
		category: { type: 'string' },
		capability: { type: 'string' },
		userTrigger: { type: 'string' },
		userPain: { type: 'string' },
		jtbd: { type: 'object', description: 'Feature JTBD {when, iWantTo, soICan, functionalJob, emotionalJob, socialJob}.' },
		productMotivation: { type: 'string' },
		userMotivation: { type: 'string' },
		productGoal: { type: 'string' },
		designPrinciples: { type: 'array', items: { type: 'string' } },
		context: { type: 'string' },
		goals: { type: 'array', items: { type: 'string' } },
		painPoints: { type: 'array', items: { type: 'string' } },
		url: { type: 'string' },
		publisher: { type: 'string' },
		publishedAt: { type: 'string' },
		usedFor: { type: 'string' },
		insight: { type: 'string' },
		evidence: { type: 'string' },
		productImplication: { type: 'string' },
		rationale: { type: 'string' },
		desiredOutcome: { type: 'string' },
		childStoryRefs: { type: 'array', items: { type: 'string' } },
		decompositionStatus: { type: 'string', enum: ['not_decomposed', 'partially_decomposed', 'decomposed'] },
		decompositionNote: { type: 'string' },
		jobStatement: { type: 'string' },
		scenario: { type: 'string' },
		entryTrigger: { type: 'string' },
		exitOutcome: { type: 'string' },
		stages: { type: 'array', items: { type: 'object' }, description: 'Journey stages.' },
		impactMap: { type: 'object', description: 'For set_impact_map: {goal, impacts, deliverables}.' },
		document: { type: 'object', description: 'For import_artifact: the parsed artifact JSON.' },
		stories: { type: 'array', items: { type: 'object' }, description: 'For import_stories: story objects.' },
		markdown: { type: 'string' },
		markdownPath: { type: 'string' },
		story: { type: 'object', description: 'Alternative bag for create_story fields.' },
		product: { type: 'object', description: 'Alternative bag for product fields.' },
		project: { type: 'object', description: 'Alternative bag for project fields.' },
		board: { type: 'object', description: 'Alternative bag for board fields.' },
		patch: { type: 'object', description: 'Alternative bag for update_* fields.' },
		payload: { type: 'object', description: 'Alternative bag; merged over the flat fields.' }
	},
	required: ['action']
};

/** JSON Schema for the import tool. */
const IMPORT_PARAMETERS = {
	type: 'object',
	properties: {
		artifactPath: { type: 'string', description: 'Path to product-research.json or agile-planning.json (absolute or workspace-relative).' },
		artifact: { type: 'object', description: 'Already-parsed artifact object.' },
		createBoards: { type: 'boolean', description: 'Artifact mode: turn each release slice into a release board. Defaults to true.' },
		productId: { type: 'string' },
		productKey: { type: 'string' },
		productName: { type: 'string', description: 'Creates the product when it does not exist.' },
		repoUrl: { type: 'string', description: 'Repository link recorded on the created product (or backfilled onto an existing one when empty).' },
		localPath: { type: 'string', description: 'Local project root recorded on the created product (or backfilled onto an existing one when empty).' },
		description: { type: 'string', description: 'Description for the created product.' },
		color: { type: 'string', enum: ['blue', 'green', 'amber', 'red', 'slate'], description: 'Color for the created product.' },
		projectId: { type: 'string' },
		projectKey: { type: 'string' },
		projectName: { type: 'string', description: 'Target project for both artifact imports. A named project is reused by name and created when missing; when omitted, the import lands in the product\'s existing project (its first project when there are several; one named after the product when there is none).' },
		boardId: { type: 'string' },
		boardName: { type: 'string', description: 'Finds or creates this board in the project.' },
		boardGoal: { type: 'string' },
		startDate: { type: 'string' },
		endDate: { type: 'string' },
		defaultStatus: { type: 'string', enum: STATUS_ENUM },
		stories: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					key: { type: 'string' },
					ref: { type: 'string' },
					title: { type: 'string' },
					asA: { type: 'string' },
					iWant: { type: 'string' },
					soThat: { type: 'string' },
					acceptanceCriteria: { type: 'array', items: { type: ['string', 'object'] } },
					priority: { type: 'string', enum: [...PRIORITIES] },
					estimate: { type: 'number' },
					assignee: { type: 'string' },
					epic: { type: 'string' },
					epicRef: { type: 'string' },
					tags: { type: 'array', items: { type: 'string' } },
					status: { type: 'string', enum: STATUS_ENUM },
					blocked: { type: 'boolean' },
					blockedReason: { type: 'string' }
				},
				required: ['title']
			}
		},
		markdown: { type: 'string', description: 'Full Markdown document to parse.' },
		markdownPath: { type: 'string', description: 'Path to a Markdown document (relative to the session workspace or absolute).' }
	}
};

/** One JSON tool result for the model. */
const toolOutput = {
	schema: { type: 'object', additionalProperties: true },
	render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }]
};

/** Canonical failure object; never throws out of a tool. */
function failureOf(error) {
	return {
		ok: false,
		error: {
			code: error?.code ?? 'story_board_failed',
			message: error?.message ?? String(error)
		}
	};
}

/** Merge the optional `payload` bag over the flat arguments. */
function inputOf(args) {
	if (args === null || typeof args !== 'object') return {};
	const { payload, ...rest } = args;
	return payload !== null && typeof payload === 'object' && Array.isArray(payload) !== true
		? { ...rest, ...payload }
		: rest;
}

/** The session workspace, for resolving a relative markdownPath. */
function cwdOf(ctx, exec) {
	try {
		const agentId = exec?.agent?.id;
		if (typeof agentId === 'string' && agentId !== '') {
			const session = ctx.get('sessions')?.get?.(agentId);
			const cwd = session?.header?.cwd;
			if (typeof cwd === 'string' && cwd !== '') return cwd;
		}
	} catch {
		// The sessions service is optional in exotic scopes.
	}
	try {
		const cwd = ctx.get('workingDirectory')?.defaultDirectory;
		if (typeof cwd === 'string' && cwd !== '') return cwd;
	} catch {
		// Fall through to the process directory.
	}
	return process.cwd();
}

/** Read an import document through the fs service so the session sandbox is respected. */
async function readDocument(ctx, exec, pathLike) {
	const cwd = cwdOf(ctx, exec);
	const absolute = isAbsolute(pathLike) ? pathLike : resolve(cwd, pathLike);
	const fsService = ctx.get('fs');
	if (fsService !== undefined && typeof fsService.resolve === 'function' && typeof fsService.readText === 'function') {
		const target = await fsService.resolve(absolute, { cwd, signal: exec?.signal });
		return await fsService.readText(target, exec?.signal);
	}
	return await readFile(absolute, 'utf8');
}

/** The host workspace root, for resolving a path typed into the panel. */
function workspaceDirOf(ctx) {
	try {
		const cwd = ctx.get('workingDirectory')?.defaultDirectory;
		if (typeof cwd === 'string' && cwd !== '') return cwd;
	} catch {
		// Fall through to the process directory.
	}
	return process.cwd();
}

/** Build the three tool definitions over one store. */
function toolsOf(ctx, store) {
	return [
		{
			name: 'story_board_query',
			description: QUERY_DESCRIPTION,
			parameters: QUERY_PARAMETERS,
			output: toolOutput,
			timeoutMs: 15_000,
			isConcurrencySafe: () => true,
			async execute(args) {
				try {
					const input = inputOf(args);
					const value = await store.query(String(input.view ?? ''), input);
					return { ok: true, ...value };
				} catch (error) {
					return failureOf(error);
				}
			}
		},
		{
			name: 'story_board_apply',
			description: APPLY_DESCRIPTION,
			parameters: APPLY_PARAMETERS,
			output: toolOutput,
			timeoutMs: 15_000,
			isConcurrencySafe: () => false,
			async execute(args) {
				try {
					const input = inputOf(args);
					const action = String(input.action ?? '');
					delete input.action;
					const result = await store.command(action, input);
					if (result.ok !== true) return result;
					return { ok: true, value: result.value, warnings: result.warnings ?? [] };
				} catch (error) {
					return failureOf(error);
				}
			}
		},
		{
			name: 'story_board_import',
			description: IMPORT_DESCRIPTION,
			parameters: IMPORT_PARAMETERS,
			output: toolOutput,
			timeoutMs: 30_000,
			isConcurrencySafe: () => false,
			async execute(args, exec) {
				try {
					const input = inputOf(args);
					// Artifact mode: the product-discovery-toolkit handoff. The file is
					// read through the fs service so the session sandbox applies, then
					// parsed here (the store is pure and never touches disk).
					const inline = input.artifact ?? input.document;
					const artifactPath = typeof input.artifactPath === 'string' ? input.artifactPath.trim() : '';
					if (inline !== undefined || artifactPath !== '') {
						let document = inline;
						if (document === undefined) {
							document = JSON.parse(await readDocument(ctx, exec, artifactPath));
						}
						const result = await store.command('import_artifact', { ...input, artifactPath: undefined, artifact: undefined, document });
						if (result.ok !== true) return result;
						return { ok: true, value: result.value, warnings: result.warnings ?? [] };
					}
					const needsMarkdown = (typeof input.markdown !== 'string' || input.markdown.trim() === '')
						&& Array.isArray(input.stories) !== true;
					if (needsMarkdown === true) {
						if (typeof input.markdownPath !== 'string' || input.markdownPath.trim() === '') {
							return {
								ok: false,
								error: { code: 'missing_input', message: 'Provide artifactPath/artifact, stories[], markdown, or markdownPath.' }
							};
						}
						input.markdown = await readDocument(ctx, exec, input.markdownPath.trim());
					}
					const result = await store.command('import_stories', input);
					if (result.ok !== true) return result;
					return { ok: true, value: result.value, warnings: result.warnings ?? [] };
				} catch (error) {
					return failureOf(error);
				}
			}
		}
	];
}

/**
 * The harness's directory-picker seam, resolved to its native capability.
 * The product form delegates folder picking to the host OS chooser instead of
 * shipping a file browser; only a `native` seam can open that chooser.
 */
export function nativePickerOf(ctx) {
	try {
		const seam = ctx.get('directoryPicker');
		const capability = typeof seam?.capability === 'function' ? seam.capability() : undefined;
		if (capability?.kind === 'native' && typeof capability.pick === 'function') return capability;
	} catch {
		// The seam is optional: a host without a picker simply cannot pick.
	}
	return undefined;
}

/** JSON response helper for the panel's routes. */
function jsonResponse(value) {
	return Response.json(value, { headers: { 'cache-control': 'no-store' } });
}

/** Host plugin body. */
export function apply(ctx) {
	const file = storeFilePath();
	const store = new StoryBoardStore({ file });
	ctx.logger.info('dsh-story-board store: %s', file);

	// Agent tools. Keep the disposer owned by our own effect so HMR and unload
	// both remove them.
	ctx.inject(['tools'], (scope) => {
		const disposers = toolsOf(scope, store).map((definition) => scope.tools.register(definition));
		scope.effect(() => () => {
			for (const dispose of disposers) dispose();
		}, 'dsh-story-board: tools');
	});

	// Panel data routes on the authenticated connection channel, mirroring the
	// channel skill-gate uses. The UI and the tools share `store`.
	ctx.inject(['connection'], (scope) => {
		const register = (route, handler) => {
			const dispose = scope.connection.fetch.register({
				path: route,
				methods: ['POST'],
				requestBody: 'buffered',
				fetch: handler
			});
			scope.effect(() => () => {
				void dispose();
			}, `dsh-story-board: route ${route}`);
		};

		const readBody = async (request) => {
			try {
				const body = await request.json();
				return body !== null && typeof body === 'object' && Array.isArray(body) !== true ? body : {};
			} catch {
				return {};
			}
		};

		register('/api/story-board/state', async () => {
			try {
				return jsonResponse({ ok: true, value: await store.snapshot() });
			} catch (error) {
				return jsonResponse(failureOf(error));
			}
		});

		register('/api/story-board/pick-directory', async (request) => {
			try {
				const picker = nativePickerOf(ctx);
				if (picker === undefined) {
					return jsonResponse({
						ok: false,
						error: {
							code: 'native_picker_unavailable',
							message: '当前环境没有系统目录选择器，请直接输入本地路径'
						}
					});
				}
				const path = await picker.pick(request.signal);
				return jsonResponse({ ok: true, value: { path: typeof path === 'string' && path !== '' ? path : null } });
			} catch (error) {
				return jsonResponse(failureOf(error));
			}
		});

		register('/api/story-board/compose-import', async (request) => {
			try {
				const body = await readBody(request);
				const path = typeof body.path === 'string' ? body.path.trim() : '';
				if (path === '') {
					return jsonResponse({ ok: false, error: { code: 'bad_request', message: 'path is required' } });
				}
				// Confirm the picked directory really exists before handing the agent a
				// prompt that points at it; a typo in a typed path would otherwise send
				// the model exploring a folder that is not there.
				try {
					const info = await stat(path);
					if (info.isDirectory() !== true) {
						return jsonResponse({ ok: false, error: { code: 'not_a_directory', message: '路径不是一个目录：' + path } });
					}
				} catch {
					return jsonResponse({ ok: false, error: { code: 'path_not_found', message: '路径不存在或不可访问：' + path } });
				}
				const productName = typeof body.productName === 'string' && body.productName.trim() !== ''
					? body.productName.trim()
					: deriveProductName(path);
				const productKey = typeof body.productKey === 'string' && body.productKey.trim() !== ''
					? body.productKey.trim().toUpperCase()
					: deriveProductKey(path);
				const prompt = composeProjectImportPrompt({
					path,
					productName,
					productKey,
					repoUrl: typeof body.repoUrl === 'string' ? body.repoUrl.trim() : '',
					focus: typeof body.focus === 'string' ? body.focus.trim() : '',
					maxStories: body.maxStories,
					language: body.language
				});
				return jsonResponse({ ok: true, value: { prompt, productName, productKey, path } });
			} catch (error) {
				return jsonResponse(failureOf(error));
			}
		});

		register('/api/story-board/import-artifact', async (request) => {
			try {
				const body = await readBody(request);
				const pathLike = typeof body.path === 'string' ? body.path.trim() : '';
				if (pathLike === '') {
					return jsonResponse({ ok: false, error: { code: 'bad_request', message: 'path is required' } });
				}
				const absolute = isAbsolute(pathLike) ? pathLike : resolve(workspaceDirOf(ctx), pathLike);
				let text;
				try {
					text = await readFile(absolute, 'utf8');
				} catch {
					return jsonResponse({ ok: false, error: { code: 'path_not_found', message: '文件不存在或不可读取：' + absolute } });
				}
				let document;
				try {
					document = JSON.parse(text);
				} catch {
					return jsonResponse({ ok: false, error: { code: 'invalid_json', message: '不是合法的 JSON：' + absolute } });
				}
				const result = await store.command('import_artifact', {
					...body,
					path: undefined,
					productName: typeof body.productName === 'string' ? body.productName.trim() : undefined,
					projectName: typeof body.projectName === 'string' ? body.projectName.trim() : undefined,
					document
				});
				if (result.ok !== true) return jsonResponse(result);
				return jsonResponse({ ok: true, value: { ...result.value, path: absolute }, warnings: result.warnings ?? [] });
			} catch (error) {
				return jsonResponse(failureOf(error));
			}
		});

		register('/api/story-board/compose-discovery', async (request) => {
			try {
				const body = await readBody(request);
				const product = typeof body.product === 'string' ? body.product.trim() : '';
				if (product === '') {
					return jsonResponse({ ok: false, error: { code: 'bad_request', message: 'product is required' } });
				}
				const prompt = composeDiscoveryPrompt({
					product,
					url: typeof body.url === 'string' ? body.url.trim() : '',
					focus: typeof body.focus === 'string' ? body.focus.trim() : '',
					outputDir: typeof body.outputDir === 'string' ? body.outputDir.trim() : '',
					language: body.language
				});
				return jsonResponse({ ok: true, value: { prompt, product } });
			} catch (error) {
				return jsonResponse(failureOf(error));
			}
		});

		register('/api/story-board/compose-start', async (request) => {
			try {
				const body = await readBody(request);
				const product = typeof body.product === 'string' ? body.product.trim() : '';
				if (product === '') {
					return jsonResponse({ ok: false, error: { code: 'bad_request', message: 'product is required' } });
				}
				const mode = body.mode === 'product' ? 'product' : 'idea';
				const language = body.language === 'en' ? 'en' : 'zh';
				const idea = typeof body.idea === 'string' ? body.idea.trim() : '';
				if (mode === 'idea' && idea === '') {
					return jsonResponse({ ok: false, error: { code: 'bad_request', message: 'idea is required for idea mode' } });
				}
				const requestedProject = typeof body.projectName === 'string' ? body.projectName.trim() : '';
				const projectName = requestedProject === '' ? startProjectName(product, language) : requestedProject.slice(0, 80);
				const outputDir = startOutputDir(product);
				const prompt = composeStartPrompt({
					mode,
					product,
					projectName,
					outputDir,
					idea,
					audience: typeof body.audience === 'string' ? body.audience.trim() : '',
					scope: typeof body.scope === 'string' ? body.scope.trim() : '',
					url: typeof body.url === 'string' ? body.url.trim() : '',
					focus: typeof body.focus === 'string' ? body.focus.trim() : '',
					startDate: typeof body.startDate === 'string' ? body.startDate.trim() : '',
					endDate: typeof body.endDate === 'string' ? body.endDate.trim() : '',
					existing: body.existing === true,
					language
				});
				return jsonResponse({ ok: true, value: { prompt, productName: product, projectName, outputDir, mode } });
			} catch (error) {
				return jsonResponse(failureOf(error));
			}
		});

		register('/api/story-board/command', async (request) => {
			try {
				const body = await readBody(request);
				const action = typeof body.action === 'string' ? body.action : '';
				if (action === '') {
					return jsonResponse({ ok: false, error: { code: 'bad_request', message: 'action is required' } });
				}
				const result = await store.command(action, body);
				if (result.ok !== true) return jsonResponse(result);
				return jsonResponse({ ok: true, value: result.value, warnings: result.warnings ?? [] });
			} catch (error) {
				return jsonResponse(failureOf(error));
			}
		});
	});
}
