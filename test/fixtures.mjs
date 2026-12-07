/**
 * Shared artifact fixtures for the dsh-story-board tests.
 *
 * The two objects mirror the product-discovery-toolkit JSON contracts (with the
 * real-world drift the importer must tolerate: bare status strings, `ACT-01`
 * actor ids, `needs_discussion` overall verdicts). `buildArtifactSnapshot()`
 * imports both into one in-memory state and returns the snapshot the Host
 * `/api/story-board/state` route would return, so the domain tests and the
 * jsdom smoke tests exercise the exact same data path.
 */

import { PRIORITIES, STATUSES, emptyState, mutate } from '../store.js';

export const RESEARCH_FIXTURE = {
	schema_version: '1.0.0',
	document_type: 'product_feature_jtbd_user_story_analysis',
	product: {
		name: 'Acme',
		publisher: 'Acme Inc',
		platform: 'Web',
		current_version: 'v1.2.0',
		current_version_release_date: '2026-11-01',
		research_as_of: '2026-12-01',
		official_homepage: 'https://acme.example',
		positioning_summary: 'A tiny tool for tiny teams.'
	},
	research_notes: {
		scope: 'scope',
		version_interpretation: 'version',
		feature_access_caveat: 'caveat',
		analysis_method: 'method',
		not_in_scope: ['pricing']
	},
	product_level_jtbd: {
		core_job: '当我要发版时，我想安全地发布，这样我就不会吵醒客户。',
		functional_jobs: ['发布'],
		emotional_jobs: ['安心'],
		social_jobs: ['专业'],
		product_strategy_hypothesis: 'hypothesis'
	},
	personas: [
		{ id: 'P-01', name: '独立开发者', goals: ['快'], pain_points: ['怕出错'] }
	],
	feature_groups: [
		{
			id: 'F-01',
			category: '交付',
			name: '灰度发布',
			availability: { tier: '稳定版', note: 'GA' },
			capability: '按比例放量。',
			user_trigger: '要发版时',
			user_pain: '怕全量炸',
			jtbd: {
				when: '当我要发版时，',
				i_want_to: '我想按比例放量，',
				so_i_can: '这样我就能先小范围验证。',
				functional_job: '分批发布',
				emotional_job: '安心'
			},
			product_motivation: '降低发布风险',
			user_motivation: '用户想少背锅',
			product_side: { goal: '成为默认可信的发布方式', design_principles: ['可回滚'] },
			user_stories: [
				{
					id: 'US-001',
					persona: 'P-01',
					story: '作为一名独立开发者，我希望按百分比放量发布，以便先小范围验证再全量。',
					acceptance_criteria: ['Given 已配置比例 When 发布 Then 只影响该比例用户'],
					source_ids: ['SRC-01']
				}
			]
		}
	],
	cross_feature_product_insights: [
		{ id: 'I-01', insight: '发布安全是首要顾虑', evidence: '社区', product_implication: '投资回滚' }
	],
	story_index: [{ story_id: 'US-001', feature_id: 'F-01', feature_name: '灰度发布', persona: 'P-01' }],
	sources: [
		{ id: 'SRC-01', title: '文档', url: 'https://acme.example/docs', publisher: 'Acme', published_at: '2026-10-01', used_for: '能力' }
	]
};

export const PLANNING_FIXTURE = {
	schema_version: '1.0.0',
	document_type: 'agile_product_planning',
	product: { name: 'Acme', platform: 'Web', publisher: 'Acme Inc', current_version: 'v1.2.0' },
	planning_context: {
		mode: 'existing_product_evolution',
		objective: '让发布更安全',
		scope: '灰度发布',
		as_of: '2026-12-01',
		research_artifact: 'product-research.json',
		assumptions: ['假设'],
		exclusions: ['不排期']
	},
	strategic_alignment: {
		impact_map: {
			goal: { statement: '让开发者敢发布', basis: 'analyst_hypothesis', metric: '回滚率', target: '-50%', source_ids: ['SRC-01'] },
			actors: [{ id: 'ACT-01', name: '独立开发者', context: '终端', source_ids: ['SRC-01'] }],
			impacts: [{
				id: 'IMP-01',
				actor_id: 'ACT-01',
				behavior_change: '先灰度再全量',
				rationale: '降低风险',
				basis: 'observed',
				source_ids: ['SRC-01']
			}],
			deliverables: [{ id: 'DEL-01', impact_id: 'IMP-01', description: '灰度闭环', source_feature_ids: ['F-01'], story_ids: ['AS-001'] }]
		}
	},
	personas: [{ id: 'ACT-01', name: '独立开发者', context: '终端', source_persona_id: 'P-01' }],
	user_journeys: [{
		id: 'J-01',
		persona_id: 'ACT-01',
		job_statement: '当我要发版时，我想安全发布，这样我就能安心。',
		scenario: '首次灰度',
		entry_trigger: '要发版',
		exit_outcome: '发布完成',
		stages: [
			{ id: 'JS-01', name: '配置', order: 1, user_goal: '配好比例', user_actions: ['设比例'], touchpoints: ['控制台'], pain_points: ['怕配错'], opportunities: ['默认安全'] },
			{ id: 'JS-02', name: '放量', order: 2, user_goal: '逐步放量', user_actions: ['观察'], touchpoints: ['监控'], pain_points: ['指标延迟'], opportunities: ['自动回滚'] }
		]
	}],
	story_maps: [{
		id: 'SM-01',
		journey_id: 'J-01',
		backbone: [{
			id: 'ACTIVITY-01',
			name: '配置并放量',
			order: 1,
			journey_stage_ids: ['JS-01', 'JS-02'],
			tasks: [
				{ id: 'TASK-01', name: '设置灰度比例', order: 1, story_ids: ['AS-001'] },
				{ id: 'TASK-02', name: '观察并回滚', order: 2, story_ids: ['AS-002'] }
			]
		}],
		release_slices: [{
			id: 'REL-01',
			name: '最小灰度闭环',
			sequence: 1,
			intent: '验证灰度可用',
			user_outcome: '能灰度并回滚',
			included_story_ids: ['AS-001', 'AS-002'],
			excluded_scope: ['自动回滚'],
			basis: 'analyst_hypothesis'
		}],
		walking_skeleton: {
			release_slice_id: 'REL-01',
			user_outcome: '一次灰度发布完成',
			validation_goal: '验证最薄闭环',
			end_to_end_steps: [
				{ order: 1, user_visible_step: '设置比例', story_id: 'AS-001' },
				{ order: 2, user_visible_step: '观察到指标', story_id: 'AS-002' }
			],
			excluded_scope: ['多环境']
		}
	}],
	themes: [{ id: 'TH-01', name: '发布安全', rationale: '核心顾虑' }],
	epics: [{
		id: 'EP-01',
		title: '安全灰度',
		desired_outcome: '任何发布都能灰度与回滚',
		theme_id: 'TH-01',
		child_story_ids: ['AS-001', 'AS-002'],
		decomposition_status: 'decomposed',
		decomposition_note: '拆两条'
	}],
	story_items: [
		{
			id: 'AS-001',
			format: 'user_story',
			title: '设置灰度比例',
			evidence_basis: 'observed_capability',
			persona_id: 'ACT-01',
			origin_story_ids: ['US-001'],
			source_feature_ids: ['F-01'],
			journey_id: 'J-01',
			journey_stage_id: 'JS-01',
			activity_id: 'ACTIVITY-01',
			task_id: 'TASK-01',
			epic_id: 'EP-01',
			theme_id: 'TH-01',
			card: { statement: '作为一名独立开发者，我希望设置灰度比例，以便先小范围验证。' },
			conversation: {
				context: '灰度是核心',
				business_rules: ['比例 0-100'],
				edge_cases: ['比例 0'],
				assumptions: ['已有监控'],
				open_questions: ['是否支持按用户分群'],
				dependency_notes: ['依赖 F-01']
			},
			confirmation: {
				status: 'needs_review',
				acceptance_criteria: [{
					id: 'AC-001',
					scenario: '设置比例',
					given: '我在发布页',
					when: '我输入 10% 并确认',
					then: '只影响 10% 用户'
				}]
			},
			invest_assessment: {
				independent: 'pass',
				negotiable: 'needs_discussion',
				valuable: 'pass',
				estimable: 'needs_discussion',
				small: 'pass',
				testable: 'pass',
				overall_status: 'needs_discussion'
			},
			readiness_state: 'refined',
			source_ids: ['SRC-01']
		},
		{
			id: 'AS-002',
			format: 'user_story',
			title: '回滚到上一版本',
			evidence_basis: 'observed_capability',
			persona_id: 'ACT-01',
			origin_story_ids: ['US-001'],
			source_feature_ids: ['F-01'],
			journey_id: 'J-01',
			journey_stage_id: 'JS-02',
			activity_id: 'ACTIVITY-01',
			task_id: 'TASK-02',
			epic_id: 'EP-01',
			theme_id: 'TH-01',
			card: { statement: '作为一名独立开发者，我希望一键回滚，以便出问题时快速止损。' },
			conversation: { context: '回滚', business_rules: [], edge_cases: [], assumptions: [], open_questions: [], dependency_notes: [] },
			confirmation: {
				status: 'confirmed',
				acceptance_criteria: [{
					id: 'AC-002',
					scenario: '回滚',
					given: '灰度中',
					when: '我点回滚',
					then: '版本回到上一版'
				}]
			},
			invest_assessment: {
				independent: 'pass',
				negotiable: 'pass',
				valuable: 'pass',
				estimable: 'pass',
				small: 'pass',
				testable: 'pass',
				overall_status: 'ready'
			},
			readiness_state: 'ready_for_development',
			source_ids: ['SRC-01']
		}
	],
	sources: [{ id: 'SRC-01', title: '文档', url: 'https://acme.example/docs', publisher: 'Acme', published_at: null, used_for: '能力' }]
};

/** Import both fixtures into one state, using the same defaults the panel would. */
export function importFixtureState() {
	const clock = () => '2026-12-06T08:00:00.000Z';
	const state = emptyState();
	mutate(state, 'import_artifact', { document: RESEARCH_FIXTURE }, { clock });
	mutate(state, 'import_artifact', { document: PLANNING_FIXTURE }, { clock });
	return state;
}

/** The snapshot the Host state route returns for the fixture state. */
export function artifactSnapshot() {
	return {
		...structuredClone(importFixtureState()),
		meta: {
			schemaVersion: 2,
			statuses: STATUSES.map((status) => ({ ...status })),
			priorities: [...PRIORITIES],
			colors: ['blue', 'green', 'amber', 'red', 'slate']
		}
	};
}
