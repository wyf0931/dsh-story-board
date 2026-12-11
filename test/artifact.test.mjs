import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
	detectArtifact,
	parseConnextra,
	planningPlan,
	researchPlan,
	titleFromStatement
} from '../artifact.js';
import {
	StoryBoardStore,
	emptyState,
	mutate,
	normalizeState,
	storyWarnings
} from '../store.js';

const here = dirname(fileURLToPath(import.meta.url));
/** The two real artifacts live beside the plugin checkout in the author's workspace. */
const ARTIFACT_DIR = process.env.DSH_STORY_BOARD_FIXTURES ?? join(here, '..', '..', 'opencode-research');

const clockOf = (() => {
	let tick = 0;
	return () => new Date(Date.UTC(2026, 11, 6, 8, 0, tick++)).toISOString();
})();

async function readArtifact(name) {
	try {
		await access(join(ARTIFACT_DIR, name));
	} catch {
		return null;
	}
	return JSON.parse(await readFile(join(ARTIFACT_DIR, name), 'utf8'));
}

/**
 * Fixtures live in `fixtures.mjs` so the domain tests and the jsdom smoke
 * tests exercise the exact same artifact data path.
 */
import { PLANNING_FIXTURE, RESEARCH_FIXTURE } from './fixtures.mjs';

/* ------------------------------------------------------------------ */
/* Parsing                                                            */
/* ------------------------------------------------------------------ */

test('detectArtifact prefers document_type and falls back to shape', () => {
	assert.equal(detectArtifact(RESEARCH_FIXTURE), 'product-research');
	assert.equal(detectArtifact(PLANNING_FIXTURE), 'agile-planning');
	assert.equal(detectArtifact({ feature_groups: [], product_level_jtbd: {} }), 'product-research');
	assert.equal(detectArtifact({ story_items: [] }), 'agile-planning');
	assert.equal(detectArtifact({ hello: 'world' }), null);
	assert.equal(detectArtifact(null), null);
});

test('parseConnextra reads Chinese, English and unstructured sentences', () => {
	assert.deepEqual(parseConnextra('作为一名独立开发者，我希望按百分比放量发布，以便先小范围验证再全量。'), {
		asA: '独立开发者',
		iWant: '按百分比放量发布',
		soThat: '先小范围验证再全量'
	});
	assert.deepEqual(parseConnextra('作为一个住在郊区的乘客，我想要输入目的地后看到预计到达时间，以便于判断是否能赶上高铁。'), {
		asA: '住在郊区的乘客',
		iWant: '输入目的地后看到预计到达时间',
		soThat: '判断是否能赶上高铁'
	});
	assert.deepEqual(parseConnextra('As a solo developer, I want to ship a 10% rollout, so that I can verify safely.'), {
		asA: 'solo developer',
		iWant: 'ship a 10% rollout',
		soThat: 'I can verify safely'
	});
	assert.deepEqual(parseConnextra('直接给一个可观测的结果'), { asA: '', iWant: '直接给一个可观测的结果', soThat: '' });
	assert.equal(titleFromStatement('作为一名独立开发者，我希望按百分比放量发布，以便先小范围验证。'), '按百分比放量发布');
});

test('researchPlan normalizes the schema drift without inventing facts', () => {
	const plan = researchPlan(RESEARCH_FIXTURE);
	assert.equal(plan.product.name, 'Acme');
	assert.equal(plan.product.currentVersion, 'v1.2.0');
	assert.equal(plan.personas.length, 1);
	assert.equal(plan.features.length, 1);
	assert.equal(plan.stories.length, 1);
	assert.equal(plan.stories[0].ref, 'US-001');
	assert.equal(plan.stories[0].stage, 'discovery');
	assert.equal(plan.stories[0].asA, '独立开发者');
	assert.deepEqual(plan.stories[0].featureRef, 'F-01');
	assert.deepEqual(plan.researchNotes.notInScope, ['pricing']);
});

test('planningPlan keeps the INVEST drift and structured criteria', () => {
	const plan = planningPlan(PLANNING_FIXTURE);
	assert.equal(plan.stories.length, 2);
	assert.equal(plan.stories[0].asA, '独立开发者');
	assert.equal(plan.stories[0].invest.overall.status, 'needs_refinement');
	assert.equal(plan.stories[0].invest.independent.status, 'pass');
	assert.equal(plan.stories[1].reviewStatus, 'approved');
	assert.equal(plan.stories[0].acceptanceCriteria[0].given, '我在发布页');
	assert.equal(plan.impactMap.goal.statement, '让开发者敢发布');
	assert.equal(plan.storyMaps[0].releaseSlices[0].includedStoryRefs.length, 2);
});

/* ------------------------------------------------------------------ */
/* Import                                                             */
/* ------------------------------------------------------------------ */

test('research import creates the product, research and discovery stories once', () => {
	const state = emptyState();
	const first = mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE }, { clock: clockOf });
	assert.equal(first.ok, true);
	assert.equal(first.value.product.name, 'Acme');
	assert.equal(first.value.project.name, 'Acme');
	assert.deepEqual(first.value.created, { personas: 1, features: 1, insights: 1, sources: 1, stories: 1, updated: 0 });
	assert.equal(state.personas[0].ref, 'P-01');
	assert.equal(state.features[0].jtbd.iWantTo, '我想按比例放量，');
	assert.equal(state.sources[0].url, 'https://acme.example/docs');
	assert.equal(state.stories[0].key, 'US-001');
	assert.equal(state.stories[0].stage, 'discovery');
	assert.equal(state.stories[0].status, 'backlog');
	assert.equal(state.stories[0].boardId, null);

	const second = mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE }, { clock: clockOf });
	assert.equal(second.value.created.stories, 0);
	assert.equal(state.personas.length, 1);
	assert.equal(state.stories.length, 1);
});

test('planning import maps the whole chain onto boards and keeps reviews', () => {
	const state = emptyState();
	const result = mutate(state, 'import_artifact', { document: PLANNING_FIXTURE, productName: 'Acme', projectName: 'Acme 规划' }, { clock: clockOf });
	assert.equal(result.ok, true);
	const created = result.value.created;
	assert.equal(created.themes, 1);
	assert.equal(created.epics, 1);
	assert.equal(created.journeys, 1);
	assert.equal(created.storyMaps, 1);
	assert.equal(created.stories, 2);
	assert.equal(created.boards, 1);
	assert.equal(created.missingRefs, 0);

	const project = state.projects[0];
	assert.equal(project.name, 'Acme 规划');
	assert.equal(project.planning.objective, '让发布更安全');
	assert.equal(project.actors[0].ref, 'ACT-01');
	assert.equal(project.impactMap.deliverables[0].ref, 'DEL-01');

	const board = state.boards[0];
	assert.equal(board.kind, 'release');
	assert.equal(board.releaseRef, 'REL-01');
	assert.equal(board.goal, '验证灰度可用');

	const story = state.stories.find((entry) => entry.ref === 'AS-001');
	assert.equal(story.key, 'AS-001');
	assert.equal(story.boardId, board.id);
	assert.equal(story.status, 'todo');
	assert.equal(story.epicRef, 'EP-01');
	assert.equal(story.epic, '安全灰度');
	assert.equal(story.releaseRef, 'REL-01');
	assert.equal(story.taskRef, 'TASK-01');
	assert.deepEqual(story.originRefs, ['US-001']);
	assert.equal(story.review.status, 'needs_review');
	assert.equal(story.acceptanceCriteria[0].given, '我在发布页');
	assert.equal(story.acceptanceCriteria[0].text, 'Given 我在发布页 When 我输入 10% 并确认 Then 只影响 10% 用户');
	assert.equal(story.readiness, 'refined');
	assert.equal(story.invest.overall.status, 'needs_refinement');
	assert.equal(story.conversation.businessRules[0], '比例 0-100');

	const approved = state.stories.find((entry) => entry.ref === 'AS-002');
	assert.equal(approved.review.status, 'approved');
	assert.equal(result.value.pendingReview, 1);
});

test('re-import never resets delivery progress, board assignment or a review decision', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE, productName: 'Acme' }, { clock: clockOf });
	const story = state.stories.find((entry) => entry.ref === 'AS-001');
	mutate(state, 'review_story', { id: story.id, decision: 'approve', reviewer: 'PM' }, { clock: clockOf });
	mutate(state, 'move_story', { id: story.id, status: 'in_progress' }, { clock: clockOf });

	const again = mutate(state, 'import_artifact', { document: PLANNING_FIXTURE, productName: 'Acme' }, { clock: clockOf });
	assert.equal(again.value.created.stories, 0);
	assert.equal(again.value.created.boards, 0);
	const after = state.stories.find((entry) => entry.ref === 'AS-001');
	assert.equal(after.status, 'in_progress');
	assert.equal(after.review.status, 'approved');
	assert.equal(after.review.reviewer, 'PM');
	assert.equal(after.boardId, story.boardId);
	assert.equal(state.stories.length, 2);
	assert.equal(state.boards.length, 1);
});

test('createBoards:false keeps slice stories in the backlog', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE, createBoards: false }, { clock: clockOf });
	assert.equal(state.boards.length, 0);
	for (const story of state.stories) {
		assert.equal(story.status, 'backlog');
		assert.equal(story.boardId, null);
		assert.equal(story.releaseRef, 'REL-01');
	}
});

test('both artifacts land in one project and link discovery US-001 to delivery AS-001', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE }, { clock: clockOf });
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE }, { clock: clockOf });
	// One product gets one default project; the planning import reuses the
	// project the research import created instead of adding a second one.
	assert.equal(state.projects.length, 1);
	const discovery = state.stories.find((entry) => entry.ref === 'US-001');
	const delivery = state.stories.find((entry) => entry.ref === 'AS-001');
	assert.equal(discovery.projectId, delivery.projectId);
	assert.deepEqual(delivery.originRefs, ['US-001']);
	assert.equal(delivery.featureRefs[0], 'F-01');
});

test('an artifact import reuses the product project instead of creating a second one', () => {
	const state = emptyState();
	const product = mutate(state, 'create_product', { name: 'sellersprite' }, { clock: clockOf }).value.product;
	// Deliberately not named after the product: the fallback must reuse it anyway.
	const project = mutate(state, 'create_project', { productId: product.id, name: '第一期' }, { clock: clockOf }).value.project;
	const result = mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE, productName: 'sellersprite' }, { clock: clockOf });
	assert.equal(result.ok, true);
	assert.equal(result.value.project.id, project.id);
	assert.equal(state.projects.length, 1);
	assert.equal(state.stories.length, 1);
	assert.equal(state.stories[0].projectId, project.id);
});

test('re-importing research into another project moves discovery stories instead of duplicating', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE, productName: 'Acme' }, { clock: clockOf });
	const first = state.stories.find((entry) => entry.ref === 'US-001');
	const project = mutate(state, 'create_project', { productId: state.products[0].id, name: 'Acme 规划' }, { clock: clockOf }).value.project;
	const result = mutate(state, 'import_artifact', {
		document: RESEARCH_FIXTURE,
		productName: 'Acme',
		projectName: 'Acme 规划'
	}, { clock: clockOf });
	assert.equal(result.value.created.stories, 0);
	assert.equal(state.projects.length, 2);
	const moved = state.stories.filter((entry) => entry.ref === 'US-001');
	assert.equal(moved.length, 1);
	assert.equal(moved[0].id, first.id);
	assert.equal(moved[0].projectId, project.id);
});

/* ------------------------------------------------------------------ */
/* Review and DoR                                                     */
/* ------------------------------------------------------------------ */

test('review decisions move the workflow and raise the readiness floor', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE }, { clock: clockOf });
	const story = state.stories.find((entry) => entry.ref === 'AS-001');
	assert.equal(story.readiness, 'refined');

	const approved = mutate(state, 'review_story', { id: story.id, decision: 'approve', reviewer: 'PM', note: 'ok' }, { clock: clockOf });
	assert.equal(approved.value.story.review.status, 'approved');
	assert.equal(approved.value.story.review.reviewer, 'PM');

	const returned = mutate(state, 'review_story', { key: 'AS-001', decision: 'request_changes', note: 'AC 不够' }, { clock: clockOf });
	assert.equal(returned.value.story.review.status, 'changes_requested');
	assert.equal(returned.value.story.review.note, 'AC 不够');

	const reset = mutate(state, 'review_story', { ref: 'AS-001', decision: 'reset' }, { clock: clockOf });
	assert.equal(reset.value.story.review.status, 'needs_review');
	assert.throws(() => mutate(state, 'review_story', { id: story.id, decision: 'maybe' }, { clock: clockOf }));
});

test('an unapproved story committed to a board raises a Definition-of-Ready warning', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE, productName: 'Acme' }, { clock: clockOf });
	const story = state.stories.find((entry) => entry.ref === 'AS-001');
	const moved = mutate(state, 'move_story', { id: story.id, status: 'in_progress' }, { clock: clockOf });
	const codes = moved.warnings.map((warning) => warning.code);
	assert.equal(codes.includes('not_approved'), true);

	mutate(state, 'review_story', { id: story.id, decision: 'approve' }, { clock: clockOf });
	const warnings = storyWarnings(state, story);
	assert.equal(warnings.some((warning) => warning.code === 'not_approved'), false);
});

test('a story without acceptance criteria raises missing_ac', () => {
	const state = emptyState();
	const product = mutate(state, 'create_product', { name: 'P' }, { clock: clockOf }).value.product;
	const project = mutate(state, 'create_project', { productId: product.id, name: 'J' }, { clock: clockOf }).value.project;
	const board = mutate(state, 'create_board', { projectId: project.id, name: 'B' }, { clock: clockOf }).value.board;
	const story = mutate(state, 'create_story', { projectId: project.id, boardId: board.id, title: 'S', status: 'todo' }, { clock: clockOf }).value.story;
	const warnings = storyWarnings(state, story);
	assert.equal(warnings.some((warning) => warning.code === 'missing_ac'), true);
	assert.equal(warnings.some((warning) => warning.code === 'not_approved'), true);
});

/* ------------------------------------------------------------------ */
/* Query views                                                        */
/* ------------------------------------------------------------------ */

test('query exposes research, planning, story map and the review queue', async () => {
	const dir = await import('node:fs/promises').then(({ mkdtemp }) => mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'sb-')));
	const file = join(dir, 'store.json');
	try {
		const store = new StoryBoardStore({ file, clock: clockOf });
		const imported = await store.command('import_artifact', { document: RESEARCH_FIXTURE });
		assert.equal(imported.ok, true);
		await store.command('import_artifact', { document: PLANNING_FIXTURE });

		const research = await store.query('research', {});
		assert.equal(research.product.name, 'Acme');
		assert.equal(research.personas[0].ref, 'P-01');
		assert.equal(research.features[0].stories.length, 1);
		assert.equal(research.stats.features, 1);

		const planning = await store.query('planning', {});
		assert.equal(planning.project.name, 'Acme');
		assert.equal(planning.epics[0].stories.length, 2);
		assert.equal(planning.themes[0].epics[0], 'EP-01');
		assert.equal(planning.impactMap.deliverables[0].storyRefs[0], 'AS-001');

		const map = await store.query('storymap', {});
		assert.equal(map.columns.length, 1);
		assert.equal(map.columns[0].tasks.length, 2);
		assert.equal(map.rows.length, 1);
		const taskOne = map.rows[0].cells.find((cell) => cell.taskRef === 'TASK-01');
		assert.equal(taskOne.stories[0].ref, 'AS-001');
		assert.equal(map.walkingSkeleton.releaseSliceRef, 'REL-01');

		const review = await store.query('review', { status: 'pending' });
		assert.equal(review.items.some((item) => item.ref === 'AS-001'), true);
		assert.equal(review.items.some((item) => item.ref === 'AS-002'), false);
		assert.equal(review.items.some((item) => item.kind === 'epic'), true);

		const stories = await store.query('stories', {});
		assert.equal(stories.items.every((item) => item.ref === '' || item.ref.startsWith('AS-')), true);
		const everything = await store.query('stories', { stage: 'all' });
		assert.equal(everything.items.length, 3);
	} finally {
		const { rm } = await import('node:fs/promises');
		await rm(dir, { recursive: true, force: true });
	}
});

/* ------------------------------------------------------------------ */
/* Real artifacts (skipped when the research directory is not present) */
/* ------------------------------------------------------------------ */

test('imports the real OpenCode research and planning artifacts', async (t) => {
	const research = await readArtifact('product-research.json');
	const planning = await readArtifact('agile-planning.json');
	if (research === null || planning === null) {
		t.skip('opencode-research artifacts are not available in this checkout');
		return;
	}
	const state = emptyState();
	const first = mutate(state, 'import_artifact', { document: research, productName: 'OpenCode', projectName: 'OpenCode 发现' }, { clock: clockOf });
	assert.equal(first.ok, true);
	assert.equal(first.value.created.personas, research.personas.length);
	assert.equal(first.value.created.features, research.feature_groups.length);
	assert.equal(first.value.created.sources, research.sources.length);
	assert.equal(first.value.created.insights, research.cross_feature_product_insights.length);

	const second = mutate(state, 'import_artifact', { document: planning, projectName: 'OpenCode 规划' }, { clock: clockOf });
	assert.equal(second.ok, true);
	assert.equal(second.value.created.themes, planning.themes.length);
	assert.equal(second.value.created.epics, planning.epics.length);
	assert.equal(second.value.created.journeys, planning.user_journeys.length);
	assert.equal(second.value.created.storyMaps, planning.story_maps.length);
	assert.equal(second.value.created.stories, planning.story_items.length);
	assert.equal(second.value.created.boards, planning.story_maps.flatMap((map) => map.release_slices).length);
	assert.equal(second.value.created.missingRefs, 0);

	// Every refined story keeps its 3C conversation, INVEST verdict and criteria.
	const refined = state.stories.filter((story) => story.stage === 'delivery');
	assert.equal(refined.length, planning.story_items.length);
	for (const story of refined) {
		const source = planning.story_items.find((item) => item.id === story.ref);
		assert.notEqual(source, undefined, `missing ${story.ref}`);
		assert.equal(story.acceptanceCriteria.length, source.confirmation.acceptance_criteria.length);
		assert.equal(story.readiness, source.readiness_state);
		assert.deepEqual(story.originRefs, source.origin_story_ids);
		assert.equal(['ready', 'needs_refinement', 'blocked', 'not_assessed'].includes(story.invest.overall.status), true);
	}

	// Re-import is a no-op on identity.
	const before = { stories: state.stories.length, boards: state.boards.length, epics: state.epics.length };
	mutate(state, 'import_artifact', { document: planning, projectName: 'OpenCode 规划' }, { clock: clockOf });
	mutate(state, 'import_artifact', { document: research, productName: 'OpenCode', projectName: 'OpenCode 发现' }, { clock: clockOf });
	assert.equal(state.stories.length, before.stories);
	assert.equal(state.boards.length, before.boards);
	assert.equal(state.epics.length, before.epics);
});

/* ------------------------------------------------------------------ */
/* Migration                                                          */
/* ------------------------------------------------------------------ */

test('a schema v1 document is upgraded without losing stories', () => {
	const state = normalizeState({
		schemaVersion: 1,
		products: [{ id: 'prd_1', key: 'DIDI', name: '滴滴' }],
		projects: [{ id: 'prj_1', productId: 'prd_1', name: '赶车' }],
		boards: [{ id: 'brd_1', projectId: 'prj_1', name: '迭代 1' }],
		stories: [{ id: 'us_1', projectId: 'prj_1', boardId: 'brd_1', key: 'US-01', title: '预估', status: 'todo', priority: 'P1' }]
	});
	assert.equal(state.schemaVersion, 2);
	assert.equal(state.stories[0].stage, 'delivery');
	assert.equal(state.stories[0].ref, '');
	assert.equal(state.stories[0].review.status, 'needs_review');
	assert.deepEqual(state.stories[0].featureRefs, []);
	assert.equal(state.products[0].positioning, '');
	assert.deepEqual(state.projects[0].actors, []);
	assert.equal(state.projects[0].planning.objective, '');
	assert.deepEqual(state.personas, []);
});

/* ------------------------------------------------------------------ */
/* Cascade integrity                                                  */
/* ------------------------------------------------------------------ */

test('deleting a product removes its research rows and its projects\' planning rows', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE }, { clock: clockOf });
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE }, { clock: clockOf });
	assert.equal(state.personas.length, 1);
	assert.equal(state.features.length, 1);
	assert.equal(state.epics.length, 1);

	const product = state.products[0];
	const result = mutate(state, 'delete_product', { id: product.id, cascade: true }, { clock: clockOf });
	assert.equal(result.ok, true);
	assert.equal(result.value.deleted.personas, 1);
	assert.equal(result.value.deleted.features, 1);
	assert.equal(result.value.deleted.sources, 1);
	assert.equal(result.value.deleted.insights, 1);
	assert.equal(result.value.deleted.themes, 1);
	assert.equal(result.value.deleted.epics, 1);
	assert.equal(result.value.deleted.journeys, 1);
	assert.equal(result.value.deleted.storyMaps, 1);

	// Nothing survives except the (now empty) activity feed.
	assert.deepEqual(state.personas, []);
	assert.deepEqual(state.features, []);
	assert.deepEqual(state.sources, []);
	assert.deepEqual(state.insights, []);
	assert.deepEqual(state.themes, []);
	assert.deepEqual(state.epics, []);
	assert.deepEqual(state.journeys, []);
	assert.deepEqual(state.storyMaps, []);
	assert.deepEqual(state.projects, []);
	assert.deepEqual(state.stories, []);
	assert.equal(state.products.length, 0);
});

test('deleting a project removes its planning rows but keeps the product research', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE }, { clock: clockOf });
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE }, { clock: clockOf });
	const project = state.projects.find((entry) => entry.epics > 0 || state.epics.some((epic) => epic.projectId === entry.id));
	const result = mutate(state, 'delete_project', { id: project.id }, { clock: clockOf });
	assert.equal(result.ok, true);
	assert.equal(result.value.deleted.epics, 1);
	assert.equal(result.value.deleted.themes, 1);
	assert.deepEqual(state.epics, []);
	assert.deepEqual(state.themes, []);
	// Research belongs to the product, not the project: it stays.
	assert.equal(state.personas.length, 1);
	assert.equal(state.features.length, 1);
});

test('purge_orphans removes unreachable rows and reports what it removed', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE }, { clock: clockOf });
	// Simulate the pre-fix state: drop the project without cleaning up after it.
	state.projects = [];
	const result = mutate(state, 'purge_orphans', {}, { clock: clockOf });
	assert.equal(result.ok, true);
	assert.equal(result.value.total > 0, true);
	assert.equal(result.value.purged.themes, 1);
	assert.equal(result.value.purged.epics, 1);
	assert.equal(result.value.purged.journeys, 1);
	assert.equal(result.value.purged.storyMaps, 1);
	assert.deepEqual(state.themes, []);
	assert.deepEqual(state.epics, []);

	// A clean document is a no-op.
	const again = mutate(state, 'purge_orphans', {}, { clock: clockOf });
	assert.equal(again.value.total, 0);
	assert.equal(again.changed, false);
});

test('reset_store clears every collection, research and planning included', () => {
	const state = emptyState();
	mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE }, { clock: clockOf });
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE }, { clock: clockOf });
	mutate(state, 'reset_store', { seedDemo: false }, { clock: clockOf });
	for (const key of ['products', 'personas', 'sources', 'features', 'insights', 'projects', 'journeys', 'storyMaps', 'themes', 'epics', 'boards', 'stories', 'activity']) {
		assert.deepEqual(state[key], [], `${key} is empty after reset`);
	}
});
