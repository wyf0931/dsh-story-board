import assert from 'node:assert/strict';
import test from 'node:test';

import {
	composeDiscoveryPrompt,
	composeProjectImportPrompt,
	composeStartPrompt,
	deriveProductKey,
	deriveProductName,
	startOutputDir,
	startProjectName
} from '../prompt.js';

test('deriveProductKey and deriveProductName read a folder name from a path', () => {
	assert.equal(deriveProductKey('/Users/you/code/dsh-story-board'), 'DSHSTORYBOARD');
	assert.equal(deriveProductKey('/Users/you/code/My App/'), 'MYAPP');
	assert.equal(deriveProductName('/Users/you/code/dsh-story-board'), 'dsh-story-board');
	assert.equal(deriveProductKey(''), '');
});

test('the composed prompt points the model at the path, identity, and the import tool', () => {
	const prompt = composeProjectImportPrompt({
		path: '/Users/you/code/dsh-story-board',
		productName: '看板',
		productKey: 'BOARD',
		repoUrl: 'https://github.com/wyf0931/dsh-story-board',
		focus: '结算链路',
		maxStories: 8,
		language: 'zh'
	});
	assert.match(prompt, /\/Users\/you\/code\/dsh-story-board/);
	assert.match(prompt, /看板/);
	assert.match(prompt, /BOARD/);
	assert.match(prompt, /story_board_import/);
	assert.match(prompt, /localPath/);
	assert.match(prompt, /结算链路/);
	// The repo link and target count are surfaced so the model records them.
	assert.match(prompt, /dsh-story-board/);
	assert.match(prompt, /8/);
});

test('the prompt defaults identity from the path and falls back to 10 stories', () => {
	const prompt = composeProjectImportPrompt({ path: '/code/my-app' });
	assert.match(prompt, /my-app/);
	assert.match(prompt, /MY-APP|MYAPP/);
	// No repo line and no focus line when they are omitted.
	assert.doesNotMatch(prompt, /Repository|代码仓库：/);
});

test('an English prompt is produced for language en', () => {
	const prompt = composeProjectImportPrompt({ path: '/code/app', language: 'en' });
	assert.match(prompt, /Reverse-engineer|user stories/i);
	assert.match(prompt, /story_board_import/);
});

test('a blank path is rejected', () => {
	assert.throws(() => composeProjectImportPrompt({ path: '   ' }), /path is required/);
});

test('the quickstart idea prompt pins the product, project, scope and import contract', () => {
	const prompt = composeStartPrompt({
		mode: 'idea',
		product: '郊区赶高铁助手',
		idea: '让赶高铁的乘客准确判断几点出门',
		audience: '城郊通勤者',
		scope: '第一版只做出发时间与换乘方案',
		startDate: '2026-12-01',
		endDate: '2026-12-31',
		projectName: 'Q4 赶车场景',
		language: 'zh'
	});
	assert.match(prompt, /郊区赶高铁助手/);
	assert.match(prompt, /Q4 赶车场景/);
	assert.match(prompt, /第一版只做出发时间与换乘方案/);
	assert.match(prompt, /2026-12-01/);
	assert.match(prompt, /product-research\.json/);
	assert.match(prompt, /product-research\.json", productName: "郊区赶高铁助手", projectName: "Q4 赶车场景"/);
	assert.match(prompt, /agile-planning\.json", productName: "郊区赶高铁助手", projectName: "Q4 赶车场景"/);
	assert.match(prompt, /story_board_import/);
	assert.match(prompt, /user_provided/);
	assert.match(prompt, /analyst_hypothesis/);
	assert.match(prompt, /6–12/);
	assert.match(prompt, /不要替我批量通过/);
});

test('the quickstart defaults the project name and artifact directory', () => {
	const prompt = composeStartPrompt({ mode: 'idea', product: 'My App', idea: 'x', language: 'zh' });
	assert.match(prompt, /My App 产品规划/);
	assert.match(prompt, /discovery\/my-app/);
	assert.equal(startProjectName('My App', 'en'), 'My App planning');
	assert.match(startOutputDir('郊区助手'), /^discovery\/p[0-9a-z]{1,6}$/);
});

test('the quickstart product mode grounds claims and marks completion of existing work', () => {
	const prompt = composeStartPrompt({
		mode: 'product',
		product: 'OpenCode',
		url: 'https://opencode.ai',
		focus: '终端工作流',
		existing: true,
		language: 'zh'
	});
	assert.match(prompt, /https:\/\/opencode\.ai/);
	assert.match(prompt, /终端工作流/);
	assert.match(prompt, /补齐与更新/);
	assert.match(prompt, /不要编造引用/);
	assert.match(prompt, /OpenCode 产品规划/);
});

test('an English quickstart prompt uses the English project suffix and hand-off', () => {
	const prompt = composeStartPrompt({ mode: 'idea', product: 'Acme', idea: 'Help teams plan', language: 'en' });
	assert.match(prompt, /Acme planning/);
	assert.match(prompt, /story_board_import/);
	assert.match(prompt, /Do not bulk-approve/);
});

test('the discovery prompt asks for one project and lets the default reuse it', () => {
	const zh = composeDiscoveryPrompt({ product: 'OpenCode' });
	assert.match(zh, /两份产物都落在同一个项目/);
	assert.match(zh, /product-research\.json", productName: "OpenCode" \}/);
	assert.doesNotMatch(zh, /projectName: "OpenCode 产品规划"/);
	const en = composeDiscoveryPrompt({ product: 'OpenCode', language: 'en' });
	assert.match(en, /both artifacts land in ONE project/i);
	assert.match(en, /product-research\.json", productName: "OpenCode" \}/);
});

test('the quickstart prompt requires a product name', () => {
	assert.throws(() => composeStartPrompt({ idea: 'x' }), /product is required/);
});
