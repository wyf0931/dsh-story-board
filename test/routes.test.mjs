/**
 * Host route tests: build the plugin's real `apply(ctx)` against a fake Cordis
 * context, capture the /api handlers it registers, and call them with real
 * Requests. This covers the layer the jsdom smoke test cannot reach — body
 * parsing, path resolution, JSON failure modes, and the compose routes.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { apply } from '../index.js';
import { PLANNING_FIXTURE, RESEARCH_FIXTURE } from './fixtures.mjs';

/**
 * Compose the plugin with a fake context and return the captured routes plus a
 * caller. The store lives in its own temp file so tests never touch ~/.dsh.
 */
function harness() {
	const routes = new Map();
	const disposers = [];
	let tools = [];
	const ctx = {
		logger: { info() {}, warn() {}, error() {} },
		get() {
			return undefined;
		},
		effect(fn) {
			const dispose = fn();
			if (typeof dispose === 'function') disposers.push(dispose);
			return dispose;
		},
		inject(names, callback) {
			if (names.includes('tools') === true) {
				callback({
					get: ctx.get,
					tools: {
						register(definition) {
							tools.push(definition);
							return () => undefined;
						}
					},
					effect: ctx.effect
				});
			}
			if (names.includes('connection') === true) {
				callback({
					get: ctx.get,
					connection: {
						fetch: {
							register(spec) {
								routes.set(spec.path, spec.fetch);
								return () => Promise.resolve();
							}
						}
					},
					effect: ctx.effect
				});
			}
		}
	};
	apply(ctx);
	return {
		tools,
		disposers,
		/** Call one captured route with a JSON body and return the parsed response. */
		async call(path, body = {}, rawBody) {
			const handler = routes.get(path);
			if (handler === undefined) throw new Error(`route not registered: ${path}`);
			const request = new Request(`http://127.0.0.1${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: rawBody ?? JSON.stringify(body)
			});
			const response = await handler(request);
			return await response.json();
		}
	};
}

test('the plugin registers three agent tools and six routes', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		const h = harness();
		assert.deepEqual(h.tools.map((tool) => tool.name), ['story_board_query', 'story_board_apply', 'story_board_import']);
		const toolNames = h.tools.map((tool) => tool.name);
		assert.equal(toolNames.length, 3);
		// Every tool must declare a description, a JSON schema and a renderer.
		for (const tool of h.tools) {
			assert.equal(typeof tool.description, 'string');
			assert.ok(tool.description.length > 200, `${tool.name} has a substantive description`);
			assert.equal(tool.parameters.type, 'object');
			assert.equal(typeof tool.output.render, 'function');
			assert.equal(typeof tool.execute, 'function');
		}
		assert.equal(h.disposers.length > 0, true, 'tools and routes clean up through ctx.effect');
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});

test('import-artifact route reads a real planning artifact off disk', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	const artifactPath = join(dir, 'agile-planning.json');
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		await writeFile(artifactPath, JSON.stringify(PLANNING_FIXTURE), 'utf8');
		const h = harness();
		const result = await h.call('/api/story-board/import-artifact', {
			path: artifactPath,
			productName: 'Acme',
			projectName: 'Acme 规划'
		});
		assert.equal(result.ok, true);
		assert.equal(result.value.path, artifactPath);
		assert.equal(result.value.kind, 'agile-planning');
		assert.equal(result.value.created.stories, 2);
		assert.equal(result.value.created.boards, 1);
		assert.equal(result.value.pendingReview, 1);

		// Re-importing the same file with the same target must not duplicate
		// anything (a different projectName would create a different project).
		const again = await h.call('/api/story-board/import-artifact', {
			path: artifactPath,
			productName: 'Acme',
			projectName: 'Acme 规划'
		});
		assert.equal(again.value.created.stories, 0);
		assert.equal(again.value.created.boards, 0);
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});

test('quickstart skeleton is reused by the planning import instead of duplicated', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	const artifactPath = join(dir, 'agile-planning.json');
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		// What the panel's quickstart does before handing the prompt to the agent.
		const h = harness();
		const product = await h.call('/api/story-board/command', {
			action: 'create_product',
			name: 'Acme',
			description: '帮团队规划第一版'
		});
		const productId = product.value.product.id;
		const project = await h.call('/api/story-board/command', {
			action: 'create_project',
			productId,
			name: 'Acme 产品规划',
			objective: '让第一版可评审',
			startDate: '2026-12-12',
			endDate: '2027-01-09'
		});
		assert.equal(project.ok, true);

		// The prompt pins productName/projectName; the import must land in that
		// exact skeleton, keep its dates, and never add a second project.
		await writeFile(artifactPath, JSON.stringify(PLANNING_FIXTURE), 'utf8');
		const imported = await h.call('/api/story-board/import-artifact', {
			path: artifactPath,
			productName: 'Acme',
			projectName: 'Acme 产品规划'
		});
		assert.equal(imported.ok, true);
		assert.equal(imported.value.created.stories, 2);

		const state = (await h.call('/api/story-board/state', {})).value;
		assert.equal(state.products.length, 1);
		assert.equal(state.projects.length, 1);
		assert.equal(state.projects[0].name, 'Acme 产品规划');
		assert.equal(state.projects[0].startDate, '2026-12-12');
		assert.equal(state.projects[0].endDate, '2027-01-09');
		assert.notEqual(state.projects[0].impactMap, null);

		const again = await h.call('/api/story-board/import-artifact', {
			path: artifactPath,
			productName: 'Acme',
			projectName: 'Acme 产品规划'
		});
		assert.equal(again.value.created.stories, 0);
		const after = (await h.call('/api/story-board/state', {})).value;
		assert.equal(after.projects.length, 1);
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});

test('import-artifact route reports missing path, missing file and bad JSON', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		const h = harness();
		const missing = await h.call('/api/story-board/import-artifact', {});
		assert.equal(missing.ok, false);
		assert.equal(missing.error.code, 'bad_request');

		const absent = await h.call('/api/story-board/import-artifact', { path: join(dir, 'nope.json') });
		assert.equal(absent.ok, false);
		assert.equal(absent.error.code, 'path_not_found');

		const brokenPath = join(dir, 'broken.json');
		await writeFile(brokenPath, '{ not json', 'utf8');
		const broken = await h.call('/api/story-board/import-artifact', { path: brokenPath });
		assert.equal(broken.ok, false);
		assert.equal(broken.error.code, 'invalid_json');

		// Valid JSON that is not one of the two artifacts is refused with a
		// message the caller can act on, not a stack trace.
		const wrongPath = join(dir, 'wrong.json');
		await writeFile(wrongPath, JSON.stringify({ hello: 'world' }), 'utf8');
		const wrong = await h.call('/api/story-board/import-artifact', { path: wrongPath });
		assert.equal(wrong.ok, false);
		assert.match(wrong.error.message, /product-research|agile-planning/);
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});

test('compose-discovery route returns a closed-loop prompt in both languages', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		const h = harness();
		const zh = await h.call('/api/story-board/compose-discovery', { product: 'OpenCode', url: 'https://opencode.ai', focus: '定价' });
		assert.equal(zh.ok, true);
		assert.equal(zh.value.product, 'OpenCode');
		assert.match(zh.value.prompt, /product-discovery-toolkit/);
		assert.match(zh.value.prompt, /product-research\.json/);
		assert.match(zh.value.prompt, /agile-planning\.json/);
		assert.match(zh.value.prompt, /story_board_import/);
		assert.match(zh.value.prompt, /OpenCode/);
		assert.match(zh.value.prompt, /https:\/\/opencode\.ai/);
		assert.match(zh.value.prompt, /定价/);
		// The human stays in the reviewer's seat: the prompt must forbid the model
		// from bulk-approving stories on the user's behalf.
		assert.match(zh.value.prompt, /不要替我批量通过评审/);

		const en = await h.call('/api/story-board/compose-discovery', { product: 'OpenCode', language: 'en' });
		assert.match(en.value.prompt, /human review/i);
		assert.match(en.value.prompt, /Do not bulk-approve/);

		const empty = await h.call('/api/story-board/compose-discovery', {});
		assert.equal(empty.ok, false);
		assert.equal(empty.error.code, 'bad_request');
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});

test('command route applies a review decision and rejects an unknown action', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	const artifactPath = join(dir, 'agile-planning.json');
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		await writeFile(artifactPath, JSON.stringify(PLANNING_FIXTURE), 'utf8');
		const h = harness();
		await h.call('/api/story-board/import-artifact', { path: artifactPath, productName: 'Acme' });

		const state = await h.call('/api/story-board/state');
		assert.equal(state.ok, true);
		assert.equal(state.value.meta.schemaVersion, 2);
		const story = state.value.stories.find((entry) => entry.ref === 'AS-001');
		assert.equal(story.review.status, 'needs_review');

		const approved = await h.call('/api/story-board/command', { action: 'review_story', id: story.id, decision: 'approve', reviewer: 'PM' });
		assert.equal(approved.ok, true);
		assert.equal(approved.value.story.review.status, 'approved');
		assert.equal(approved.value.story.review.reviewer, 'PM');

		const unknown = await h.call('/api/story-board/command', { action: 'explode' });
		assert.equal(unknown.ok, false);
		assert.match(unknown.error.message, /未知 action/);

		const noAction = await h.call('/api/story-board/command', {});
		assert.equal(noAction.ok, false);
		assert.equal(noAction.error.code, 'bad_request');
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});

test('the import tool accepts an artifactPath and rejects an empty import', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	const artifactPath = join(dir, 'product-research.json');
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		const h = harness();
		const tool = h.tools.find((entry) => entry.name === 'story_board_import');
		const empty = await tool.execute({}, {});
		assert.equal(empty.ok, false);
		assert.equal(empty.error.code, 'missing_input');

		await writeFile(artifactPath, JSON.stringify(RESEARCH_FIXTURE), 'utf8');
		const result = await tool.execute({ artifactPath, productName: 'Acme' }, {});
		assert.equal(result.ok, true);
		assert.equal(result.value.kind, 'product-research');
		assert.equal(result.value.created.features, 1);
		assert.equal(result.value.created.stories, 1);
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});


test('the compose-start route validates its input and pins the project name', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		const h = harness();
		const blank = await h.call('/api/story-board/compose-start', { product: '   ' });
		assert.equal(blank.ok, false);
		assert.equal(blank.error.code, 'bad_request');

		const noIdea = await h.call('/api/story-board/compose-start', { mode: 'idea', product: 'Acme' });
		assert.equal(noIdea.ok, false);

		const idea = await h.call('/api/story-board/compose-start', {
			mode: 'idea',
			product: '郊区助手',
			idea: '帮通勤者判断出门时间'
		});
		assert.equal(idea.ok, true);
		assert.equal(idea.value.projectName, '郊区助手 产品规划');
		assert.match(idea.value.prompt, /郊区助手 产品规划/);
		assert.match(idea.value.outputDir, /^discovery\//);

		const custom = await h.call('/api/story-board/compose-start', {
			mode: 'product',
			product: 'OpenCode',
			url: 'https://opencode.ai',
			projectName: 'Q1 计划'
		});
		assert.equal(custom.ok, true);
		assert.equal(custom.value.projectName, 'Q1 计划');
		assert.match(custom.value.prompt, /Q1 计划/);
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});


test('research import reuses the product project when projectName is omitted', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'dsh-sb-routes-'));
	const artifactPath = join(dir, 'product-research.json');
	process.env.DSH_STORY_BOARD_STORE = join(dir, 'store.json');
	try {
		const h = harness();
		const product = (await h.call('/api/story-board/command', { action: 'create_product', name: 'sellersprite' })).value.product;
		const project = (await h.call('/api/story-board/command', {
			action: 'create_project',
			productId: product.id,
			name: '第一期'
		})).value.project;
		await writeFile(artifactPath, JSON.stringify(RESEARCH_FIXTURE), 'utf8');
		const imported = await h.call('/api/story-board/import-artifact', {
			path: artifactPath,
			productName: 'sellersprite'
		});
		assert.equal(imported.ok, true);
		assert.equal(imported.value.project.id, project.id);
		const state = (await h.call('/api/story-board/state', {})).value;
		assert.equal(state.projects.length, 1);
		assert.equal(state.stories.filter((story) => story.stage === 'discovery').length, 1);
		assert.equal(state.stories[0].projectId, project.id);
	} finally {
		delete process.env.DSH_STORY_BOARD_STORE;
		await rm(dir, { recursive: true, force: true });
	}
});
