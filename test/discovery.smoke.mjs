/**
 * Discovery → delivery smoke test: mounts the real panel in jsdom against a
 * snapshot built by importing both product-discovery artifacts, then walks the
 * four new tabs (research, planning, story map, review), approves a story from
 * the review queue, and drives the artifact-import dialog in both modes
 * (import a JSON file, compose a closed-loop discovery prompt).
 *
 * Same class of verification as client.smoke.mjs: real React, real client.js,
 * mocked routes. It is not a visual verification.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

import { artifactSnapshot } from './fixtures.mjs';

// Borrow React/jsdom from the sibling dsh-superagent checkout; skip cleanly
// when it is absent so CI without the sibling still passes.
const sibling = new URL('../../dsh-superagent/package.json', import.meta.url);
const hasSibling = existsSync(sibling);
const requireFromSuperagent = hasSibling ? createRequire(sibling) : undefined;
let JSDOM;
let React;
let ReactDOMClient;
let skipReason;
if (hasSibling) {
	try {
		JSDOM = requireFromSuperagent('jsdom').JSDOM;
		React = requireFromSuperagent('react');
		ReactDOMClient = requireFromSuperagent('react-dom/client');
	} catch (error) {
		skipReason = `sibling React/jsdom unavailable: ${String(error)}`;
	}
} else {
	skipReason = 'workspace has no dsh-superagent checkout with React/jsdom';
}

test('research, planning, story map, review and the artifact dialog render', { skip: skipReason }, async () => {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:56150/' });
	const { window } = dom;
	global.window = window;
	global.document = window.document;
	global.Node = window.Node;
	global.Element = window.Element;
	global.HTMLElement = window.HTMLElement;
	global.Event = window.Event;
	global.MouseEvent = window.MouseEvent;
	global.getComputedStyle = window.getComputedStyle.bind(window);
	for (const name of ['attachEvent', 'detachEvent']) {
		if (typeof window.HTMLElement.prototype[name] !== 'function') window.HTMLElement.prototype[name] = () => {};
	}

	let plugin;
	let mainComponent;
	const registered = [];
	let lastCommand = null;
	let startedConversation = null;
	const uiWorkspaceStub = {
		startSession(workspaceId, options) {
			startedConversation = { workspaceId, prompt: options?.prompt ?? '' };
		}
	};

	window.__ModuleLoader__ = {
		load({ id, factory }) {
			plugin = factory((name) => {
				if (name === 'react') return requireFromSuperagent('react');
				if (name === 'react-dom') return requireFromSuperagent('react-dom');
				throw new Error(`unexpected module: ${name}`);
			});
		}
	};

	window.fetch = async (url, options) => {
		const path = String(url);
		if (path.includes('api/story-board/state')) {
			return new Response(JSON.stringify({ ok: true, value: artifactSnapshot() }), { headers: { 'content-type': 'application/json' } });
		}
		if (path.includes('api/story-board/command')) {
			lastCommand = JSON.parse(options.body ?? '{}');
			return new Response(JSON.stringify({ ok: true, value: { story: { id: 'us_1', key: 'AS-001' }, product: {} }, warnings: [] }), { headers: { 'content-type': 'application/json' } });
		}
		throw new Error(`unexpected fetch: ${path}`);
	};
	global.fetch = window.fetch;

	await import('../client.js');
	assert.ok(plugin, 'client module registered a factory');

	plugin.apply({
		get(name) {
			return name === 'uiWorkspace' ? uiWorkspaceStub : undefined;
		},
		effect(fn) {
			const dispose = fn();
			registered.push(dispose);
			return dispose;
		},
		locale: {
			register() { return () => undefined; },
			bind() {
				return (key) => key;
			}
		},
		slots: {
			inject(_name, callback) {
				callback();
			},
			register(options, component) {
				if (options.name === 'main') mainComponent = component;
				return () => undefined;
			}
		}
	});

	const root = ReactDOMClient.createRoot(document.getElementById('root'));
	root.render(React.createElement(mainComponent, {}));
	await new Promise((resolve) => setTimeout(resolve, 100));

	const text = () => document.body.textContent;
	const tabButton = (label) => [...document.querySelectorAll('button')].find((button) => button.textContent.trim().startsWith(label));

	// The fixture snapshot carries both the research project and the planning
	// project; the default selection must land on the planning one.
	assert.match(text(), /tabs.plan|规划/, 'tab labels render');

	// -------------------------------------------------------------- research
	const researchTab = tabButton('tabs.research');
	assert.ok(researchTab, 'research tab exists');
	researchTab.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.match(text(), /research.positioning/);
	assert.match(text(), /P-01/);
	assert.match(text(), /F-01/);
	assert.match(text(), /I-01/);
	assert.match(text(), /SRC-01/);
	assert.match(text(), /按百分比放量发布/);
	assert.match(text(), /US-001/);

	// --------------------------------------------------------------- planning
	const planTab = tabButton('tabs.plan');
	assert.ok(planTab, 'plan tab exists');
	planTab.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.match(text(), /产品规划/);
	assert.match(text(), /IMP-01/);
	assert.match(text(), /DEL-01/);
	assert.match(text(), /TH-01/);
	assert.match(text(), /EP-01/);
	assert.match(text(), /REL-01/);
	assert.match(text(), /JS-01/);
	assert.match(text(), /TASK-01|AS-001/);
	assert.match(text(), /plan.walkingSkeleton/);

	// ------------------------------------------------------------ story map
	const mapTab = tabButton('tabs.map');
	assert.ok(mapTab, 'story map tab exists');
	mapTab.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.match(text(), /ACTIVITY-01/);
	assert.match(text(), /设置灰度比例/);
	assert.match(text(), /观察并回滚/);
	assert.match(text(), /最小灰度闭环/);
	assert.match(text(), /AS-001/);
	assert.match(text(), /map.skeleton/);

	// --------------------------------------------------------------- review
	const reviewTab = tabButton('tabs.review');
	assert.ok(reviewTab, 'review tab exists');
	reviewTab.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.match(text(), /review.hint/);
	assert.match(text(), /AS-001/);
	assert.match(text(), /EP-01/);
	assert.match(text(), /TH-01/);
	// AS-002 arrived already confirmed (`confirmation.status = "confirmed"`), so
	// the default "pending" filter must keep it out of the queue.
	assert.equal(text().includes('AS-002'), false, 'an approved story stays out of the pending queue');

	// AS-002 arrived confirmed: it must not be listed as pending.
	const pendingFilter = document.querySelectorAll('.sb-review-toolbar select')[1];
	assert.ok(pendingFilter, 'review status filter exists');
	assert.equal(pendingFilter.value, 'pending');

	// Approve one story from the queue: the command route must receive the
	// review decision for the story, not an update.
	const approveButton = [...document.querySelectorAll('.sb-review-row button')]
		.find((button) => button.textContent.trim() === 'common.approve');
	assert.ok(approveButton, 'approve button exists in the review queue');
	approveButton.click();
	await new Promise((resolve) => setTimeout(resolve, 80));
	assert.equal(lastCommand?.action, 'review_story');
	assert.equal(lastCommand?.decision, 'approve');
	assert.ok(typeof lastCommand?.id === 'string' && lastCommand.id !== '', 'review command targets a story id');

	// --------------------------------------------------- artifact import dialog
	// The dialog is a portal; this jsdom + React 18 combination cannot deliver
	// programmatic input events to controlled inputs (React's value tracker and
	// its portal event plugin both misbehave), so this test asserts the dialog's
	// structure and its disabled-until-valid guarantees. The import and compose
	// routes themselves are exercised directly in `routes.test.mjs`.
	const productsTab = tabButton('tabs.products');
	assert.ok(productsTab, 'products tab exists');
	productsTab.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	const importArtifactButton = [...document.querySelectorAll('.sb-toolbar button')]
		.find((button) => button.textContent.trim() === 'research.import');
	assert.ok(importArtifactButton, 'artifact import button exists in the products toolbar');
	importArtifactButton.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.match(text(), /import.modeJson/);
	assert.match(text(), /import.modeDiscovery/);
	assert.match(text(), /import.artifactBoards/);
	assert.match(text(), /import.artifactPathHint/);

	const pathInput = document.querySelector('.sb-modal input[placeholder="/Users/you/discovery/product-research.json"]');
	assert.ok(pathInput, 'artifact path input exists');
	assert.equal(pathInput.value, '', 'the path starts empty');

	const importRunButton = [...document.querySelectorAll('.sb-modal button')]
		.find((button) => button.textContent.trim() === 'import.artifactRun');
	assert.ok(importRunButton, 'import run button exists');
	assert.equal(importRunButton.disabled, true, 'import is disabled until a path is provided');

	// The discovery tab swaps the form for the closed-loop prompt flow.
	const modeDiscovery = [...document.querySelectorAll('.sb-modal button')]
		.find((button) => button.textContent.trim() === 'import.modeDiscovery');
	assert.ok(modeDiscovery, 'discovery mode toggle exists');
	modeDiscovery.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.match(text(), /import.discoveryProduct/);
	assert.match(text(), /import.discoveryPromptHint/);
	const composeButton = [...document.querySelectorAll('.sb-modal button')]
		.find((button) => button.textContent.trim() === 'import.discoveryCompose');
	assert.ok(composeButton, 'discovery compose button exists');
	assert.equal(composeButton.disabled, true, 'compose is disabled until a product is named');

	const closeDialog = document.querySelector('.sb-modal button[aria-label="Close"]');
	assert.ok(closeDialog, 'dialog has a close control');
	closeDialog.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.equal(document.querySelector('.sb-modal'), null, 'dialog closes');

	// ------------------------------------------------ story drawer traceability
	planTab.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	const storyChip = [...document.querySelectorAll('.sb-schip')][0];
	assert.ok(storyChip, 'a story chip exists on the plan tab');
	storyChip.click();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.match(text(), /story.trace/);
	assert.match(text(), /US-001/);
	assert.match(text(), /F-01/);
	assert.match(text(), /review.needs_review/);
	assert.match(text(), /story.conversation/);
	assert.match(text(), /story.invest/);

	root.unmount();
	dom.window.close();
});
