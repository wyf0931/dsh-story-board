/**
 * dsh-story-board — domain layer.
 *
 * One plain-JSON document holds every product, project, board, story and the
 * recent activity feed. This module owns the document shape, every mutation
 * (shared by the HTTP routes and the agent tools), the WIP rules, and the
 * Markdown importer. It has no dependency on Cordis or React so the whole
 * domain can be tested with `node --test`.
 *
 * Board model (deliberately small):
 *
 *   Product (a thing being built)
 *     └── Project (a time-boxed initiative; the container that isolates boards)
 *           └── Board (one iteration or a continuous-flow board)
 *                 └── Story (the card: Connextra text + acceptance criteria)
 *
 * A story with no board is in the project's backlog pool. The five statuses
 * match the reference board in the team's own notes: 待办 / 待开发 / 开发中 /
 * 待验收 / 已完成. WIP limits are advisory and surfaced, never a hard block —
 * a board that silently refuses a drop teaches people to work around it.
 */

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { PLANNING_ARTIFACT, RESEARCH_ARTIFACT, planOf } from './artifact.js';

/** The five fixed workflow states, in board order. */
export const STATUSES = Object.freeze([
  { id: 'backlog', label: '待办', labelEn: 'Backlog', wip: null, tone: 'neutral' },
  { id: 'todo', label: '待开发', labelEn: 'To do', wip: null, tone: 'link' },
  { id: 'in_progress', label: '开发中', labelEn: 'In progress', wip: 3, tone: 'business' },
  { id: 'verify', label: '待验收', labelEn: 'To verify', wip: 5, tone: 'warn' },
  { id: 'done', label: '已完成', labelEn: 'Done', wip: null, tone: 'success' }
]);

export const STATUS_IDS = Object.freeze(STATUSES.map((status) => status.id));
export const STATUS_BY_ID = Object.freeze(Object.fromEntries(STATUSES.map((status) => [status.id, status])));
export const PRIORITIES = Object.freeze(['P0', 'P1', 'P2', 'P3']);
export const PRIORITY_RANK = Object.freeze({ P0: 0, P1: 1, P2: 2, P3: 3 });
export const PRODUCT_COLORS = Object.freeze(['blue', 'green', 'amber', 'red', 'slate']);

/**
 * Every story exists on one axis of the product-discovery chain:
 * `discovery` stories come from a research artifact (the initial US-xxx
 * list), `delivery` stories are the refined, reviewable, board-eligible ones.
 * Only delivery stories are committed to a board.
 */
export const STORY_STAGES = Object.freeze(['discovery', 'delivery']);

/** Review workflow shared by stories, epics and themes. */
export const REVIEW_STATUSES = Object.freeze(['draft', 'needs_review', 'changes_requested', 'approved']);

/** Refinement ladder for a story. */
export const READINESS_STATES = Object.freeze(['draft', 'needs_conversation', 'refined', 'ready_for_development']);

/** Epic decomposition state. */
export const EPIC_DECOMPOSITION = Object.freeze(['not_decomposed', 'partially_decomposed', 'decomposed']);

/** INVEST dimension states (the skill's qualitative vocabulary). */
export const INVEST_STATUSES = Object.freeze(['pass', 'needs_discussion', 'fail', 'not_assessed']);

/** INVEST overall verdicts (schema vocabulary). */
export const INVEST_OVERALL = Object.freeze(['ready', 'needs_refinement', 'blocked', 'not_assessed']);

/** Schema version of the persisted document. */
export const SCHEMA_VERSION = 2;

/** Cap on the activity feed kept in the document. */
const MAX_ACTIVITY = 80;

/** A bad caller payload: reported as `{ ok: false, error }` instead of thrown out of a route. */
export class BadInput extends Error {
	constructor(message, code = 'bad_input') {
		super(message);
		this.name = 'BadInput';
		this.code = code;
	}
}

/** True for a non-null, non-array object. */
const isObject = (value) => value !== null && typeof value === 'object' && Array.isArray(value) !== true;

/** A fresh identifier with a readable prefix: `us_9f2c1a4b7d`. */
export function newId(prefix) {
	return `${prefix}_${randomBytes(5).toString('hex')}`;
}

/** Trim and hard-limit a string; anything else becomes the empty string. */
export function textOf(value, max = 400) {
	if (typeof value !== 'string') return '';
	const trimmed = value.trim();
	return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** Read a required non-empty string or throw a caller-facing error. */
function requireText(value, label, max = 400) {
	const clean = textOf(value, max);
	if (clean === '') throw new BadInput(`${label}不能为空`);
	return clean;
}

/** Join a tag list from an array or a comma/、 separated string. */
export function normalizeTags(value) {
	const raw = Array.isArray(value)
		? value
		: typeof value === 'string'
			? value.replace(/[#＃]/g, '').replace(/[\[\]【】]/g, '').split(/[,，、;；]/)
			: [];
	const seen = new Set();
	const tags = [];
	for (const candidate of raw) {
		// A tag may arrive wrapped in brackets or quotes ("[注册" / "安全]"); strip
		// the wrapping so the board shows clean chips instead of stray brackets.
		const tag = textOf(candidate, 24).replace(/^[\[\]【】"'\s]+/, '').replace(/[\[\]【】"'\s]+$/, '');
		if (tag === '' || seen.has(tag) === true) continue;
		seen.add(tag);
		tags.push(tag);
		if (tags.length >= 8) break;
	}
	return tags;
}

/** Normalize a repository address: `owner/repo`, `git@host:owner/repo`, ssh, https. */
export function normalizeRepoUrl(value) {
	let clean = textOf(value, 300).replace(/\.git\/?$/i, '').replace(/\/+$/, '');
	if (clean === '') return '';
	const scp = /^git@([^:/\s]+):(.+)$/.exec(clean);
	if (scp !== null) clean = `https://${scp[1]}/${scp[2]}`;
	const ssh = /^ssh:\/\/git@([^/]+)\/(.+)$/i.exec(clean);
	if (ssh !== null) clean = `https://${ssh[1]}/${ssh[2]}`;
	const git = /^git:\/\/([^/]+)\/(.+)$/i.exec(clean);
	if (git !== null) clean = `https://${git[1]}/${git[2]}`;
	if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(clean) === true) clean = `https://github.com/${clean}`;
	if (/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}\//.test(clean) === true) clean = `https://${clean}`;
	// A repository link is rendered as an anchor: keep only web URLs.
	if (/^https?:\/\//i.test(clean) !== true) return '';
	return clean.slice(0, 300);
}

/** Normalize a local project root: trim quotes, keep `~`, drop a trailing separator. */
export function normalizeLocalPath(value) {
	let clean = textOf(value, 500).replace(/^["']+|["']+$/g, '').trim();
	if (clean === '') return '';
	if (clean.length > 1 && /^[A-Za-z]:[\\/]$/.test(clean) !== true) clean = clean.replace(/[\\/]+$/, '');
	return clean.slice(0, 500);
}

/** Read the optional code-link fields from a flat or nested product payload. */
function productCodeOf(source) {
	if (isObject(source) !== true) return {};
	const repo = source.repoUrl ?? source.repository ?? source.repo ?? source.githubRepo;
	const local = source.localPath ?? source.homePath ?? source.projectHome ?? source.localProjectHome;
	const fields = {};
	if (repo !== undefined) fields.repoUrl = normalizeRepoUrl(isObject(repo) ? repo.url : repo);
	if (local !== undefined) fields.localPath = normalizeLocalPath(local);
	return fields;
}

/** Normalize an artifact ref (`P-01`, `F-02`, `AS-001`, `SRC-03`, …). */
export function normalizeRef(value, max = 32) {
	return textOf(value, max).toUpperCase().replace(/[^A-Z0-9-]+/g, '-');
}

/** Normalize a list of refs, dropping blanks and duplicates. */
export function normalizeRefs(value, max = 60) {
	const raw = Array.isArray(value) ? value : [];
	const seen = new Set();
	const out = [];
	for (const entry of raw) {
		const ref = normalizeRef(entry);
		if (ref === '' || seen.has(ref) === true) continue;
		seen.add(ref);
		out.push(ref);
		if (out.length >= max) break;
	}
	return out;
}

/** Normalize a bounded list of short strings. */
export function normalizeLines(value, max = 24, maxLength = 600) {
	const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
	const out = [];
	for (const entry of raw) {
		const clean = textOf(entry, maxLength).replace(/^[-*•]\s*/, '');
		if (clean === '') continue;
		out.push(clean);
		if (out.length >= max) break;
	}
	return out;
}

/** Normalize the three-part Connextra sentence carried by a card. */
export function normalizeCard(value) {
	const source = isObject(value) ? value : {};
	return {
		asA: textOf(source.asA ?? source.role ?? source.as_a, 200),
		iWant: textOf(source.iWant ?? source.want ?? source.i_want, 600),
		soThat: textOf(source.soThat ?? source.value ?? source.benefit ?? source.so_that, 600)
	};
}

/** Normalize an INVEST assessment (a bare status string is accepted). */
function normalizeInvestDimension(value) {
	if (typeof value === 'string') {
		const clean = value.trim().toLowerCase();
		return { status: INVEST_STATUSES.includes(clean) === true ? clean : 'not_assessed', rationale: '' };
	}
	const source = isObject(value) ? value : {};
	const clean = textOf(source.status, 40).toLowerCase();
	return {
		status: INVEST_STATUSES.includes(clean) === true ? clean : 'not_assessed',
		rationale: textOf(source.rationale, 600)
	};
}

/** Normalize the whole INVEST block; `null` when the artifact had none. */
/** The overall verdict has its own enum; map the artifact drift onto it. */
function normalizeInvestOverall(value) {
	const source = isObject(value) ? value : { status: value };
	const status = textOf(source.status ?? value, 40).toLowerCase();
	const alias = {
		ready: 'ready',
		pass: 'ready',
		needs_refinement: 'needs_refinement',
		needs_discussion: 'needs_refinement',
		fail: 'needs_refinement',
		blocked: 'blocked',
		not_assessed: 'not_assessed'
	};
	return { status: alias[status] ?? 'not_assessed', rationale: textOf(source.rationale, 600) };
}

export function normalizeInvest(value) {
	if (isObject(value) !== true) return null;
	const source = value;
	const overall = normalizeInvestOverall(isObject(source.overall) ? source.overall : source.overall_status ?? source.overall);
	return {
		independent: normalizeInvestDimension(source.independent),
		negotiable: normalizeInvestDimension(source.negotiable),
		valuable: normalizeInvestDimension(source.valuable),
		estimable: normalizeInvestDimension(source.estimable),
		small: normalizeInvestDimension(source.small),
		testable: normalizeInvestDimension(source.testable),
		overall
	};
}

/** Normalize the review record shared by stories, epics and themes. */
export function normalizeReview(value, fallback = 'needs_review') {
	const source = isObject(value) ? value : {};
	const status = textOf(source.status, 40).toLowerCase();
	return {
		status: REVIEW_STATUSES.includes(status) === true ? status : fallback,
		reviewer: textOf(source.reviewer, 80),
		reviewedAt: textOf(source.reviewedAt ?? source.reviewed_at, 40),
		note: textOf(source.note, 1000)
	};
}

/** Normalize a story's Card / Conversation / Confirmation detail. */
export function normalizeConversation(value) {
	const source = isObject(value) ? value : {};
	return {
		context: textOf(source.context, 1600),
		businessRules: normalizeLines(source.businessRules ?? source.business_rules, 20),
		edgeCases: normalizeLines(source.edgeCases ?? source.edge_cases, 20),
		assumptions: normalizeLines(source.assumptions, 20),
		openQuestions: normalizeLines(source.openQuestions ?? source.open_questions, 20),
		dependencyNotes: normalizeLines(source.dependencyNotes ?? source.dependency_notes, 20)
	};
}

/** Normalize the planning context stored on a project. */
export function normalizePlanning(value) {
	const source = isObject(value) ? value : {};
	return {
		mode: textOf(source.mode, 60),
		objective: textOf(source.objective, 2000),
		scope: textOf(source.scope, 2000),
		asOf: textOf(source.asOf ?? source.as_of, 40),
		researchArtifact: textOf(source.researchArtifact ?? source.research_artifact, 160),
		assumptions: normalizeLines(source.assumptions, 20, 1200),
		exclusions: normalizeLines(source.exclusions, 20, 1200)
	};
}

/** Normalize an impact-map actor (`ACT-01`). */
export function normalizeActor(value) {
	const source = isObject(value) ? value : {};
	return {
		ref: normalizeRef(source.ref ?? source.id),
		name: textOf(source.name, 120),
		context: textOf(source.context, 600),
		sourcePersonaRef: normalizeRef(source.sourcePersonaRef ?? source.source_persona_id),
		sourceRefs: normalizeRefs(source.sourceRefs ?? source.source_ids)
	};
}

/** Normalize the impact map (goal → impacts → deliverables). */
export function normalizeImpactMap(value) {
	if (isObject(value) !== true) return null;
	const source = value;
	const goal = isObject(source.goal) ? source.goal : {};
	const normalizedGoal = {
		statement: textOf(goal.statement, 1600),
		basis: textOf(goal.basis, 60),
		metric: textOf(goal.metric, 800),
		target: textOf(goal.target, 800),
		sourceRefs: normalizeRefs(goal.sourceRefs ?? goal.source_ids)
	};
	if (normalizedGoal.statement === '' && Array.isArray(source.impacts) !== true) return null;
	return {
		goal: normalizedGoal,
		impacts: (Array.isArray(source.impacts) ? source.impacts : []).filter(isObject).map((impact) => ({
			ref: normalizeRef(impact.ref ?? impact.id),
			actorRef: normalizeRef(impact.actorRef ?? impact.actor_id),
			behaviorChange: textOf(impact.behaviorChange ?? impact.behavior_change, 1200),
			rationale: textOf(impact.rationale, 1200),
			basis: textOf(impact.basis, 60),
			sourceRefs: normalizeRefs(impact.sourceRefs ?? impact.source_ids)
		})).filter((impact) => impact.ref !== ''),
		deliverables: (Array.isArray(source.deliverables) ? source.deliverables : []).filter(isObject).map((deliverable) => ({
			ref: normalizeRef(deliverable.ref ?? deliverable.id),
			impactRef: normalizeRef(deliverable.impactRef ?? deliverable.impact_id),
			description: textOf(deliverable.description, 1200),
			featureRefs: normalizeRefs(deliverable.featureRefs ?? deliverable.source_feature_ids),
			storyRefs: normalizeRefs(deliverable.storyRefs ?? deliverable.story_ids)
		})).filter((deliverable) => deliverable.ref !== '')
	};
}

/** Normalize one journey with its ordered stages. */
export function normalizeJourney(value) {
	const source = isObject(value) ? value : {};
	return {
		ref: normalizeRef(source.ref ?? source.id),
		personaRef: normalizeRef(source.personaRef ?? source.persona_id),
		jobStatement: textOf(source.jobStatement ?? source.job_statement, 1200),
		scenario: textOf(source.scenario, 1200),
		entryTrigger: textOf(source.entryTrigger ?? source.entry_trigger, 800),
		exitOutcome: textOf(source.exitOutcome ?? source.exit_outcome, 800),
		stages: (Array.isArray(source.stages) ? source.stages : []).filter(isObject).map((stage) => ({
			ref: normalizeRef(stage.ref ?? stage.id),
			name: textOf(stage.name, 120),
			order: Number.isFinite(Number(stage.order)) ? Math.max(1, Math.trunc(Number(stage.order))) : 1,
			userGoal: textOf(stage.userGoal ?? stage.user_goal, 400),
			userActions: normalizeLines(stage.userActions ?? stage.user_actions, 12),
			touchpoints: normalizeLines(stage.touchpoints, 12),
			painPoints: normalizeLines(stage.painPoints ?? stage.pain_points, 12),
			opportunities: normalizeLines(stage.opportunities, 12)
		})).sort((left, right) => left.order - right.order)
	};
}

/** Normalize a story map: backbone + release slices + walking skeleton. */
export function normalizeStoryMap(value) {
	const source = isObject(value) ? value : {};
	const skeleton = isObject(source.walkingSkeleton) ? source.walkingSkeleton : null;
	return {
		ref: normalizeRef(source.ref ?? source.id),
		journeyRef: normalizeRef(source.journeyRef ?? source.journey_id),
		backbone: (Array.isArray(source.backbone) ? source.backbone : []).filter(isObject).map((activity) => ({
			ref: normalizeRef(activity.ref ?? activity.id, 32),
			name: textOf(activity.name, 160),
			order: Number.isFinite(Number(activity.order)) ? Math.max(1, Math.trunc(Number(activity.order))) : 1,
			stageRefs: normalizeRefs(activity.stageRefs ?? activity.journey_stage_ids),
			tasks: (Array.isArray(activity.tasks) ? activity.tasks : []).filter(isObject).map((task) => ({
				ref: normalizeRef(task.ref ?? task.id, 32),
				name: textOf(task.name, 200),
				order: Number.isFinite(Number(task.order)) ? Math.max(1, Math.trunc(Number(task.order))) : 1,
				storyRefs: normalizeRefs(task.storyRefs ?? task.story_ids)
			})).sort((left, right) => left.order - right.order)
		})).sort((left, right) => left.order - right.order),
		releaseSlices: (Array.isArray(source.releaseSlices) ? source.releaseSlices : []).filter(isObject).map((slice) => ({
			ref: normalizeRef(slice.ref ?? slice.id),
			name: textOf(slice.name, 160),
			sequence: Number.isFinite(Number(slice.sequence)) ? Math.max(1, Math.trunc(Number(slice.sequence))) : 1,
			intent: textOf(slice.intent, 800),
			userOutcome: textOf(slice.userOutcome ?? slice.user_outcome, 800),
			includedStoryRefs: normalizeRefs(slice.includedStoryRefs ?? slice.included_story_ids),
			excludedScope: normalizeLines(slice.excludedScope ?? slice.excluded_scope, 20),
			basis: textOf(slice.basis, 80)
		})).sort((left, right) => left.sequence - right.sequence),
		walkingSkeleton: skeleton === null ? null : {
			releaseSliceRef: normalizeRef(skeleton.releaseSliceRef ?? skeleton.release_slice_id),
			userOutcome: textOf(skeleton.userOutcome ?? skeleton.user_outcome, 800),
			validationGoal: textOf(skeleton.validationGoal ?? skeleton.validation_goal, 800),
			steps: (Array.isArray(skeleton.steps) ? skeleton.steps : Array.isArray(skeleton.end_to_end_steps) ? skeleton.end_to_end_steps : []).filter(isObject).map((step) => ({
				order: Number.isFinite(Number(step.order)) ? Math.max(1, Math.trunc(Number(step.order))) : 1,
				userVisibleStep: textOf(step.userVisibleStep ?? step.user_visible_step, 400),
				storyRef: normalizeRef(step.storyRef ?? step.story_id)
			})).sort((left, right) => left.order - right.order),
			excludedScope: normalizeLines(skeleton.excludedScope ?? skeleton.excluded_scope, 20)
		}
	};
}

/** Normalize acceptance criteria into `{ id, scenario, given, when, then, text, done }`. */
export function normalizeAcceptance(value) {
	const raw = Array.isArray(value)
		? value
		: typeof value === 'string'
			? value.split(/\r?\n/)
			: [];
	const criteria = [];
	for (const entry of raw) {
		if (criteria.length >= 30) break;
		const source = typeof entry === 'string' ? entry : isObject(entry) ? entry : undefined;
		if (source === undefined) continue;
		const scenario = textOf(source.scenario, 300);
		const given = textOf(source.given, 600);
		const when = textOf(source.when, 600);
		const then = textOf(source.then, 600);
		const structured = given !== '' || when !== '' || then !== '';
		const text = structured
			? [given === '' ? '' : `Given ${given}`, when === '' ? '' : `When ${when}`, then === '' ? '' : `Then ${then}`].filter((part) => part !== '').join(' ')
			: textOf(typeof source === 'string' ? source : source.text, 600)
				.replace(/^[-*•]\s*/, '')
				.replace(/^\d+[.)]\s*/, '');
		if (text === '' && scenario === '') continue;
		criteria.push({
			id: isObject(source) && typeof source.id === 'string' && source.id !== '' ? source.id : newId('ac'),
			scenario,
			given,
			when,
			then,
			text: text === '' ? scenario : text,
			done: isObject(source) && (source.done === true || source.status === 'done')
		});
	}
	return criteria;
}

/** Accept English or Chinese status labels beside the canonical ids. */
export function statusOf(value) {
	if (typeof value !== 'string') return undefined;
	const clean = value.trim();
	if (STATUS_BY_ID[clean] !== undefined) return clean;
	const alias = {
		待办: 'backlog',
		backlog: 'backlog',
		待开发: 'todo',
		todo: 'todo',
		'to do': 'todo',
		ready: 'todo',
		开发中: 'in_progress',
		'in progress': 'in_progress',
		doing: 'in_progress',
		inprogress: 'in_progress',
		待验收: 'verify',
		'to verify': 'verify',
		verify: 'verify',
		review: 'verify',
		已完成: 'done',
		完成: 'done',
		done: 'done',
		closed: 'done'
	};
	const mapped = alias[clean.toLowerCase()] ?? alias[clean];
	return mapped !== undefined && STATUS_BY_ID[mapped] !== undefined ? mapped : undefined;
}

/** Accept P0..P3, 0..3, or a Chinese "高/中/低" label. */
export function priorityOf(value) {
	if (typeof value === 'number' && Number.isFinite(value)) {
		const index = Math.max(0, Math.min(3, Math.trunc(value)));
		return PRIORITIES[index];
	}
	if (typeof value !== 'string') return undefined;
	const clean = value.trim().toUpperCase();
	if (PRIORITIES.includes(clean) === true) return clean;
	if (/^[0-3]$/.test(clean) === true) return `P${clean}`;
	const alias = { 高: 'P0', 最高: 'P0', 中: 'P2', 低: 'P3', HIGH: 'P1', MEDIUM: 'P2', LOW: 'P3' };
	return alias[value.trim()] ?? alias[clean];
}

/** Parse an estimate into a non-negative number of story points. */
export function estimateOf(value) {
	if (value === null || value === undefined || value === '') return null;
	const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value).replace(/[^\d.]/g, ''));
	if (Number.isFinite(parsed) !== true || parsed < 0) return null;
	return Math.min(100, Math.round(parsed * 10) / 10);
}

/** Derive a short uppercase key from a name, falling back to a prefix. */
function deriveKey(name, fallback) {
	const ascii = name
		.normalize('NFKD')
		.replace(/[^A-Za-z0-9]+/g, '')
		.toUpperCase()
		.slice(0, 8);
	return ascii === '' ? fallback : ascii;
}

/** Sanitize an explicitly supplied key, or derive one. */
function keyOf(value, name, fallback) {
	const supplied = textOf(value, 16).replace(/[^A-Za-z0-9-]+/g, '').toUpperCase();
	return supplied === '' ? deriveKey(name, fallback) : supplied;
}

/** Ensure a key is unique within a list, suffixing -2, -3, … when taken. */
function uniqueKey(list, candidate) {
	const taken = new Set(list.map((entry) => entry.key));
	if (taken.has(candidate) !== true) return candidate;
	let index = 2;
	while (taken.has(`${candidate}-${String(index)}`) === true) index += 1;
	return `${candidate}-${String(index)}`;
}

/** Split a story key into `{ prefix, number }`; null when it is not a key. */
export function storyKeyParts(value) {
	const match = /^([A-Z]{1,3})[\s-_]?(\d{1,4})$/i.exec(String(value ?? '').trim());
	if (match === null) return null;
	return { prefix: match[1].toUpperCase(), number: Number(match[2]) };
}

/** Compare two keys regardless of zero padding (`US-3` = `US-003`). */
export function sameStoryKey(left, right) {
	const a = storyKeyParts(left);
	const b = storyKeyParts(right);
	return a !== null && b !== null && a.prefix === b.prefix && a.number === b.number;
}

/** Normalize a story key to the compact `US-01` form; undefined for non-story keys. */
export function normalizeStoryKey(value) {
	const parts = storyKeyParts(value);
	if (parts === null || parts.prefix !== 'US') return undefined;
	return `US-${String(parts.number).padStart(2, '0')}`;
}

/** A canonical key for an imported story: keep the artifact ref (`AS-001`) as-is. */
export function keyFromRef(ref) {
	const parts = storyKeyParts(ref);
	if (parts === null) return normalizeStoryKey(ref);
	return `${parts.prefix}-${String(parts.number).padStart(3, '0')}`;
}

/** The next `US-nn` key for a project. */
function nextStoryKey(state, projectId) {
	let highest = 0;
	for (const story of state.stories) {
		if (story.projectId !== projectId) continue;
		const match = /^US-(\d+)$/.exec(story.key);
		if (match !== null) highest = Math.max(highest, Number(match[1]));
	}
	return `US-${String(highest + 1).padStart(2, '0')}`;
}

/** The next artifact-style ref (`P-01`, `F-02`, `EP-03`) for a collection. */
function nextRef(list, prefix) {
	let highest = 0;
	for (const entry of list) {
		const parts = /^([A-Z]+)-(\d+)$/.exec(String(entry.ref ?? ''));
		if (parts === null || parts[1] !== prefix) continue;
		highest = Math.max(highest, Number(parts[2]));
	}
	return `${prefix}-${String(highest + 1).padStart(2, '0')}`;
}

/** Effective WIP limit of one status on a board (`null` means unlimited). */
export function wipLimitOf(board, statusId) {
	if (board?.wip !== undefined && board.wip !== null && Object.hasOwn(board.wip, statusId) === true) {
		const override = board.wip[statusId];
		if (override === null) return null;
		if (typeof override === 'number' && Number.isFinite(override) === true) return Math.max(0, Math.trunc(override));
	}
	return STATUS_BY_ID[statusId]?.wip ?? null;
}

/** Counts and limit breaches for one board. */
export function boardWip(state, boardId) {
	const board = state.boards.find((entry) => entry.id === boardId);
	if (board === undefined) return [];
	return STATUSES.map((status) => {
		const limit = wipLimitOf(board, status.id);
		const count = state.stories.filter((story) => story.boardId === boardId && story.status === status.id).length;
		return {
			status: status.id,
			count,
			limit,
			exceeded: limit !== null && count > limit
		};
	}).filter((entry) => entry.limit !== null);
}

/** Warnings for every exceeded WIP limit on a board; empty when healthy. */
export function wipWarnings(state, boardId) {
	if (typeof boardId !== 'string' || boardId === '') return [];
	return boardWip(state, boardId)
		.filter((entry) => entry.exceeded === true)
		.map((entry) => ({
			code: 'wip_exceeded',
			status: entry.status,
			count: entry.count,
			limit: entry.limit,
			message: `${entry.status} has ${String(entry.count)} stories, above its WIP limit of ${String(entry.limit)}`
		}));
}

/**
 * Advisory gate for one story: WIP breaches plus the two Definition-of-Ready
 * gaps that make a committed story un-reviewable. Both stay warnings — the
 * board never silently refuses a move — but they are impossible to miss.
 */
export function storyWarnings(state, story) {
	const warnings = story.boardId === null ? [] : wipWarnings(state, story.boardId);
	if (story.stage === 'delivery' && ['todo', 'in_progress', 'verify', 'done'].includes(story.status) === true) {
		if (story.review?.status !== 'approved') {
			warnings.push({
				code: 'not_approved',
				storyId: story.id,
				key: story.key,
				status: story.review?.status ?? 'needs_review',
				message: `${story.key} 尚未通过评审（${story.review?.status ?? 'needs_review'}）：按 DoR 应先评审再进入「${STATUS_BY_ID[story.status]?.label ?? story.status}」`
			});
		}
		if (story.acceptanceCriteria.length === 0) {
			warnings.push({
				code: 'missing_ac',
				storyId: story.id,
				key: story.key,
				message: `${story.key} 没有验收标准，无法验收`
			});
		}
	}
	return warnings;
}

/** Empty document. */
export function emptyState() {
	return {
		schemaVersion: SCHEMA_VERSION,
		products: [],
		sources: [],
		personas: [],
		features: [],
		insights: [],
		projects: [],
		journeys: [],
		storyMaps: [],
		themes: [],
		epics: [],
		boards: [],
		stories: [],
		activity: []
	};
}

/** Coerce a stored document into the current shape, dropping only unusable entries. */
export function normalizeState(raw) {
	const state = emptyState();
	if (isObject(raw) !== true) return state;
	if (Array.isArray(raw.products) === true) state.products = raw.products.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('prd'),
		key: textOf(entry.key, 16).toUpperCase(),
		name: textOf(entry.name, 80),
		description: textOf(entry.description, 400),
		color: PRODUCT_COLORS.includes(entry.color) ? entry.color : 'blue',
		repoUrl: normalizeRepoUrl(isObject(entry.repo) ? entry.repo.url : entry.repoUrl ?? entry.repository ?? entry.repo),
		localPath: normalizeLocalPath(entry.localPath ?? entry.homePath ?? entry.projectHome ?? entry.localProjectHome),
		positioning: textOf(entry.positioning, 1600),
		publisher: textOf(entry.publisher, 160),
		platform: textOf(entry.platform, 240),
		currentVersion: textOf(entry.currentVersion, 80),
		versionReleasedAt: textOf(entry.versionReleasedAt, 40),
		researchAsOf: textOf(entry.researchAsOf, 40),
		homepage: normalizeRepoUrl(entry.homepage),
		researchNotes: {
			scope: textOf(entry.researchNotes?.scope, 1200),
			versionInterpretation: textOf(entry.researchNotes?.versionInterpretation, 1200),
			featureAccessCaveat: textOf(entry.researchNotes?.featureAccessCaveat, 1200),
			analysisMethod: textOf(entry.researchNotes?.analysisMethod, 1200),
			notInScope: normalizeLines(entry.researchNotes?.notInScope, 20)
		},
		productJtbd: {
			coreJob: textOf(entry.productJtbd?.coreJob, 1200),
			functionalJobs: normalizeLines(entry.productJtbd?.functionalJobs, 16),
			emotionalJobs: normalizeLines(entry.productJtbd?.emotionalJobs, 16),
			socialJobs: normalizeLines(entry.productJtbd?.socialJobs, 16),
			strategyHypothesis: textOf(entry.productJtbd?.strategyHypothesis, 2000)
		},
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.id !== '' && entry.name !== '');
	if (Array.isArray(raw.sources) === true) state.sources = raw.sources.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('src'),
		productId: textOf(entry.productId, 40),
		ref: normalizeRef(entry.ref ?? entry.sourceRef),
		title: textOf(entry.title, 300),
		url: textOf(entry.url, 400),
		publisher: textOf(entry.publisher, 160),
		publishedAt: textOf(entry.publishedAt, 40),
		usedFor: textOf(entry.usedFor, 600),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.ref !== '');
	if (Array.isArray(raw.personas) === true) state.personas = raw.personas.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('prs'),
		productId: textOf(entry.productId, 40),
		ref: normalizeRef(entry.ref),
		name: textOf(entry.name, 120),
		context: textOf(entry.context, 600),
		goals: normalizeLines(entry.goals, 12),
		painPoints: normalizeLines(entry.painPoints, 12),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.ref !== '' && entry.name !== '');
	if (Array.isArray(raw.features) === true) state.features = raw.features.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('ftr'),
		productId: textOf(entry.productId, 40),
		ref: normalizeRef(entry.ref),
		category: textOf(entry.category, 80),
		name: textOf(entry.name, 120),
		tier: textOf(entry.tier, 60),
		tierNote: textOf(entry.tierNote, 400),
		capability: textOf(entry.capability, 2000),
		userTrigger: textOf(entry.userTrigger, 600),
		userPain: textOf(entry.userPain, 800),
		jtbd: {
			when: textOf(entry.jtbd?.when, 400),
			iWantTo: textOf(entry.jtbd?.iWantTo, 400),
			soICan: textOf(entry.jtbd?.soICan, 400),
			functionalJob: textOf(entry.jtbd?.functionalJob, 400),
			emotionalJob: textOf(entry.jtbd?.emotionalJob, 400),
			socialJob: textOf(entry.jtbd?.socialJob, 400)
		},
		productMotivation: textOf(entry.productMotivation, 800),
		userMotivation: textOf(entry.userMotivation, 800),
		productGoal: textOf(entry.productGoal, 400),
		designPrinciples: normalizeLines(entry.designPrinciples, 12),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.ref !== '' && entry.name !== '');
	if (Array.isArray(raw.insights) === true) state.insights = raw.insights.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('ins'),
		productId: textOf(entry.productId, 40),
		ref: normalizeRef(entry.ref),
		insight: textOf(entry.insight, 1200),
		evidence: textOf(entry.evidence, 1600),
		productImplication: textOf(entry.productImplication, 1200),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.ref !== '');
	if (Array.isArray(raw.projects) === true) state.projects = raw.projects.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('prj'),
		productId: textOf(entry.productId, 40),
		key: textOf(entry.key, 16).toUpperCase(),
		name: textOf(entry.name, 80),
		description: textOf(entry.description, 600),
		objective: textOf(entry.objective, 300),
		startDate: textOf(entry.startDate, 20),
		endDate: textOf(entry.endDate, 20),
		status: entry.status === 'closed' ? 'closed' : 'active',
		planning: normalizePlanning(entry.planning),
		actors: (Array.isArray(entry.actors) ? entry.actors : []).filter(isObject).map(normalizeActor).filter((actor) => actor.ref !== ''),
		impactMap: normalizeImpactMap(entry.impactMap),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.name !== '');
	if (Array.isArray(raw.journeys) === true) state.journeys = raw.journeys.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('jrn'),
		projectId: textOf(entry.projectId, 40),
		...normalizeJourney(entry),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.ref !== '');
	if (Array.isArray(raw.storyMaps) === true) state.storyMaps = raw.storyMaps.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('map'),
		projectId: textOf(entry.projectId, 40),
		...normalizeStoryMap(entry),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.ref !== '');
	if (Array.isArray(raw.themes) === true) state.themes = raw.themes.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('thm'),
		projectId: textOf(entry.projectId, 40),
		ref: normalizeRef(entry.ref),
		name: textOf(entry.name, 160),
		rationale: textOf(entry.rationale, 800),
		review: normalizeReview(entry.review, 'needs_review'),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.name !== '');
	if (Array.isArray(raw.epics) === true) state.epics = raw.epics.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('epc'),
		projectId: textOf(entry.projectId, 40),
		ref: normalizeRef(entry.ref),
		title: textOf(entry.title, 200),
		desiredOutcome: textOf(entry.desiredOutcome, 1200),
		themeRef: normalizeRef(entry.themeRef),
		childStoryRefs: normalizeRefs(entry.childStoryRefs),
		decompositionStatus: EPIC_DECOMPOSITION.includes(entry.decompositionStatus) ? entry.decompositionStatus : 'not_decomposed',
		decompositionNote: textOf(entry.decompositionNote, 1200),
		review: normalizeReview(entry.review, 'needs_review'),
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.title !== '');
	if (Array.isArray(raw.boards) === true) state.boards = raw.boards.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('brd'),
		projectId: textOf(entry.projectId, 40),
		name: textOf(entry.name, 80),
		goal: textOf(entry.goal, 300),
		startDate: textOf(entry.startDate, 20),
		endDate: textOf(entry.endDate, 20),
		status: entry.status === 'closed' ? 'closed' : 'active',
		kind: entry.kind === 'release' ? 'release' : entry.kind === 'flow' ? 'flow' : 'iteration',
		releaseRef: normalizeRef(entry.releaseRef),
		wip: isObject(entry.wip) ? entry.wip : {},
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.name !== '');
	if (Array.isArray(raw.stories) === true) state.stories = raw.stories.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('us'),
		projectId: textOf(entry.projectId, 40),
		boardId: typeof entry.boardId === 'string' && entry.boardId !== '' ? entry.boardId : null,
		key: normalizeRef(entry.key) || normalizeStoryKey(entry.id) || 'US-00',
		ref: normalizeRef(entry.ref),
		stage: STORY_STAGES.includes(entry.stage) ? entry.stage : 'delivery',
		format: entry.format === 'job_story' ? 'job_story' : 'user_story',
		title: textOf(entry.title, 200),
		asA: textOf(entry.asA, 200),
		iWant: textOf(entry.iWant, 600),
		soThat: textOf(entry.soThat, 600),
		statement: textOf(entry.statement, 1200),
		acceptanceCriteria: normalizeAcceptance(entry.acceptanceCriteria),
		priority: priorityOf(entry.priority) ?? null,
		estimate: estimateOf(entry.estimate),
		assignee: textOf(entry.assignee, 60),
		epic: textOf(entry.epic, 100),
		epicRef: normalizeRef(entry.epicRef),
		themeRef: normalizeRef(entry.themeRef),
		releaseRef: normalizeRef(entry.releaseRef),
		personaRef: normalizeRef(entry.personaRef),
		featureRefs: normalizeRefs(entry.featureRefs),
		sourceRefs: normalizeRefs(entry.sourceRefs),
		originRefs: normalizeRefs(entry.originRefs),
		journeyRef: normalizeRef(entry.journeyRef),
		stageRef: normalizeRef(entry.stageRef),
		activityRef: normalizeRef(entry.activityRef),
		taskRef: normalizeRef(entry.taskRef),
		evidenceBasis: textOf(entry.evidenceBasis, 60),
		conversation: normalizeConversation(entry.conversation),
		invest: normalizeInvest(entry.invest),
		readiness: READINESS_STATES.includes(entry.readiness) ? entry.readiness : 'draft',
		review: normalizeReview(entry.review, 'needs_review'),
		tags: normalizeTags(entry.tags),
		status: statusOf(entry.status) ?? (entry.stage === 'discovery' ? 'backlog' : 'backlog'),
		blocked: entry.blocked === true,
		blockedReason: textOf(entry.blockedReason, 300),
		rank: typeof entry.rank === 'number' && Number.isFinite(entry.rank) ? entry.rank : 0,
		createdAt: textOf(entry.createdAt, 40),
		updatedAt: textOf(entry.updatedAt, 40)
	})).filter((entry) => entry.title !== '');
	if (Array.isArray(raw.activity) === true) state.activity = raw.activity.filter(isObject).map((entry) => ({
		id: typeof entry.id === 'string' ? entry.id : newId('ev'),
		at: textOf(entry.at, 40),
		kind: textOf(entry.kind, 40),
		label: textOf(entry.label, 200),
		refs: isObject(entry.refs) ? entry.refs : {}
	})).filter((entry) => entry.kind !== '').slice(-MAX_ACTIVITY);
	return state;
}

/** The empty research block every product carries (`null` is never expected). */
function productResearchFields() {
	return {
		positioning: '',
		publisher: '',
		platform: '',
		currentVersion: '',
		versionReleasedAt: '',
		researchAsOf: '',
		homepage: '',
		researchNotes: { scope: '', versionInterpretation: '', featureAccessCaveat: '', analysisMethod: '', notInScope: [] },
		productJtbd: { coreJob: '', functionalJobs: [], emotionalJobs: [], socialJobs: [], strategyHypothesis: '' }
	};
}

/** The empty planning block every project carries. */
function projectPlanningFields() {
	return {
		planning: { mode: '', objective: '', scope: '', asOf: '', researchArtifact: '', assumptions: [], exclusions: [] },
		actors: [],
		impactMap: null
	};
}

/**
 * Remove rows whose owning product or project no longer exists. Returns the
 * per-collection counts so a caller can report what changed.
 */
export function purgeOrphans(state) {
	const productIds = new Set(state.products.map((entry) => entry.id));
	const projectIds = new Set(state.projects.map((entry) => entry.id));
	const counts = { personas: 0, sources: 0, features: 0, insights: 0, journeys: 0, storyMaps: 0, themes: 0, epics: 0, stories: 0, boards: 0 };
	const keep = (list, predicate, key) => list.filter((entry) => {
		if (predicate(entry) === true) return true;
		counts[key] += 1;
		return false;
	});
	state.personas = keep(state.personas, (entry) => productIds.has(entry.productId), 'personas');
	state.sources = keep(state.sources, (entry) => productIds.has(entry.productId), 'sources');
	state.features = keep(state.features, (entry) => productIds.has(entry.productId), 'features');
	state.insights = keep(state.insights, (entry) => productIds.has(entry.productId), 'insights');
	state.journeys = keep(state.journeys, (entry) => projectIds.has(entry.projectId), 'journeys');
	state.storyMaps = keep(state.storyMaps, (entry) => projectIds.has(entry.projectId), 'storyMaps');
	state.themes = keep(state.themes, (entry) => projectIds.has(entry.projectId), 'themes');
	state.epics = keep(state.epics, (entry) => projectIds.has(entry.projectId), 'epics');
	state.stories = keep(state.stories, (entry) => projectIds.has(entry.projectId), 'stories');
	state.boards = keep(state.boards, (entry) => projectIds.has(entry.projectId), 'boards');
	return counts;
}

/** Append one activity row, trimming the oldest entries. */
function recordActivity(state, kind, label, refs = {}, at) {
	state.activity.push({ id: newId('ev'), at, kind, label: textOf(label, 200), refs });
	if (state.activity.length > MAX_ACTIVITY) state.activity = state.activity.slice(-MAX_ACTIVITY);
}

/** Find one entity by id, throwing a helpful error when it does not exist. */
function mustFind(list, id, label) {
	if (typeof id !== 'string' || id === '') throw new BadInput(`${label} id 不能为空`);
	const found = list.find((entry) => entry.id === id);
	if (found === undefined) throw new BadInput(`${label} 不存在：${id}`, 'not_found');
	return found;
}

/** Resolve a story by id, key (`US-07`) or artifact ref (`AS-003`). */
function storyOfInput(state, body) {
	const id = body.id ?? body.storyId;
	if (typeof id === 'string' && id !== '') return mustFind(state.stories, id, '故事');
	const key = body.key ?? body.ref;
	if (typeof key === 'string' && key !== '') {
		const normalized = normalizeRef(key);
		const found = state.stories.find((entry) => sameStoryKey(entry.key, key) || (entry.ref !== '' && entry.ref === normalized));
		if (found !== undefined) return found;
		throw new BadInput(`故事不存在：${key}`, 'not_found');
	}
	throw new BadInput('需要故事 id、key 或 ref');
}

/** Build the review record for one approve / request-changes / reset decision. */
function reviewedRecord(previous, decision, body, at) {
	const base = normalizeReview(previous, 'needs_review');
	if (decision === 'approve' || decision === 'approved') {
		return { status: 'approved', reviewer: textOf(body.reviewer, 80) || base.reviewer, reviewedAt: at, note: textOf(body.note, 1000) || base.note };
	}
	if (decision === 'request_changes' || decision === 'changes_requested') {
		return { status: 'changes_requested', reviewer: textOf(body.reviewer, 80) || base.reviewer, reviewedAt: at, note: textOf(body.note, 1000) };
	}
	if (decision === 'reset' || decision === 'needs_review' || decision === 'reopen') {
		return { status: 'needs_review', reviewer: '', reviewedAt: '', note: textOf(body.note, 1000) };
	}
	throw new BadInput(`未知评审决定：${String(decision)}（用 approve / request_changes / reset）`);
}

/** The project that owns a story, or throws. */
function projectOfStory(state, story) {
	const project = state.projects.find((entry) => entry.id === story.projectId);
	if (project === undefined) throw new BadInput(`故事 ${story.key} 所属项目不存在`, 'not_found');
	return project;
}

/** Validate that a board belongs to a project. */
function boardInProject(state, boardId, projectId) {
	if (boardId === null || boardId === undefined || boardId === '') return null;
	const board = mustFind(state.boards, boardId, '看板');
	if (board.projectId !== projectId) throw new BadInput('看板不属于该项目', 'bad_parent');
	return board;
}

/** A story's ordering rank at the end of its board column. */
function nextRank(state, boardId, statusId) {
	let highest = 0;
	for (const story of state.stories) {
		if (story.boardId === boardId && story.status === statusId && Number.isFinite(story.rank) === true) {
			highest = Math.max(highest, story.rank);
		}
	}
	return highest + 1;
}

/** Build a story record from caller input; shared by create and import. */
function buildStory(state, input, defaults, clock) {
	const projectId = textOf(input.projectId, 40) || defaults.projectId;
	const project = mustFind(state.projects, projectId, '项目');
	const requestedBoard = input.boardId === null ? null : textOf(input.boardId, 40) || defaults.boardId;
	const boardId = requestedBoard === undefined || requestedBoard === '' ? null : requestedBoard;
	boardInProject(state, boardId, projectId);
	const title = requireText(input.title ?? input.name, '故事标题', 200);
	const stage = STORY_STAGES.includes(input.stage) ? input.stage : defaults.stage ?? 'delivery';
	const status = statusOf(input.status) ?? defaults.status ?? (boardId === null ? 'backlog' : 'todo');
	const ref = normalizeRef(input.ref ?? input.artifactRef);
	const providedKey = normalizeRef(input.key) || keyFromRef(ref) || '';
	if (providedKey !== '' && state.stories.some((story) => story.projectId === projectId && sameStoryKey(story.key, providedKey)) === true) {
		throw new BadInput(`故事编号已存在：${providedKey}`, 'duplicate_key');
	}
	const epicRef = normalizeRef(input.epicRef ?? input.epic_ref);
	const epic = state.epics.find((entry) => entry.projectId === projectId && entry.ref === epicRef);
	const card = normalizeCard(input);
	const at = clock();
	return {
		id: newId('us'),
		projectId: project.id,
		boardId: boardId ?? null,
		key: providedKey !== '' ? providedKey : nextStoryKey(state, projectId),
		ref,
		stage,
		format: input.format === 'job_story' ? 'job_story' : 'user_story',
		title,
		asA: card.asA || textOf(input.role, 200),
		iWant: card.iWant || textOf(input.want ?? input.feature, 600),
		soThat: card.soThat || textOf(input.value ?? input.benefit, 600),
		statement: textOf(input.statement, 1200),
		acceptanceCriteria: normalizeAcceptance(input.acceptanceCriteria ?? input.ac ?? input.criteria),
		priority: priorityOf(input.priority) ?? null,
		estimate: estimateOf(input.estimate ?? input.points ?? input.sp),
		assignee: textOf(input.assignee ?? input.owner, 60),
		epic: textOf(input.epic, 100) || epic?.title || '',
		epicRef,
		themeRef: normalizeRef(input.themeRef ?? input.theme_ref) || epic?.themeRef || '',
		releaseRef: normalizeRef(input.releaseRef ?? input.release_ref),
		personaRef: normalizeRef(input.personaRef ?? input.persona_ref ?? input.persona),
		featureRefs: normalizeRefs(input.featureRefs ?? input.feature_refs ?? input.featureRef ?? input.sourceFeatureIds),
		sourceRefs: normalizeRefs(input.sourceRefs ?? input.source_refs ?? input.sourceIds),
		originRefs: normalizeRefs(input.originRefs ?? input.origin_refs ?? input.originStoryIds),
		journeyRef: normalizeRef(input.journeyRef ?? input.journey_ref),
		stageRef: normalizeRef(input.stageRef ?? input.stage_ref),
		activityRef: normalizeRef(input.activityRef ?? input.activity_ref),
		taskRef: normalizeRef(input.taskRef ?? input.task_ref),
		evidenceBasis: textOf(input.evidenceBasis ?? input.evidence_basis, 60),
		conversation: normalizeConversation(input.conversation),
		invest: normalizeInvest(input.invest ?? input.invest_assessment),
		readiness: READINESS_STATES.includes(input.readiness ?? input.readiness_state)
			? input.readiness ?? input.readiness_state
			: 'draft',
		review: normalizeReview(input.review ?? (input.reviewStatus === undefined ? undefined : { status: input.reviewStatus }), 'needs_review'),
		tags: normalizeTags(input.tags),
		status,
		blocked: input.blocked === true,
		blockedReason: textOf(input.blockedReason, 300),
		rank: nextRank(state, boardId ?? null, status),
		createdAt: at,
		updatedAt: at
	};
}

/** Patch one story with the fields a caller is allowed to change. */
function patchStory(state, story, patch, clock) {
	if (patch.title !== undefined) story.title = requireText(patch.title, '故事标题', 200);
	if (patch.asA !== undefined) story.asA = textOf(patch.asA, 200);
	if (patch.iWant !== undefined) story.iWant = textOf(patch.iWant, 600);
	if (patch.soThat !== undefined) story.soThat = textOf(patch.soThat, 600);
	if (patch.statement !== undefined) story.statement = textOf(patch.statement, 1200);
	if (patch.acceptanceCriteria !== undefined) story.acceptanceCriteria = normalizeAcceptance(patch.acceptanceCriteria);
	if (patch.priority !== undefined) story.priority = priorityOf(patch.priority) ?? null;
	if (patch.estimate !== undefined) story.estimate = estimateOf(patch.estimate);
	if (patch.assignee !== undefined) story.assignee = textOf(patch.assignee, 60);
	if (patch.epicRef !== undefined) story.epicRef = normalizeRef(patch.epicRef);
	if (patch.epic !== undefined) story.epic = textOf(patch.epic, 100);
	if (patch.themeRef !== undefined) story.themeRef = normalizeRef(patch.themeRef);
	if (patch.releaseRef !== undefined) story.releaseRef = normalizeRef(patch.releaseRef);
	if (patch.personaRef !== undefined) story.personaRef = normalizeRef(patch.personaRef);
	if (patch.featureRefs !== undefined) story.featureRefs = normalizeRefs(patch.featureRefs);
	if (patch.sourceRefs !== undefined) story.sourceRefs = normalizeRefs(patch.sourceRefs);
	if (patch.originRefs !== undefined) story.originRefs = normalizeRefs(patch.originRefs);
	if (patch.journeyRef !== undefined) story.journeyRef = normalizeRef(patch.journeyRef);
	if (patch.stageRef !== undefined) story.stageRef = normalizeRef(patch.stageRef);
	if (patch.activityRef !== undefined) story.activityRef = normalizeRef(patch.activityRef);
	if (patch.taskRef !== undefined) story.taskRef = normalizeRef(patch.taskRef);
	if (patch.evidenceBasis !== undefined) story.evidenceBasis = textOf(patch.evidenceBasis, 60);
	if (patch.conversation !== undefined) story.conversation = normalizeConversation({ ...story.conversation, ...(isObject(patch.conversation) ? patch.conversation : {}) });
	if (patch.invest !== undefined) story.invest = normalizeInvest(patch.invest);
	if (patch.readiness !== undefined) {
		const readiness = textOf(patch.readiness, 40);
		if (READINESS_STATES.includes(readiness) === true) story.readiness = readiness;
	}
	if (patch.tags !== undefined) story.tags = normalizeTags(patch.tags);
	if (patch.blocked !== undefined) story.blocked = patch.blocked === true;
	if (patch.blockedReason !== undefined) story.blockedReason = textOf(patch.blockedReason, 300);
	if (patch.stage !== undefined && STORY_STAGES.includes(patch.stage) === true) story.stage = patch.stage;
	if (patch.status !== undefined) {
		const status = statusOf(patch.status);
		if (status === undefined) throw new BadInput(`未知状态：${String(patch.status)}`);
		story.status = status;
	}
	story.updatedAt = clock();
	return story;
}

/** Move one story within or across columns, computing a midpoint rank. */
function moveStory(state, story, input, clock) {
	const project = projectOfStory(state, story);
	const nextStatus = statusOf(input.status) ?? story.status;
	const nextBoardId = input.boardId === undefined ? story.boardId : input.boardId === null ? null : textOf(input.boardId, 40) || null;
	boardInProject(state, nextBoardId, project.id);
	story.status = nextStatus;
	story.boardId = nextBoardId;
	const siblings = state.stories
		.filter((entry) => entry.id !== story.id && entry.boardId === nextBoardId && entry.status === nextStatus)
		.sort((left, right) => left.rank - right.rank);
	if (typeof input.beforeStoryId === 'string' && input.beforeStoryId !== '') {
		const index = siblings.findIndex((entry) => entry.id === input.beforeStoryId);
		if (index === -1) throw new BadInput('beforeStoryId 不在目标列中', 'bad_order');
		const previous = index === 0 ? undefined : siblings[index - 1];
		story.rank = previous === undefined ? siblings[index].rank - 1 : (previous.rank + siblings[index].rank) / 2;
	} else if (typeof input.afterStoryId === 'string' && input.afterStoryId !== '') {
		const index = siblings.findIndex((entry) => entry.id === input.afterStoryId);
		if (index === -1) throw new BadInput('afterStoryId 不在目标列中', 'bad_order');
		const next = index === siblings.length - 1 ? undefined : siblings[index + 1];
		story.rank = next === undefined ? siblings[index].rank + 1 : (siblings[index].rank + next.rank) / 2;
	} else {
		story.rank = nextRank(state, nextBoardId, nextStatus);
	}
	story.updatedAt = clock();
	return story;
}

/** Compute counts used by the overview and by tool responses. */
export function summarize(state) {
	const byStatus = Object.fromEntries(STATUS_IDS.map((id) => [id, 0]));
	const byReview = Object.fromEntries(REVIEW_STATUSES.map((id) => [id, 0]));
	let points = 0;
	let blocked = 0;
	let unassigned = 0;
	let discovery = 0;
	for (const story of state.stories) {
		if (byStatus[story.status] !== undefined) byStatus[story.status] += 1;
		if (byReview[story.review?.status] !== undefined) byReview[story.review.status] += 1;
		if (typeof story.estimate === 'number') points += story.estimate;
		if (story.blocked === true) blocked += 1;
		if (story.assignee === '') unassigned += 1;
		if (story.stage === 'discovery') discovery += 1;
	}
	const delivery = state.stories.filter((story) => story.stage !== 'discovery');
	const pending = {
		stories: state.stories.filter((story) => story.stage === 'delivery' && story.review?.status !== 'approved').length,
		epics: state.epics.filter((epic) => epic.review?.status !== 'approved').length,
		themes: state.themes.filter((theme) => theme.review?.status !== 'approved').length
	};
	return {
		counts: {
			products: state.products.length,
			projects: state.projects.length,
			boards: state.boards.length,
			stories: state.stories.length,
			delivery: delivery.length,
			discovery,
			points: Math.round(points * 10) / 10,
			personas: state.personas.length,
			features: state.features.length,
			sources: state.sources.length,
			insights: state.insights.length,
			journeys: state.journeys.length,
			storyMaps: state.storyMaps.length,
			themes: state.themes.length,
			epics: state.epics.length
		},
		byStatus,
		byReview,
		pending,
		blocked,
		unassigned,
		wip: state.boards.flatMap((board) => boardWip(state, board.id).filter((entry) => entry.exceeded === true).map((entry) => ({
			boardId: board.id,
			boardName: board.name,
			...entry
		}))),
		blockers: state.stories
			.filter((story) => story.blocked === true)
			.map((story) => ({
				id: story.id,
				key: story.key,
				title: story.title,
				projectId: story.projectId,
				boardId: story.boardId,
				reason: story.blockedReason
			}))
	};
}

/**
 * Apply one command to the document in place. Throws `BadInput` for caller
 * mistakes; the Store turns that into `{ ok: false, error }`.
 */
export function mutate(state, rawAction, input = {}, { clock = () => new Date().toISOString() } = {}) {
	if (typeof rawAction !== 'string' || rawAction.trim() === '') throw new BadInput('action 不能为空');
	const action = rawAction.trim().toLowerCase().replace(/[.:/\s-]+/g, '_');
	const body = isObject(input) ? input : {};
	const at = clock();
	const patch = isObject(body.patch) ? body.patch : {};

	switch (action) {
		/* ------------------------------------------------------------ products */
		case 'create_product':
		case 'product_create': {
			const name = requireText(body.name ?? body.product?.name, '产品名称', 80);
			const code = { ...productCodeOf(body.product), ...productCodeOf(body) };
			const product = {
				id: newId('prd'),
				key: uniqueKey(state.products, keyOf(body.key ?? body.product?.key, name, 'PRD')),
				name,
				description: textOf(body.description ?? body.product?.description, 400),
				color: PRODUCT_COLORS.includes(body.color ?? body.product?.color) ? body.color ?? body.product.color : 'blue',
				repoUrl: code.repoUrl ?? '',
				localPath: code.localPath ?? '',
				...productResearchFields(),
				createdAt: at,
				updatedAt: at
			};
			state.products.push(product);
			recordActivity(state, 'product.created', product.name, { productId: product.id }, at);
			return { ok: true, value: { product }, changed: true };
		}
		case 'update_product':
		case 'product_update': {
			const product = mustFind(state.products, body.id ?? body.productId, '产品');
			if (body.name !== undefined || patch.name !== undefined) product.name = requireText(body.name ?? patch.name, '产品名称', 80);
			if (body.key !== undefined || patch.key !== undefined) {
				const candidate = keyOf(body.key ?? patch.key, product.name, product.key);
				product.key = uniqueKey(state.products.filter((entry) => entry.id !== product.id), candidate);
			}
			if (body.description !== undefined || patch.description !== undefined) product.description = textOf(body.description ?? patch.description, 400);
			const code = { ...productCodeOf(patch), ...productCodeOf(body) };
			if (code.repoUrl !== undefined) product.repoUrl = code.repoUrl;
			if (code.localPath !== undefined) product.localPath = code.localPath;
			if (body.color !== undefined || patch.color !== undefined) {
				const color = body.color ?? patch.color;
				if (PRODUCT_COLORS.includes(color) === true) product.color = color;
			}
			product.updatedAt = at;
			recordActivity(state, 'product.updated', product.name, { productId: product.id }, at);
			return { ok: true, value: { product }, changed: true };
		}
		case 'delete_product':
		case 'product_delete': {
			const product = mustFind(state.products, body.id ?? body.productId, '产品');
			const projects = state.projects.filter((entry) => entry.productId === product.id);
			const projectIds = new Set(projects.map((entry) => entry.id));
			const boards = state.boards.filter((entry) => projectIds.has(entry.projectId));
			const boardIds = new Set(boards.map((entry) => entry.id));
			const stories = state.stories.filter((entry) => projectIds.has(entry.projectId));
			if (body.cascade === false && (projects.length > 0 || stories.length > 0)) {
				throw new BadInput('产品下仍有项目或故事；传 cascade: true 以级联删除', 'has_children');
			}
			// A product owns its research rows outright; its projects own the
			// planning rows. Leaving either behind creates invisible orphans that
			// still occupy the file and can never be reached from the panel again.
			const personas = state.personas.filter((entry) => entry.productId === product.id);
			const sources = state.sources.filter((entry) => entry.productId === product.id);
			const features = state.features.filter((entry) => entry.productId === product.id);
			const insights = state.insights.filter((entry) => entry.productId === product.id);
			const journeys = state.journeys.filter((entry) => projectIds.has(entry.projectId));
			const storyMaps = state.storyMaps.filter((entry) => projectIds.has(entry.projectId));
			const themes = state.themes.filter((entry) => projectIds.has(entry.projectId));
			const epics = state.epics.filter((entry) => projectIds.has(entry.projectId));
			state.products = state.products.filter((entry) => entry.id !== product.id);
			state.projects = state.projects.filter((entry) => projectIds.has(entry.id) !== true);
			state.boards = state.boards.filter((entry) => boardIds.has(entry.id) !== true);
			state.stories = state.stories.filter((entry) => projectIds.has(entry.projectId) !== true);
			state.personas = state.personas.filter((entry) => entry.productId !== product.id);
			state.sources = state.sources.filter((entry) => entry.productId !== product.id);
			state.features = state.features.filter((entry) => entry.productId !== product.id);
			state.insights = state.insights.filter((entry) => entry.productId !== product.id);
			state.journeys = state.journeys.filter((entry) => projectIds.has(entry.projectId) !== true);
			state.storyMaps = state.storyMaps.filter((entry) => projectIds.has(entry.projectId) !== true);
			state.themes = state.themes.filter((entry) => projectIds.has(entry.projectId) !== true);
			state.epics = state.epics.filter((entry) => projectIds.has(entry.projectId) !== true);
			recordActivity(state, 'product.deleted', product.name, {}, at);
			return {
				ok: true,
				value: {
					deleted: {
						products: 1,
						projects: projects.length,
						boards: boards.length,
						stories: stories.length,
						personas: personas.length,
						sources: sources.length,
						features: features.length,
						insights: insights.length,
						journeys: journeys.length,
						storyMaps: storyMaps.length,
						themes: themes.length,
						epics: epics.length
					}
				},
				changed: true
			};
		}

		/* ------------------------------------------------------------ projects */
		case 'create_project':
		case 'project_create': {
			const name = requireText(body.name ?? body.project?.name, '项目名称', 80);
			const product = mustFind(state.products, body.productId ?? body.product?.productId, '产品');
			const project = {
				id: newId('prj'),
				productId: product.id,
				key: uniqueKey(state.projects, keyOf(body.key ?? body.project?.key, name, 'PRJ')),
				name,
				description: textOf(body.description ?? body.project?.description, 600),
				objective: textOf(body.objective ?? body.project?.objective, 300),
				startDate: textOf(body.startDate ?? body.project?.startDate, 20),
				endDate: textOf(body.endDate ?? body.project?.endDate, 20),
				status: body.status === 'closed' ? 'closed' : 'active',
				...projectPlanningFields(),
				createdAt: at,
				updatedAt: at
			};
			state.projects.push(project);
			recordActivity(state, 'project.created', project.name, { productId: product.id, projectId: project.id }, at);
			return { ok: true, value: { project }, changed: true };
		}
		case 'update_project':
		case 'project_update': {
			const project = mustFind(state.projects, body.id ?? body.projectId, '项目');
			if (body.productId !== undefined) {
				const product = mustFind(state.products, body.productId, '产品');
				project.productId = product.id;
			}
			if (body.name !== undefined || patch.name !== undefined) project.name = requireText(body.name ?? patch.name, '项目名称', 80);
			if (body.key !== undefined || patch.key !== undefined) {
				const candidate = keyOf(body.key ?? patch.key, project.name, project.key);
				project.key = uniqueKey(state.projects.filter((entry) => entry.id !== project.id), candidate);
			}
			if (body.description !== undefined || patch.description !== undefined) project.description = textOf(body.description ?? patch.description, 600);
			if (body.objective !== undefined || patch.objective !== undefined) project.objective = textOf(body.objective ?? patch.objective, 300);
			if (body.startDate !== undefined || patch.startDate !== undefined) project.startDate = textOf(body.startDate ?? patch.startDate, 20);
			if (body.endDate !== undefined || patch.endDate !== undefined) project.endDate = textOf(body.endDate ?? patch.endDate, 20);
			if (body.status !== undefined || patch.status !== undefined) project.status = (body.status ?? patch.status) === 'closed' ? 'closed' : 'active';
			project.updatedAt = at;
			recordActivity(state, 'project.updated', project.name, { projectId: project.id }, at);
			return { ok: true, value: { project }, changed: true };
		}
		case 'delete_project':
		case 'project_delete': {
			const project = mustFind(state.projects, body.id ?? body.projectId, '项目');
			const boards = state.boards.filter((entry) => entry.projectId === project.id);
			const boardIds = new Set(boards.map((entry) => entry.id));
			const stories = state.stories.filter((entry) => entry.projectId === project.id);
			if (body.cascade === false && stories.length > 0) {
				throw new BadInput('项目下仍有故事；传 cascade: true 以级联删除', 'has_children');
			}
			const journeys = state.journeys.filter((entry) => entry.projectId === project.id);
			const storyMaps = state.storyMaps.filter((entry) => entry.projectId === project.id);
			const themes = state.themes.filter((entry) => entry.projectId === project.id);
			const epics = state.epics.filter((entry) => entry.projectId === project.id);
			state.projects = state.projects.filter((entry) => entry.id !== project.id);
			state.boards = state.boards.filter((entry) => boardIds.has(entry.id) !== true);
			state.stories = state.stories.filter((entry) => entry.projectId !== project.id);
			state.journeys = state.journeys.filter((entry) => entry.projectId !== project.id);
			state.storyMaps = state.storyMaps.filter((entry) => entry.projectId !== project.id);
			state.themes = state.themes.filter((entry) => entry.projectId !== project.id);
			state.epics = state.epics.filter((entry) => entry.projectId !== project.id);
			recordActivity(state, 'project.deleted', project.name, {}, at);
			return {
				ok: true,
				value: {
					deleted: {
						projects: 1,
						boards: boards.length,
						stories: stories.length,
						journeys: journeys.length,
						storyMaps: storyMaps.length,
						themes: themes.length,
						epics: epics.length
					}
				},
				changed: true
			};
		}

		/* -------------------------------------------------------------- boards */
		case 'create_board':
		case 'board_create': {
			const name = requireText(body.name ?? body.board?.name, '看板名称', 80);
			const project = mustFind(state.projects, body.projectId ?? body.board?.projectId, '项目');
			const board = {
				id: newId('brd'),
				projectId: project.id,
				name,
				goal: textOf(body.goal ?? body.board?.goal, 300),
				startDate: textOf(body.startDate ?? body.board?.startDate, 20),
				endDate: textOf(body.endDate ?? body.board?.endDate, 20),
				status: body.status === 'closed' ? 'closed' : 'active',
				wip: normalizeWip(body.wip ?? body.board?.wip),
				createdAt: at,
				updatedAt: at
			};
			state.boards.push(board);
			recordActivity(state, 'board.created', board.name, { projectId: project.id, boardId: board.id }, at);
			return { ok: true, value: { board }, changed: true };
		}
		case 'update_board':
		case 'board_update': {
			const board = mustFind(state.boards, body.id ?? body.boardId, '看板');
			if (body.name !== undefined || patch.name !== undefined) board.name = requireText(body.name ?? patch.name, '看板名称', 80);
			if (body.goal !== undefined || patch.goal !== undefined) board.goal = textOf(body.goal ?? patch.goal, 300);
			if (body.startDate !== undefined || patch.startDate !== undefined) board.startDate = textOf(body.startDate ?? patch.startDate, 20);
			if (body.endDate !== undefined || patch.endDate !== undefined) board.endDate = textOf(body.endDate ?? patch.endDate, 20);
			if (body.status !== undefined || patch.status !== undefined) board.status = (body.status ?? patch.status) === 'closed' ? 'closed' : 'active';
			if (body.wip !== undefined || patch.wip !== undefined) board.wip = normalizeWip(body.wip ?? patch.wip);
			board.updatedAt = at;
			recordActivity(state, 'board.updated', board.name, { boardId: board.id }, at);
			return { ok: true, value: { board }, changed: true };
		}
		case 'delete_board':
		case 'board_delete': {
			const board = mustFind(state.boards, body.id ?? body.boardId, '看板');
			const stories = state.stories.filter((entry) => entry.boardId === board.id);
			if (body.moveTo === 'delete') {
				state.stories = state.stories.filter((entry) => entry.boardId !== board.id);
			} else {
				for (const story of stories) {
					story.boardId = null;
					story.status = 'backlog';
					story.rank = 0;
					story.updatedAt = at;
				}
			}
			state.boards = state.boards.filter((entry) => entry.id !== board.id);
			recordActivity(state, 'board.deleted', board.name, {}, at);
			return { ok: true, value: { deleted: { boards: 1, storiesMovedToBacklog: body.moveTo === 'delete' ? 0 : stories.length, storiesDeleted: body.moveTo === 'delete' ? stories.length : 0 } }, changed: true };
		}

		/* ------------------------------------------------------------- stories */
		case 'create_story':
		case 'story_create': {
			const input = isObject(body.story) ? { ...body.story, ...body } : body;
			const story = buildStory(state, input, { projectId: body.projectId, boardId: body.boardId }, clock);
			state.stories.push(story);
			recordActivity(state, 'story.created', `${story.key} ${story.title}`, {
				projectId: story.projectId,
				boardId: story.boardId,
				storyId: story.id
			}, at);
			const warnings = storyWarnings(state, story);
			return { ok: true, value: { story }, warnings, changed: true };
		}
		case 'update_story':
		case 'story_update': {
			const story = mustFind(state.stories, body.id ?? body.storyId ?? body.story?.id, '故事');
			const merged = { ...patch, ...body, id: undefined, storyId: undefined, story: undefined, action: undefined, patch: undefined };
			const nextBoardId = merged.boardId;
			if (nextBoardId !== undefined) {
				boardInProject(state, nextBoardId === null ? null : textOf(nextBoardId, 40), story.projectId);
				story.boardId = nextBoardId === null ? null : textOf(nextBoardId, 40);
			}
			patchStory(state, story, merged, clock);
			recordActivity(state, 'story.updated', `${story.key} ${story.title}`, {
				projectId: story.projectId,
				boardId: story.boardId,
				storyId: story.id
			}, at);
			const warnings = storyWarnings(state, story);
			return { ok: true, value: { story }, warnings, changed: true };
		}
		case 'move_story':
		case 'story_move': {
			const story = mustFind(state.stories, body.id ?? body.storyId, '故事');
			const before = story.status;
			moveStory(state, story, body, clock);
			recordActivity(state, 'story.moved', `${story.key} ${story.title}`, {
				projectId: story.projectId,
				boardId: story.boardId,
				storyId: story.id,
				from: before,
				to: story.status
			}, at);
			const warnings = storyWarnings(state, story);
			return { ok: true, value: { story, from: before, to: story.status }, warnings, changed: true };
		}
		case 'delete_story':
		case 'story_delete': {
			const story = mustFind(state.stories, body.id ?? body.storyId, '故事');
			state.stories = state.stories.filter((entry) => entry.id !== story.id);
			recordActivity(state, 'story.deleted', `${story.key} ${story.title}`, {}, at);
			return { ok: true, value: { deleted: { stories: 1 } }, changed: true };
		}

		/* ------------------------------------------------- research: personas */
		case 'create_persona':
		case 'persona_create': {
			const product = mustFind(state.products, body.productId ?? body.product?.productId, '产品');
			const name = requireText(body.name ?? body.persona?.name, '角色名称', 120);
			const ref = normalizeRef(body.ref ?? body.persona?.ref) || nextRef(state.personas.filter((entry) => entry.productId === product.id), 'P');
			if (state.personas.some((entry) => entry.productId === product.id && entry.ref === ref) === true) {
				throw new BadInput(`角色编号已存在：${ref}`, 'duplicate_ref');
			}
			const persona = {
				id: newId('prs'),
				productId: product.id,
				ref,
				name,
				context: textOf(body.context, 600),
				goals: normalizeLines(body.goals, 12),
				painPoints: normalizeLines(body.painPoints ?? body.pain_points, 12),
				createdAt: at,
				updatedAt: at
			};
			state.personas.push(persona);
			recordActivity(state, 'persona.created', `${persona.ref} ${persona.name}`, { productId: product.id }, at);
			return { ok: true, value: { persona }, changed: true };
		}
		case 'update_persona':
		case 'persona_update': {
			const persona = mustFind(state.personas, body.id, '角色');
			if (body.name !== undefined) persona.name = requireText(body.name, '角色名称', 120);
			if (body.ref !== undefined) persona.ref = normalizeRef(body.ref);
			if (body.context !== undefined) persona.context = textOf(body.context, 600);
			if (body.goals !== undefined) persona.goals = normalizeLines(body.goals, 12);
			if (body.painPoints !== undefined || body.pain_points !== undefined) persona.painPoints = normalizeLines(body.painPoints ?? body.pain_points, 12);
			persona.updatedAt = at;
			recordActivity(state, 'persona.updated', `${persona.ref} ${persona.name}`, { productId: persona.productId }, at);
			return { ok: true, value: { persona }, changed: true };
		}
		case 'delete_persona':
		case 'persona_delete': {
			const persona = mustFind(state.personas, body.id, '角色');
			state.personas = state.personas.filter((entry) => entry.id !== persona.id);
			recordActivity(state, 'persona.deleted', `${persona.ref} ${persona.name}`, {}, at);
			return { ok: true, value: { deleted: { personas: 1 } }, changed: true };
		}

		/* -------------------------------------------------- research: sources */
		case 'create_source':
		case 'source_create': {
			const product = mustFind(state.products, body.productId ?? body.source?.productId, '产品');
			const title = requireText(body.title ?? body.source?.title, '来源标题', 300);
			const ref = normalizeRef(body.ref ?? body.source?.ref) || nextRef(state.sources.filter((entry) => entry.productId === product.id), 'SRC');
			if (state.sources.some((entry) => entry.productId === product.id && entry.ref === ref) === true) {
				throw new BadInput(`来源编号已存在：${ref}`, 'duplicate_ref');
			}
			const source = {
				id: newId('src'),
				productId: product.id,
				ref,
				title,
				url: textOf(body.url, 400),
				publisher: textOf(body.publisher, 160),
				publishedAt: textOf(body.publishedAt ?? body.published_at, 40),
				usedFor: textOf(body.usedFor ?? body.used_for, 600),
				createdAt: at,
				updatedAt: at
			};
			state.sources.push(source);
			recordActivity(state, 'source.created', `${source.ref} ${source.title}`, { productId: product.id }, at);
			return { ok: true, value: { source }, changed: true };
		}
		case 'update_source':
		case 'source_update': {
			const source = mustFind(state.sources, body.id, '来源');
			if (body.title !== undefined) source.title = requireText(body.title, '来源标题', 300);
			if (body.ref !== undefined) source.ref = normalizeRef(body.ref);
			if (body.url !== undefined) source.url = textOf(body.url, 400);
			if (body.publisher !== undefined) source.publisher = textOf(body.publisher, 160);
			if (body.publishedAt !== undefined || body.published_at !== undefined) source.publishedAt = textOf(body.publishedAt ?? body.published_at, 40);
			if (body.usedFor !== undefined || body.used_for !== undefined) source.usedFor = textOf(body.usedFor ?? body.used_for, 600);
			source.updatedAt = at;
			recordActivity(state, 'source.updated', `${source.ref} ${source.title}`, { productId: source.productId }, at);
			return { ok: true, value: { source }, changed: true };
		}
		case 'delete_source':
		case 'source_delete': {
			const source = mustFind(state.sources, body.id, '来源');
			state.sources = state.sources.filter((entry) => entry.id !== source.id);
			recordActivity(state, 'source.deleted', `${source.ref} ${source.title}`, {}, at);
			return { ok: true, value: { deleted: { sources: 1 } }, changed: true };
		}

		/* ------------------------------------------------- research: features */
		case 'create_feature':
		case 'feature_create': {
			const product = mustFind(state.products, body.productId ?? body.feature?.productId, '产品');
			const name = requireText(body.name ?? body.feature?.name, '能力组名称', 120);
			const ref = normalizeRef(body.ref ?? body.feature?.ref) || nextRef(state.features.filter((entry) => entry.productId === product.id), 'F');
			if (state.features.some((entry) => entry.productId === product.id && entry.ref === ref) === true) {
				throw new BadInput(`能力组编号已存在：${ref}`, 'duplicate_ref');
			}
			const feature = {
				id: newId('ftr'),
				productId: product.id,
				ref,
				category: textOf(body.category, 80),
				name,
				tier: textOf(body.tier, 60),
				tierNote: textOf(body.tierNote ?? body.tier_note, 400),
				capability: textOf(body.capability, 2000),
				userTrigger: textOf(body.userTrigger ?? body.user_trigger, 600),
				userPain: textOf(body.userPain ?? body.user_pain, 800),
				jtbd: {
					when: textOf(body.jtbd?.when, 400),
					iWantTo: textOf(body.jtbd?.iWantTo ?? body.jtbd?.i_want_to, 400),
					soICan: textOf(body.jtbd?.soICan ?? body.jtbd?.so_i_can, 400),
					functionalJob: textOf(body.jtbd?.functionalJob ?? body.jtbd?.functional_job, 400),
					emotionalJob: textOf(body.jtbd?.emotionalJob ?? body.jtbd?.emotional_job, 400),
					socialJob: textOf(body.jtbd?.socialJob ?? body.jtbd?.social_job, 400)
				},
				productMotivation: textOf(body.productMotivation ?? body.product_motivation, 800),
				userMotivation: textOf(body.userMotivation ?? body.user_motivation, 800),
				productGoal: textOf(body.productGoal ?? body.product_goal, 400),
				designPrinciples: normalizeLines(body.designPrinciples ?? body.design_principles, 12),
				createdAt: at,
				updatedAt: at
			};
			state.features.push(feature);
			recordActivity(state, 'feature.created', `${feature.ref} ${feature.name}`, { productId: product.id }, at);
			return { ok: true, value: { feature }, changed: true };
		}
		case 'update_feature':
		case 'feature_update': {
			const feature = mustFind(state.features, body.id, '能力组');
			const merged = { ...patch, ...body, id: undefined, action: undefined, patch: undefined };
			if (merged.name !== undefined) feature.name = requireText(merged.name, '能力组名称', 120);
			if (merged.ref !== undefined) feature.ref = normalizeRef(merged.ref);
			if (merged.category !== undefined) feature.category = textOf(merged.category, 80);
			if (merged.tier !== undefined) feature.tier = textOf(merged.tier, 60);
			if (merged.tierNote !== undefined || merged.tier_note !== undefined) feature.tierNote = textOf(merged.tierNote ?? merged.tier_note, 400);
			if (merged.capability !== undefined) feature.capability = textOf(merged.capability, 2000);
			if (merged.userTrigger !== undefined || merged.user_trigger !== undefined) feature.userTrigger = textOf(merged.userTrigger ?? merged.user_trigger, 600);
			if (merged.userPain !== undefined || merged.user_pain !== undefined) feature.userPain = textOf(merged.userPain ?? merged.user_pain, 800);
			if (isObject(merged.jtbd) === true) {
				feature.jtbd = {
					when: textOf(merged.jtbd.when ?? feature.jtbd.when, 400),
					iWantTo: textOf(merged.jtbd.iWantTo ?? merged.jtbd.i_want_to ?? feature.jtbd.iWantTo, 400),
					soICan: textOf(merged.jtbd.soICan ?? merged.jtbd.so_i_can ?? feature.jtbd.soICan, 400),
					functionalJob: textOf(merged.jtbd.functionalJob ?? merged.jtbd.functional_job ?? feature.jtbd.functionalJob, 400),
					emotionalJob: textOf(merged.jtbd.emotionalJob ?? merged.jtbd.emotional_job ?? feature.jtbd.emotionalJob, 400),
					socialJob: textOf(merged.jtbd.socialJob ?? merged.jtbd.social_job ?? feature.jtbd.socialJob, 400)
				};
			}
			if (merged.productMotivation !== undefined || merged.product_motivation !== undefined) feature.productMotivation = textOf(merged.productMotivation ?? merged.product_motivation, 800);
			if (merged.userMotivation !== undefined || merged.user_motivation !== undefined) feature.userMotivation = textOf(merged.userMotivation ?? merged.user_motivation, 800);
			if (merged.productGoal !== undefined || merged.product_goal !== undefined) feature.productGoal = textOf(merged.productGoal ?? merged.product_goal, 400);
			if (merged.designPrinciples !== undefined || merged.design_principles !== undefined) feature.designPrinciples = normalizeLines(merged.designPrinciples ?? merged.design_principles, 12);
			feature.updatedAt = at;
			recordActivity(state, 'feature.updated', `${feature.ref} ${feature.name}`, { productId: feature.productId }, at);
			return { ok: true, value: { feature }, changed: true };
		}
		case 'delete_feature':
		case 'feature_delete': {
			const feature = mustFind(state.features, body.id, '能力组');
			state.features = state.features.filter((entry) => entry.id !== feature.id);
			for (const story of state.stories) {
				if (story.featureRefs.includes(feature.ref) !== true) continue;
				story.featureRefs = story.featureRefs.filter((ref) => ref !== feature.ref);
			}
			recordActivity(state, 'feature.deleted', `${feature.ref} ${feature.name}`, {}, at);
			return { ok: true, value: { deleted: { features: 1 } }, changed: true };
		}

		/* ------------------------------------------------- research: insights */
		case 'create_insight':
		case 'insight_create': {
			const product = mustFind(state.products, body.productId ?? body.insight?.productId, '产品');
			const insightText = requireText(body.insight ?? body.text, '洞察内容', 1200);
			const ref = normalizeRef(body.ref ?? body.insight?.ref) || nextRef(state.insights.filter((entry) => entry.productId === product.id), 'I');
			if (state.insights.some((entry) => entry.productId === product.id && entry.ref === ref) === true) {
				throw new BadInput(`洞察编号已存在：${ref}`, 'duplicate_ref');
			}
			const insight = {
				id: newId('ins'),
				productId: product.id,
				ref,
				insight: insightText,
				evidence: textOf(body.evidence, 1600),
				productImplication: textOf(body.productImplication ?? body.product_implication, 1200),
				createdAt: at,
				updatedAt: at
			};
			state.insights.push(insight);
			recordActivity(state, 'insight.created', `${insight.ref} ${insight.insight.slice(0, 40)}`, { productId: product.id }, at);
			return { ok: true, value: { insight }, changed: true };
		}
		case 'update_insight':
		case 'insight_update': {
			const insight = mustFind(state.insights, body.id, '洞察');
			if (body.insight !== undefined || body.text !== undefined) insight.insight = requireText(body.insight ?? body.text, '洞察内容', 1200);
			if (body.evidence !== undefined) insight.evidence = textOf(body.evidence, 1600);
			if (body.productImplication !== undefined || body.product_implication !== undefined) insight.productImplication = textOf(body.productImplication ?? body.product_implication, 1200);
			if (body.ref !== undefined) insight.ref = normalizeRef(body.ref);
			insight.updatedAt = at;
			recordActivity(state, 'insight.updated', `${insight.ref}`, { productId: insight.productId }, at);
			return { ok: true, value: { insight }, changed: true };
		}
		case 'delete_insight':
		case 'insight_delete': {
			const insight = mustFind(state.insights, body.id, '洞察');
			state.insights = state.insights.filter((entry) => entry.id !== insight.id);
			recordActivity(state, 'insight.deleted', `${insight.ref}`, {}, at);
			return { ok: true, value: { deleted: { insights: 1 } }, changed: true };
		}

		/* --------------------------------------------------- planning: themes */
		case 'create_theme':
		case 'theme_create': {
			const project = mustFind(state.projects, body.projectId ?? body.theme?.projectId, '项目');
			const name = requireText(body.name ?? body.theme?.name, '主题名称', 160);
			const ref = normalizeRef(body.ref ?? body.theme?.ref) || nextRef(state.themes.filter((entry) => entry.projectId === project.id), 'TH');
			if (state.themes.some((entry) => entry.projectId === project.id && entry.ref === ref) === true) {
				throw new BadInput(`主题编号已存在：${ref}`, 'duplicate_ref');
			}
			const theme = {
				id: newId('thm'),
				projectId: project.id,
				ref,
				name,
				rationale: textOf(body.rationale, 800),
				review: normalizeReview(body.review, 'needs_review'),
				createdAt: at,
				updatedAt: at
			};
			state.themes.push(theme);
			recordActivity(state, 'theme.created', `${theme.ref} ${theme.name}`, { projectId: project.id }, at);
			return { ok: true, value: { theme }, changed: true };
		}
		case 'update_theme':
		case 'theme_update': {
			const theme = mustFind(state.themes, body.id, '主题');
			if (body.name !== undefined || patch.name !== undefined) theme.name = requireText(body.name ?? patch.name, '主题名称', 160);
			if (body.rationale !== undefined || patch.rationale !== undefined) theme.rationale = textOf(body.rationale ?? patch.rationale, 800);
			if (body.ref !== undefined) theme.ref = normalizeRef(body.ref);
			theme.updatedAt = at;
			recordActivity(state, 'theme.updated', `${theme.ref} ${theme.name}`, { projectId: theme.projectId }, at);
			return { ok: true, value: { theme }, changed: true };
		}
		case 'delete_theme':
		case 'theme_delete': {
			const theme = mustFind(state.themes, body.id, '主题');
			state.themes = state.themes.filter((entry) => entry.id !== theme.id);
			for (const epic of state.epics) {
				if (epic.themeRef === theme.ref) epic.themeRef = '';
			}
			for (const story of state.stories) {
				if (story.themeRef === theme.ref) story.themeRef = '';
			}
			recordActivity(state, 'theme.deleted', `${theme.ref} ${theme.name}`, {}, at);
			return { ok: true, value: { deleted: { themes: 1 } }, changed: true };
		}

		/* ---------------------------------------------------- planning: epics */
		case 'create_epic':
		case 'epic_create': {
			const project = mustFind(state.projects, body.projectId ?? body.epic?.projectId, '项目');
			const title = requireText(body.title ?? body.epic?.title ?? body.name, '史诗标题', 200);
			const ref = normalizeRef(body.ref ?? body.epic?.ref) || nextRef(state.epics.filter((entry) => entry.projectId === project.id), 'EP');
			if (state.epics.some((entry) => entry.projectId === project.id && entry.ref === ref) === true) {
				throw new BadInput(`史诗编号已存在：${ref}`, 'duplicate_ref');
			}
			const epic = {
				id: newId('epc'),
				projectId: project.id,
				ref,
				title,
				desiredOutcome: textOf(body.desiredOutcome ?? body.desired_outcome, 1200),
				themeRef: normalizeRef(body.themeRef ?? body.theme_id ?? body.theme),
				childStoryRefs: normalizeRefs(body.childStoryRefs ?? body.child_story_ids ?? body.storyRefs),
				decompositionStatus: EPIC_DECOMPOSITION.includes(body.decompositionStatus) ? body.decompositionStatus : 'not_decomposed',
				decompositionNote: textOf(body.decompositionNote ?? body.decomposition_note, 1200),
				review: normalizeReview(body.review, 'needs_review'),
				createdAt: at,
				updatedAt: at
			};
			state.epics.push(epic);
			recordActivity(state, 'epic.created', `${epic.ref} ${epic.title}`, { projectId: project.id }, at);
			return { ok: true, value: { epic }, changed: true };
		}
		case 'update_epic':
		case 'epic_update': {
			const epic = mustFind(state.epics, body.id, '史诗');
			const merged = { ...patch, ...body, id: undefined, action: undefined, patch: undefined };
			const previousTitle = epic.title;
			if (merged.title !== undefined || merged.name !== undefined) epic.title = requireText(merged.title ?? merged.name, '史诗标题', 200);
			if (merged.desiredOutcome !== undefined || merged.desired_outcome !== undefined) epic.desiredOutcome = textOf(merged.desiredOutcome ?? merged.desired_outcome, 1200);
			if (merged.themeRef !== undefined || merged.theme_id !== undefined || merged.theme !== undefined) epic.themeRef = normalizeRef(merged.themeRef ?? merged.theme_id ?? merged.theme);
			if (merged.childStoryRefs !== undefined || merged.child_story_ids !== undefined) epic.childStoryRefs = normalizeRefs(merged.childStoryRefs ?? merged.child_story_ids);
			if (merged.decompositionStatus !== undefined || merged.decomposition_status !== undefined) {
				const status = merged.decompositionStatus ?? merged.decomposition_status;
				if (EPIC_DECOMPOSITION.includes(status) === true) epic.decompositionStatus = status;
			}
			if (merged.decompositionNote !== undefined || merged.decomposition_note !== undefined) epic.decompositionNote = textOf(merged.decompositionNote ?? merged.decomposition_note, 1200);
			if (merged.ref !== undefined) epic.ref = normalizeRef(merged.ref);
			epic.updatedAt = at;
			// `story.epic` is a denormalised label used by board swimlanes; keep it
			// in step when the epic is renamed so a swimlane never shows a stale name.
			if (epic.title !== previousTitle) {
				for (const story of state.stories) {
					if (story.projectId === epic.projectId && story.epicRef === epic.ref) story.epic = epic.title;
				}
			}
			recordActivity(state, 'epic.updated', `${epic.ref} ${epic.title}`, { projectId: epic.projectId }, at);
			return { ok: true, value: { epic }, changed: true };
		}
		case 'delete_epic':
		case 'epic_delete': {
			const epic = mustFind(state.epics, body.id, '史诗');
			state.epics = state.epics.filter((entry) => entry.id !== epic.id);
			for (const story of state.stories) {
				if (story.epicRef !== epic.ref) continue;
				story.epicRef = '';
				if (story.epic === epic.title) story.epic = '';
			}
			recordActivity(state, 'epic.deleted', `${epic.ref} ${epic.title}`, {}, at);
			return { ok: true, value: { deleted: { epics: 1 } }, changed: true };
		}

		/* ------------------------------------------------- planning: journeys */
		case 'create_journey':
		case 'journey_create': {
			const project = mustFind(state.projects, body.projectId ?? body.journey?.projectId, '项目');
			const journey = normalizeJourney(body.journey ?? body);
			if (journey.ref === '') journey.ref = nextRef(state.journeys.filter((entry) => entry.projectId === project.id), 'J');
			if (state.journeys.some((entry) => entry.projectId === project.id && entry.ref === journey.ref) === true) {
				throw new BadInput(`旅程编号已存在：${journey.ref}`, 'duplicate_ref');
			}
			if (journey.stages.length === 0) throw new BadInput('旅程至少需要一个阶段', 'missing_stages');
			const record = { id: newId('jrn'), projectId: project.id, ...journey, createdAt: at, updatedAt: at };
			state.journeys.push(record);
			recordActivity(state, 'journey.created', `${record.ref}`, { projectId: project.id }, at);
			return { ok: true, value: { journey: record }, changed: true };
		}
		case 'update_journey':
		case 'journey_update': {
			const journey = mustFind(state.journeys, body.id, '旅程');
			const merged = normalizeJourney({ ...journey, ...body });
			Object.assign(journey, merged);
			journey.updatedAt = at;
			recordActivity(state, 'journey.updated', `${journey.ref}`, { projectId: journey.projectId }, at);
			return { ok: true, value: { journey }, changed: true };
		}
		case 'delete_journey':
		case 'journey_delete': {
			const journey = mustFind(state.journeys, body.id, '旅程');
			state.journeys = state.journeys.filter((entry) => entry.id !== journey.id);
			state.storyMaps = state.storyMaps.filter((map) => map.journeyRef !== journey.ref || map.projectId !== journey.projectId);
			for (const story of state.stories) {
				if (story.projectId === journey.projectId && story.journeyRef === journey.ref) {
					story.journeyRef = '';
					story.stageRef = '';
				}
			}
			recordActivity(state, 'journey.deleted', `${journey.ref}`, {}, at);
			return { ok: true, value: { deleted: { journeys: 1 } }, changed: true };
		}

		/* --------------------------------------------- planning: impact map */
		case 'set_impact_map':
		case 'impact_map_set': {
			const project = mustFind(state.projects, body.projectId ?? body.impactMap?.projectId, '项目');
			const impactMap = normalizeImpactMap(body.impactMap ?? body);
			project.impactMap = impactMap;
			project.updatedAt = at;
			recordActivity(state, 'project.impact_updated', project.name, { projectId: project.id }, at);
			return { ok: true, value: { project, impactMap }, changed: true };
		}

		/* ------------------------------------------------------- review flow */
		case 'review_story': {
			const story = storyOfInput(state, body);
			const decision = textOf(body.decision ?? body.status, 40).toLowerCase();
			story.review = reviewedRecord(story.review, decision, body, at);
			if (decision === 'approve' && READINESS_STATES.indexOf(story.readiness) < READINESS_STATES.indexOf('refined')) {
				story.readiness = 'refined';
			}
			story.updatedAt = at;
			recordActivity(state, `story.${story.review.status}`, `${story.key} ${story.title}`, {
				projectId: story.projectId,
				boardId: story.boardId,
				storyId: story.id
			}, at);
			return { ok: true, value: { story }, warnings: storyWarnings(state, story), changed: true };
		}
		case 'review_epic': {
			const epic = mustFind(state.epics, body.id, '史诗');
			const decision = textOf(body.decision ?? body.status, 40).toLowerCase();
			epic.review = reviewedRecord(epic.review, decision, body, at);
			epic.updatedAt = at;
			recordActivity(state, `epic.${epic.review.status}`, `${epic.ref} ${epic.title}`, { projectId: epic.projectId }, at);
			return { ok: true, value: { epic }, changed: true };
		}
		case 'review_theme': {
			const theme = mustFind(state.themes, body.id, '主题');
			const decision = textOf(body.decision ?? body.status, 40).toLowerCase();
			theme.review = reviewedRecord(theme.review, decision, body, at);
			theme.updatedAt = at;
			recordActivity(state, `theme.${theme.review.status}`, `${theme.ref} ${theme.name}`, { projectId: theme.projectId }, at);
			return { ok: true, value: { theme }, changed: true };
		}
		case 'set_readiness':
		case 'story_readiness': {
			const story = storyOfInput(state, body);
			const readiness = textOf(body.readiness, 40);
			if (READINESS_STATES.includes(readiness) !== true) throw new BadInput(`未知精化状态：${readiness}`);
			story.readiness = readiness;
			story.updatedAt = at;
			recordActivity(state, 'story.refined', `${story.key} ${story.title}`, { storyId: story.id, readiness }, at);
			return { ok: true, value: { story }, warnings: storyWarnings(state, story), changed: true };
		}

		/* ------------------------------------------------------- artifact import */
		case 'import_artifact':
		case 'artifact_import':
		case 'import_research':
		case 'import_planning': {
			return importArtifact(state, body, { clock, at });
		}

		/* --------------------------------------------------------------- import */
		case 'import_stories':
		case 'story_import':
		case 'import': {
			return importStories(state, body, { clock, at });
		}

		/* -------------------------------------------------------- orphan sweep */
		case 'purge_orphans':
		case 'orphans_purge': {
			// Documents written before the cascade fix (or edited by hand) can hold
			// rows whose owner is gone. They are unreachable from every view, so
			// sweeping them is safe; report exactly what was removed.
			const counts = purgeOrphans(state);
			const removed = Object.values(counts).reduce((sum, value) => sum + value, 0);
			if (removed > 0) recordActivity(state, 'store.orphans_purged', String(removed), {}, at);
			return { ok: true, value: { purged: counts, total: removed }, changed: removed > 0 };
		}

		/* ---------------------------------------------------------------- reset */
		case 'reset_store':
		case 'reset':
		case 'store_reset': {
			state.products = [];
			state.sources = [];
			state.personas = [];
			state.features = [];
			state.insights = [];
			state.projects = [];
			state.journeys = [];
			state.storyMaps = [];
			state.themes = [];
			state.epics = [];
			state.boards = [];
			state.stories = [];
			state.activity = [];
			if (body.seedDemo === false) {
				return { ok: true, value: { reset: true, seeded: false }, changed: true };
			}
			const result = seedDemo(state, { clock, at });
			return { ...result, value: { reset: true, seeded: true, ...result.value } };
		}

		/* ----------------------------------------------------------------- demo */
		case 'seed_demo':
		case 'demo_seed': {
			if (state.products.some((entry) => entry.key === 'DIDI') === true && body.force !== true) {
				return { ok: true, value: { created: false, reason: 'demo product DIDI already exists' }, changed: false };
			}
			return seedDemo(state, { clock, at });
		}

		default:
			throw new BadInput(`未知 action：${rawAction}`);
	}
}

/** Normalize a board WIP override map. */
function normalizeWip(value) {
	const wip = {};
	if (isObject(value) !== true) return wip;
	for (const status of STATUSES) {
		if (status.wip === null) continue;
		const limit = value[status.id];
		if (limit === null) {
			wip[status.id] = null;
			continue;
		}
		if (typeof limit === 'number' && Number.isFinite(limit) === true && limit >= 0) wip[status.id] = Math.min(20, Math.trunc(limit));
	}
	return wip;
}

/**
 * Import stories from an inline array or a Markdown document. Both paths feed
 * the same normalized shape; an existing story with the same key or title is
 * updated instead of duplicated, so re-importing a refined document is safe.
 */
function importStories(state, body, { clock, at }) {
	const projectTargeted = body.projectId !== undefined
		|| body.projectKey !== undefined
		|| body.projectName !== undefined
		|| isObject(body.project);
	if (projectTargeted !== true) {
		throw new BadInput('import 需要 projectId、projectKey 或 projectName（不会只创建产品）');
	}
	// Product code links / metadata may arrive flat (repoUrl/localPath/description/color)
	// or nested under `product`; the reverse-engineering import uses the flat form so the
	// created product is linked to the checkout it was derived from.
	const code = { ...productCodeOf(body.product), ...productCodeOf(body) };
	const productColor = PRODUCT_COLORS.includes(body.productColor ?? body.color)
		? body.productColor ?? body.color
		: 'blue';
	const productDescription = body.productDescription ?? body.description;

	let product;
	if (body.productId !== undefined) product = mustFind(state.products, body.productId, '产品');
	else if (body.productKey !== undefined) product = state.products.find((entry) => entry.key === textOf(body.productKey, 16).toUpperCase());
	else if (body.productName !== undefined) product = state.products.find((entry) => entry.name === textOf(body.productName, 80));

	let project;
	const projectId = body.projectId;
	if (projectId !== undefined) project = mustFind(state.projects, projectId, '项目');
	else if (body.projectKey !== undefined) {
		project = state.projects.find((entry) => entry.key === textOf(body.projectKey, 16).toUpperCase() && (product === undefined || entry.productId === product.id));
	} else if (body.projectName !== undefined) {
		project = state.projects.find((entry) => entry.name === textOf(body.projectName, 80) && (product === undefined || entry.productId === product.id));
	}
	if (product === undefined && project !== undefined) product = state.products.find((entry) => entry.id === project.productId);

	if (product === undefined && (body.productName !== undefined || body.productKey !== undefined)) {
		const name = requireText(body.productName, '产品名称', 80);
		product = {
			id: newId('prd'),
			key: uniqueKey(state.products, keyOf(body.productKey, name, 'PRD')),
			name,
			description: textOf(productDescription, 400),
			color: productColor,
			repoUrl: code.repoUrl ?? '',
			localPath: code.localPath ?? '',
			...productResearchFields(),
			createdAt: at,
			updatedAt: at
		};
		state.products.push(product);
		recordActivity(state, 'product.created', product.name, { productId: product.id }, at);
	} else if (product === undefined && isObject(body.product) === true) {
		const name = requireText(body.product.name, '产品名称', 80);
		product = {
			id: newId('prd'),
			key: uniqueKey(state.products, keyOf(body.product.key, name, 'PRD')),
			name,
			description: textOf(body.product.description, 400),
			color: PRODUCT_COLORS.includes(body.product.color) ? body.product.color : 'blue',
			repoUrl: code.repoUrl ?? '',
			localPath: code.localPath ?? '',
			...productResearchFields(),
			createdAt: at,
			updatedAt: at
		};
		state.products.push(product);
		recordActivity(state, 'product.created', product.name, { productId: product.id }, at);
	}

	// Backfill code links on a product that already existed: re-running the
	// reverse-engineering import against the same checkout links the product
	// instead of failing or duplicating. Only empty fields are filled, so an
	// explicit edit always wins over an import.
	if (product !== undefined && (code.repoUrl !== undefined || code.localPath !== undefined)) {
		let filled = false;
		if (code.repoUrl !== undefined && code.repoUrl !== '' && product.repoUrl === '') {
			product.repoUrl = code.repoUrl;
			filled = true;
		}
		if (code.localPath !== undefined && code.localPath !== '' && product.localPath === '') {
			product.localPath = code.localPath;
			filled = true;
		}
		if (filled === true) {
			product.updatedAt = at;
			recordActivity(state, 'product.updated', product.name, { productId: product.id }, at);
		}
	}

	if (project === undefined && (body.projectName !== undefined || body.projectKey !== undefined || isObject(body.project) === true)) {
		if (product === undefined) throw new BadInput('创建项目需要 productId、productName 或 project 所属产品');
		const source = isObject(body.project) ? body.project : body;
		const name = requireText(source.name ?? body.projectName, '项目名称', 80);
		project = {
			id: newId('prj'),
			productId: product.id,
			key: uniqueKey(state.projects, keyOf(source.key ?? body.projectKey, name, 'PRJ')),
			name,
			description: textOf(source.description, 600),
			objective: textOf(source.objective, 300),
			startDate: textOf(source.startDate, 20),
			endDate: textOf(source.endDate, 20),
			status: 'active',
			...projectPlanningFields(),
			createdAt: at,
			updatedAt: at
		};
		state.projects.push(project);
		recordActivity(state, 'project.created', project.name, { productId: product.id, projectId: project.id }, at);
	}
	if (project === undefined) throw new BadInput('import 需要 projectId、projectKey 或 projectName');

	let board;
	if (body.boardId !== undefined && body.boardId !== null && body.boardId !== '') {
		board = boardInProject(state, body.boardId, project.id);
	} else {
		// A project import must always land on a real board so the user can click
		// the project and see a kanban. When the caller omits `boardName`, derive
		// one from the project name (falling back to a generic label) instead of
		// silently dumping every story into the un-boarded backlog.
		const boardName = textOf(body.boardName, 80) !== ''
			? textOf(body.boardName, 80)
			: (project.name !== '' ? project.name : '产品现状梳理');
		board = state.boards.find((entry) => entry.projectId === project.id && entry.name === boardName);
		if (board === undefined) {
			board = {
				id: newId('brd'),
				projectId: project.id,
				name: boardName,
				goal: textOf(body.boardGoal, 300),
				startDate: textOf(body.startDate, 20),
				endDate: textOf(body.endDate, 20),
				status: 'active',
				wip: {},
				createdAt: at,
				updatedAt: at
			};
			state.boards.push(board);
			recordActivity(state, 'board.created', board.name, { projectId: project.id, boardId: board.id }, at);
		}
	}

	const input = Array.isArray(body.stories) === true
		? body.stories
		: typeof body.markdown === 'string' && body.markdown.trim() !== ''
			? parseStoriesMarkdown(body.markdown)
			: [];
	if (input.length === 0) throw new BadInput('没有可导入的故事：传 stories 数组或 markdown 文本');

	const defaultStatus = statusOf(body.defaultStatus) ?? (board === undefined ? 'backlog' : 'todo');
	const created = [];
	const updated = [];
	const warnings = [];
	for (const raw of input) {
		if (isObject(raw) !== true) continue;
		const key = normalizeStoryKey(raw.key ?? raw.id ?? raw.code);
		const title = textOf(raw.title ?? raw.name, 200);
		if (title === '' && key === undefined) continue;
		const existing = state.stories.find((entry) => entry.projectId === project.id && (
			(key !== undefined && entry.key === key) || (title !== '' && entry.title.toLowerCase() === title.toLowerCase())
		));
		if (existing !== undefined) {
			const before = existing.updatedAt;
			if (title !== '') existing.title = title;
			patchStory(state, existing, {
				asA: raw.asA ?? raw.role,
				iWant: raw.iWant ?? raw.want ?? raw.feature,
				soThat: raw.soThat ?? raw.value ?? raw.benefit,
				acceptanceCriteria: raw.acceptanceCriteria ?? raw.ac ?? raw.criteria,
				priority: raw.priority,
				estimate: raw.estimate ?? raw.points ?? raw.sp,
				assignee: raw.assignee ?? raw.owner,
				epic: raw.epic,
				tags: raw.tags,
				status: raw.status,
				blocked: raw.blocked,
				blockedReason: raw.blockedReason
			}, clock);
			if (existing.updatedAt === before) existing.updatedAt = clock();
			updated.push(existing);
		} else {
			const story = buildStory(state, {
				...raw,
				title,
				key: key,
				projectId: project.id,
				boardId: board?.id ?? null,
				status: raw.status ?? defaultStatus
			}, { projectId: project.id, boardId: board?.id ?? null, status: defaultStatus }, clock);
			state.stories.push(story);
			created.push(story);
		}
	}
	recordActivity(state, 'story.imported', `${String(created.length)} 新增 / ${String(updated.length)} 更新 · ${project.name}`, {
		productId: product?.id,
		projectId: project.id,
		boardId: board?.id
	}, at);
	if (board !== undefined) warnings.push(...wipWarnings(state, board.id));
	return {
		ok: true,
		value: {
			product,
			project,
			board: board ?? null,
			created: created.length,
			updated: updated.length,
			stories: [...created, ...updated].map((story) => ({ id: story.id, key: story.key, title: story.title, status: story.status }))
		},
		warnings,
		changed: created.length > 0 || updated.length > 0
	};
}

/* -------------------------------------------------------------------------- */
/* Product-discovery artifact import                                          */
/* -------------------------------------------------------------------------- */

/** Copy only defined, non-empty values onto a target record. */
function assignDefined(target, source) {
	for (const [key, value] of Object.entries(source)) {
		if (value === undefined || value === null) continue;
		if (typeof value === 'string' && value === '') continue;
		if (Array.isArray(value) && value.length === 0) continue;
		target[key] = value;
	}
	return target;
}

/** Resolve the product an artifact describes, creating it when needed. */
function resolveArtifactProduct(state, plan, options, at) {
	let product = options.productId !== '' ? mustFind(state.products, options.productId, '产品') : undefined;
	const name = options.productName !== '' ? options.productName : plan.product.name;
	if (product === undefined && name !== '') product = state.products.find((entry) => entry.name === name);
	if (product !== undefined) return product;
	if (name === '') throw new BadInput('需要 productId、productName，或产物里的 product.name');
	product = {
		id: newId('prd'),
		key: uniqueKey(state.products, keyOf(options.productKey, name, 'PRD')),
		name,
		description: '',
		color: PRODUCT_COLORS.includes(options.color) ? options.color : 'blue',
		repoUrl: options.repoUrl ?? '',
		localPath: options.localPath ?? '',
		...productResearchFields(),
		createdAt: at,
		updatedAt: at
	};
	state.products.push(product);
	recordActivity(state, 'product.created', product.name, { productId: product.id }, at);
	return product;
}

/** Resolve the project an artifact describes, creating it when needed. */
function resolveArtifactProject(state, product, options, defaultName, at) {
	if (options.projectId !== '') {
		const project = mustFind(state.projects, options.projectId, '项目');
		return project;
	}
	const name = options.projectName !== '' ? options.projectName : defaultName;
	const existing = state.projects.find((entry) => entry.productId === product.id && entry.name === name);
	if (existing !== undefined) return existing;
	// One product, one default project. When the caller names a project, honour
	// it (creating it if missing). When the caller names none, land the artifact
	// in the project the product already has instead of quietly growing a
	// second one — research + planning used to create "产品发现" + "产品规划"
	// for the same product and it read as a bug.
	if (options.projectName === '') {
		const owned = state.projects.filter((entry) => entry.productId === product.id);
		if (owned.length > 0) return owned[0];
	}
	const project = {
		id: newId('prj'),
		productId: product.id,
		key: uniqueKey(state.projects, keyOf(options.projectKey, name, 'PRJ')),
		name,
		description: '',
		objective: '',
		startDate: '',
		endDate: '',
		status: 'active',
		...projectPlanningFields(),
		createdAt: at,
		updatedAt: at
	};
	state.projects.push(project);
	recordActivity(state, 'project.created', project.name, { productId: product.id, projectId: project.id }, at);
	return project;
}

/** Find or create one ref-scoped record; returns `{ row, created }`. */
function upsertByRef(list, scopeKey, scopeValue, ref, make, at) {
	let row = list.find((entry) => entry[scopeKey] === scopeValue && entry.ref === ref);
	if (row !== undefined) return { row, created: false };
	row = { ...make(), [scopeKey]: scopeValue, ref, createdAt: at, updatedAt: at };
	list.push(row);
	return { row, created: true };
}

/** Apply a product-research.json plan. */
function applyResearchPlan(state, plan, options, at) {
	const product = resolveArtifactProduct(state, plan, options, at);
	assignDefined(product, {
		positioning: plan.product.positioning,
		publisher: plan.product.publisher,
		platform: plan.product.platform,
		currentVersion: plan.product.currentVersion,
		versionReleasedAt: plan.product.versionReleasedAt,
		researchAsOf: plan.product.researchAsOf,
		homepage: plan.product.homepage === '' ? '' : normalizeRepoUrl(plan.product.homepage)
	});
	assignDefined(product.researchNotes, plan.researchNotes);
	assignDefined(product.productJtbd, plan.productJtbd);
	product.updatedAt = at;

	const stats = { personas: 0, features: 0, insights: 0, sources: 0, stories: 0, updated: 0 };

	for (const persona of plan.personas) {
		const { row, created } = upsertByRef(state.personas, 'productId', product.id, persona.ref, () => ({
			id: newId('prs'),
			name: persona.name,
			context: persona.context,
			goals: persona.goals,
			painPoints: persona.painPoints
		}), at);
		if (created === true) {
			stats.personas += 1;
			recordActivity(state, 'persona.created', `${row.ref} ${row.name}`, { productId: product.id }, at);
		} else {
			stats.updated += 1;
			assignDefined(row, { name: persona.name, context: persona.context, goals: persona.goals, painPoints: persona.painPoints });
			row.updatedAt = at;
		}
	}

	for (const source of plan.sources) {
		const { row, created } = upsertByRef(state.sources, 'productId', product.id, source.ref, () => ({
			id: newId('src'),
			title: source.title,
			url: source.url,
			publisher: source.publisher,
			publishedAt: source.publishedAt,
			usedFor: source.usedFor
		}), at);
		if (created === true) stats.sources += 1;
		else {
			stats.updated += 1;
			assignDefined(row, { title: source.title, url: source.url, publisher: source.publisher, publishedAt: source.publishedAt, usedFor: source.usedFor });
			row.updatedAt = at;
		}
	}

	for (const feature of plan.features) {
		const { row, created } = upsertByRef(state.features, 'productId', product.id, feature.ref, () => ({
			id: newId('ftr'),
			category: feature.category,
			name: feature.name,
			tier: feature.tier,
			tierNote: feature.tierNote,
			capability: feature.capability,
			userTrigger: feature.userTrigger,
			userPain: feature.userPain,
			jtbd: feature.jtbd,
			productMotivation: feature.productMotivation,
			userMotivation: feature.userMotivation,
			productGoal: feature.productGoal,
			designPrinciples: feature.designPrinciples
		}), at);
		if (created === true) stats.features += 1;
		else {
			stats.updated += 1;
			assignDefined(row, {
				category: feature.category,
				name: feature.name,
				tier: feature.tier,
				tierNote: feature.tierNote,
				capability: feature.capability,
				userTrigger: feature.userTrigger,
				userPain: feature.userPain,
				productMotivation: feature.productMotivation,
				userMotivation: feature.userMotivation,
				productGoal: feature.productGoal,
				designPrinciples: feature.designPrinciples
			});
			assignDefined(row.jtbd, feature.jtbd);
			row.updatedAt = at;
		}
	}

	for (const insight of plan.insights) {
		const { row, created } = upsertByRef(state.insights, 'productId', product.id, insight.ref, () => ({
			id: newId('ins'),
			insight: insight.insight,
			evidence: insight.evidence,
			productImplication: insight.productImplication
		}), at);
		if (created === true) stats.insights += 1;
		else {
			stats.updated += 1;
			assignDefined(row, { insight: insight.insight, evidence: insight.evidence, productImplication: insight.productImplication });
			row.updatedAt = at;
		}
	}

	// Initial user stories need a project to live in. A product starts with one
	// project (created here when none exists); discovery stories stay in its
	// backlog and are never committed to a board.
	const project = plan.stories.length === 0
		? undefined
		: resolveArtifactProject(state, product, options, product.name, at);

	for (const story of plan.stories) {
		const result = upsertArtifactStory(state, project, story, options, at, 'discovery');
		stats.stories += result.created === true ? 1 : 0;
		if (result.created !== true) stats.updated += 1;
	}

	recordActivity(state, 'artifact.research', `${product.name} · 研究`, { productId: product.id, projectId: project?.id }, at);
	return {
		kind: RESEARCH_ARTIFACT,
		product,
		project: project ?? null,
		created: stats,
		pendingReview: 0
	};
}

/**
 * Create or refresh one story from an artifact. Delivery progress belongs to the
 * team: an existing story keeps its status, board and review decision, and only
 * the artifact-owned fields are refreshed.
 */
function upsertArtifactStory(state, project, story, options, at, stage) {
	const ref = normalizeRef(story.ref);
	// Discovery stories belong to the product, not one project of it. When the
	// same research artifact is re-imported into another project (the classic
	// "产品发现" → real project correction), move the existing row instead of
	// cloning the whole discovery backlog into the new project.
	const productIdOf = (projectId) => state.projects.find((entry) => entry.id === projectId)?.productId ?? '';
	const discoveryProductId = stage === 'discovery' ? productIdOf(project.id) : '';
	const sameProductDiscovery = (entry) => discoveryProductId !== ''
		&& entry.stage === 'discovery'
		&& productIdOf(entry.projectId) === discoveryProductId;
	let row = state.stories.find((entry) => entry.projectId === project.id && entry.ref === ref);
	if (row === undefined && ref !== '') {
		row = state.stories.find((entry) => (entry.projectId === project.id || sameProductDiscovery(entry)) && sameStoryKey(entry.key, keyFromRef(ref)));
	}
	if (row === undefined) {
		row = state.stories.find((entry) => entry.projectId === project.id && story.title !== '' && entry.title === story.title)
			?? state.stories.find((entry) => sameProductDiscovery(entry) && story.title !== '' && entry.title === story.title);
	}
	if (row !== undefined && row.projectId !== project.id && sameProductDiscovery(row) === true) {
		row.projectId = project.id;
		row.boardId = null;
	}
	const card = {
		title: story.title || story.statement || ref,
		asA: story.asA,
		iWant: story.iWant,
		soThat: story.soThat,
		statement: story.statement,
		acceptanceCriteria: story.acceptanceCriteria
	};
	const trace = {
		originRefs: story.originRefs,
		featureRefs: story.featureRefs ?? (story.featureRef ? [story.featureRef] : []),
		sourceRefs: story.sourceRefs,
		personaRef: story.personaRef,
		journeyRef: story.journeyRef,
		stageRef: story.stageRef,
		activityRef: story.activityRef,
		taskRef: story.taskRef,
		epicRef: story.epicRef,
		themeRef: story.themeRef,
		evidenceBasis: story.evidenceBasis,
		conversation: story.conversation,
		invest: story.invest,
		readiness: story.readiness,
		format: story.format
	};
	if (row !== undefined) {
		assignDefined(row, card);
		assignDefined(row, trace);
		if (row.ref === '') row.ref = ref;
		row.updatedAt = at;
		return { story: row, created: false };
	}
	const epic = state.epics.find((entry) => entry.projectId === project.id && entry.ref === normalizeRef(story.epicRef));
	row = {
		id: newId('us'),
		projectId: project.id,
		boardId: null,
		key: keyFromRef(ref) || nextStoryKey(state, project.id),
		ref,
		stage,
		format: story.format === 'job_story' ? 'job_story' : 'user_story',
		title: card.title,
		asA: card.asA ?? '',
		iWant: card.iWant ?? '',
		soThat: card.soThat ?? '',
		statement: card.statement ?? '',
		acceptanceCriteria: normalizeAcceptance(card.acceptanceCriteria),
		priority: priorityOf(story.priority) ?? null,
		estimate: null,
		assignee: '',
		epic: epic?.title ?? '',
		epicRef: normalizeRef(story.epicRef),
		themeRef: normalizeRef(story.themeRef),
		releaseRef: '',
		personaRef: normalizeRef(story.personaRef),
		featureRefs: normalizeRefs(story.featureRefs ?? (story.featureRef ? [story.featureRef] : [])),
		sourceRefs: normalizeRefs(story.sourceRefs),
		originRefs: normalizeRefs(story.originRefs),
		journeyRef: normalizeRef(story.journeyRef),
		stageRef: normalizeRef(story.stageRef),
		activityRef: normalizeRef(story.activityRef),
		taskRef: normalizeRef(story.taskRef),
		evidenceBasis: textOf(story.evidenceBasis, 60),
		conversation: normalizeConversation(story.conversation),
		invest: normalizeInvest(story.invest),
		readiness: READINESS_STATES.includes(story.readiness) ? story.readiness : 'draft',
		review: normalizeReview({ status: stage === 'discovery' ? 'draft' : story.reviewStatus }, 'needs_review'),
		tags: [],
		status: 'backlog',
		blocked: false,
		blockedReason: '',
		rank: nextRank(state, null, 'backlog'),
		createdAt: at,
		updatedAt: at
	};
	state.stories.push(row);
	return { story: row, created: true };
}

/** Apply an agile-planning.json plan. */
function applyPlanningPlan(state, plan, options, at) {
	const product = resolveArtifactProduct(state, plan, options, at);
	assignDefined(product, {
		publisher: plan.product.publisher,
		platform: plan.product.platform,
		currentVersion: plan.product.currentVersion
	});
	const project = resolveArtifactProject(state, product, options, product.name, at);
	assignDefined(project.planning, plan.planning);
	if (plan.actors.length > 0) project.actors = plan.actors;
	if (plan.impactMap !== null) project.impactMap = plan.impactMap;
	project.updatedAt = at;

	const stats = { themes: 0, epics: 0, journeys: 0, storyMaps: 0, stories: 0, boards: 0, updated: 0, missingRefs: 0 };

	for (const source of plan.sources) {
		const { row, created } = upsertByRef(state.sources, 'productId', product.id, source.ref, () => ({
			id: newId('src'),
			title: source.title,
			url: source.url,
			publisher: source.publisher,
			publishedAt: source.publishedAt,
			usedFor: source.usedFor
		}), at);
		if (created === true) stats.updated += 1;
		else {
			assignDefined(row, { title: source.title, url: source.url, publisher: source.publisher, publishedAt: source.publishedAt, usedFor: source.usedFor });
			row.updatedAt = at;
		}
	}

	for (const theme of plan.themes) {
		const { row, created } = upsertByRef(state.themes, 'projectId', project.id, theme.ref, () => ({
			id: newId('thm'),
			name: theme.name,
			rationale: theme.rationale,
			review: normalizeReview({ status: 'needs_review' }, 'needs_review')
		}), at);
		if (created === true) {
			stats.themes += 1;
			recordActivity(state, 'theme.created', `${row.ref} ${row.name}`, { projectId: project.id }, at);
		} else {
			stats.updated += 1;
			assignDefined(row, { name: theme.name, rationale: theme.rationale });
			row.updatedAt = at;
		}
	}

	for (const epic of plan.epics) {
		const { row, created } = upsertByRef(state.epics, 'projectId', project.id, epic.ref, () => ({
			id: newId('epc'),
			title: epic.title,
			desiredOutcome: epic.desiredOutcome,
			themeRef: epic.themeRef,
			childStoryRefs: epic.childStoryRefs,
			decompositionStatus: EPIC_DECOMPOSITION.includes(epic.decompositionStatus) ? epic.decompositionStatus : 'not_decomposed',
			decompositionNote: epic.decompositionNote,
			review: normalizeReview({ status: 'needs_review' }, 'needs_review')
		}), at);
		if (created === true) {
			stats.epics += 1;
			recordActivity(state, 'epic.created', `${row.ref} ${row.title}`, { projectId: project.id }, at);
		} else {
			stats.updated += 1;
			assignDefined(row, {
				title: epic.title,
				desiredOutcome: epic.desiredOutcome,
				themeRef: epic.themeRef,
				childStoryRefs: epic.childStoryRefs,
				decompositionStatus: epic.decompositionStatus,
				decompositionNote: epic.decompositionNote
			});
			row.updatedAt = at;
		}
	}

	for (const journey of plan.journeys) {
		const { row, created } = upsertByRef(state.journeys, 'projectId', project.id, journey.ref, () => ({
			id: newId('jrn'),
			personaRef: journey.personaRef,
			jobStatement: journey.jobStatement,
			scenario: journey.scenario,
			entryTrigger: journey.entryTrigger,
			exitOutcome: journey.exitOutcome,
			stages: journey.stages
		}), at);
		if (created === true) stats.journeys += 1;
		else {
			stats.updated += 1;
			assignDefined(row, {
				personaRef: journey.personaRef,
				jobStatement: journey.jobStatement,
				scenario: journey.scenario,
				entryTrigger: journey.entryTrigger,
				exitOutcome: journey.exitOutcome
			});
			if (journey.stages.length > 0) row.stages = journey.stages;
			row.updatedAt = at;
		}
	}

	for (const map of plan.storyMaps) {
		const { row, created } = upsertByRef(state.storyMaps, 'projectId', project.id, map.ref, () => ({
			id: newId('map'),
			journeyRef: map.journeyRef,
			backbone: map.backbone,
			releaseSlices: map.releaseSlices,
			walkingSkeleton: map.walkingSkeleton
		}), at);
		if (created === true) stats.storyMaps += 1;
		else {
			stats.updated += 1;
			assignDefined(row, { journeyRef: map.journeyRef });
			if (map.backbone.length > 0) row.backbone = map.backbone;
			if (map.releaseSlices.length > 0) row.releaseSlices = map.releaseSlices;
			if (map.walkingSkeleton !== null) row.walkingSkeleton = map.walkingSkeleton;
			row.updatedAt = at;
		}
	}

	for (const story of plan.stories) {
		const result = upsertArtifactStory(state, project, story, options, at, 'delivery');
		stats.stories += result.created === true ? 1 : 0;
		if (result.created !== true) stats.updated += 1;
	}

	// Release slices become release boards: a slice is a horizontal cut that a
	// team can actually run. Board membership is idempotent by releaseRef, and a
	// story already on a board is never yanked off it by a re-import.
	for (const map of plan.storyMaps) {
		for (const slice of map.releaseSlices) {
			if (slice.ref === '') continue;
			let board = state.boards.find((entry) => entry.projectId === project.id && entry.releaseRef === slice.ref);
			if (board === undefined && options.createBoards !== false) {
				board = {
					id: newId('brd'),
					projectId: project.id,
					name: slice.name !== '' ? slice.name : slice.ref,
					goal: textOf(slice.intent, 300),
					startDate: '',
					endDate: '',
					status: 'active',
					kind: 'release',
					releaseRef: slice.ref,
					wip: {},
					createdAt: at,
					updatedAt: at
				};
				state.boards.push(board);
				stats.boards += 1;
				recordActivity(state, 'board.created', board.name, { projectId: project.id, boardId: board.id }, at);
			}
			for (const ref of slice.includedStoryRefs) {
				const story = state.stories.find((entry) => entry.projectId === project.id && entry.ref === ref);
				if (story === undefined) {
					stats.missingRefs += 1;
					continue;
				}
				if (story.taskRef === '') {
					for (const activity of map.backbone) {
						const task = activity.tasks.find((entry) => entry.storyRefs.includes(ref));
						if (task === undefined) continue;
						story.taskRef = task.ref;
						story.activityRef = activity.ref;
						break;
					}
				}
				story.releaseRef = story.releaseRef === '' ? slice.ref : story.releaseRef;
				if (board !== undefined && story.boardId === null) {
					story.boardId = board.id;
					if (story.status === 'backlog') story.status = 'todo';
					story.rank = nextRank(state, board.id, story.status);
				}
			}
		}
	}

	recordActivity(state, 'artifact.planning', `${project.name} · 规划`, { productId: product.id, projectId: project.id }, at);
	const pendingReview = state.stories.filter((story) => story.projectId === project.id && story.stage === 'delivery' && story.review?.status !== 'approved').length;
	return {
		kind: PLANNING_ARTIFACT,
		product,
		project,
		created: stats,
		pendingReview
	};
}

/** Import an already-parsed research or planning artifact document. */
function importArtifact(state, body, { clock, at }) {
	const document = body.document ?? body.json ?? body.artifact;
	if (isObject(document) !== true) throw new BadInput('import_artifact 需要 document（已解析的 JSON 对象）');
	const plan = planOf(document);
	const options = {
		productId: textOf(body.productId, 40),
		productName: textOf(body.productName, 80),
		productKey: textOf(body.productKey, 16),
		projectId: textOf(body.projectId, 40),
		projectName: textOf(body.projectName, 80),
		projectKey: textOf(body.projectKey, 16),
		color: PRODUCT_COLORS.includes(body.color) ? body.color : undefined,
		repoUrl: normalizeRepoUrl(body.repoUrl),
		localPath: normalizeLocalPath(body.localPath),
		createBoards: body.createBoards !== false
	};
	const result = plan.kind === RESEARCH_ARTIFACT
		? applyResearchPlan(state, plan, options, at)
		: applyPlanningPlan(state, plan, options, at);
	return {
		ok: true,
		value: result,
		warnings: result.project === null ? [] : wipWarnings(state, state.boards.find((board) => board.projectId === result.project.id)?.id ?? ''),
		changed: true
	};
}

/** Resolve or build a demo product/project/board with the nine reference stories. */
function seedDemo(state, { clock, at }) {
	const product = {
		id: newId('prd'),
		key: uniqueKey(state.products, 'DIDI'),
		name: '滴滴出行（学习项目）',
		description: '用郊区赶火车的真实链路练习用户故事与看板管理。',
		color: 'amber',
		repoUrl: '',
		localPath: '',
		...productResearchFields(),
		createdAt: at,
		updatedAt: at
	};
	state.products.push(product);
	const project = {
		id: newId('prj'),
		productId: product.id,
		key: uniqueKey(state.projects, 'JC-Q4'),
		name: '郊区 → 火车站赶车场景',
		description: '从叫车到下车，覆盖决策、等待、行程、异常补救的端到端闭环。',
		objective: '让赶高铁的乘客在时间压力下能确定地叫到车、看到车、顺利到达。',
		startDate: '2026-11-10',
		endDate: '2026-12-08',
		status: 'active',
		...projectPlanningFields(),
		createdAt: at,
		updatedAt: at
	};
	state.projects.push(project);
	const board = {
		id: newId('brd'),
		projectId: project.id,
		name: '迭代 1 · 叫车决策与等待安全感',
		goal: '叫车到下车的核心链路可用：预估、车型、路线、司机位置。',
		startDate: '2026-11-10',
		endDate: '2026-11-24',
		status: 'active',
		wip: {},
		createdAt: at,
		updatedAt: at
	};
	state.boards.push(board);
	const demoStories = [
		{
			key: 'US-01',
			title: '预估到达时间',
			asA: '赶高铁的乘客',
			iWant: '在叫车前看到各车型的预估到达时间',
			soThat: '判断现在叫车还来不来得及',
			acceptanceCriteria: [
				'默认展示时间最短车型的预送达时间',
				'预送达时间与实际到达偏差超过 5 分钟时提示“路况变化”',
				'无可用车辆时明确告知并给出替代方案'
			],
			priority: 'P1',
			estimate: 3,
			assignee: '张三',
			epic: '叫车决策',
			tags: ['地图', '预估', '赶车场景'],
			status: 'in_progress'
		},
		{
			key: 'US-02',
			title: '车型选择',
			asA: '带行李的乘客',
			iWant: '按人数和行李数量筛选车型',
			soThat: '避免叫到装不下行李的车',
			acceptanceCriteria: [
				'车型卡片展示座位数与行李容量',
				'超出预算时标注价格区间',
				'选中后保留选择直到下单'
			],
			priority: 'P1',
			estimate: 2,
			assignee: '李四',
			epic: '叫车决策',
			tags: ['车型', '筛选'],
			status: 'todo'
		},
		{
			key: 'US-03',
			title: '预约用车',
			asA: '提前规划行程的乘客',
			iWant: '预约未来 7 天内的用车时间',
			soThat: '赶早班车时不用临时抢车',
			acceptanceCriteria: [
				'支持选择日期与时间，最小粒度 15 分钟',
				'预约成功后可修改一次时间',
				'出发前 30 分钟推送司机与车辆信息'
			],
			priority: 'P1',
			estimate: 5,
			assignee: '王五',
			epic: '预约与调度',
			tags: ['预约', '调度'],
			status: 'done'
		},
		{
			key: 'US-04',
			title: '司机实时位置',
			asA: '在路边等待的乘客',
			iWant: '在地图上实时看到司机位置与预计到达时间',
			soThat: '知道还要等多久、在哪里等',
			acceptanceCriteria: [
				'地图每 5 秒刷新司机位置',
				'展示司机距上车点的距离与步行指引',
				'司机长时间未移动时提示联系司机'
			],
			priority: 'P1',
			estimate: 3,
			assignee: '张三',
			epic: '等待安全感',
			tags: ['地图', '实时'],
			status: 'verify'
		},
		{
			key: 'US-05',
			title: '应急联系人',
			asA: '独自出行的乘客',
			iWant: '在行程中一键分享行程给紧急联系人',
			soThat: '遇到异常时家人能知道我在哪',
			acceptanceCriteria: [
				'行程页提供“分享行程”入口',
				'分享内容包含车牌、司机与实时位置链接',
				'链接在行程结束后 2 小时失效'
			],
			priority: 'P2',
			estimate: 2,
			assignee: '李四',
			epic: '异常与补救',
			tags: ['安全', '分享'],
			status: 'backlog'
		},
		{
			key: 'US-06',
			title: '自动推荐最优路线（含高速）',
			asA: '赶高铁的乘客',
			iWant: '系统自动规划走高速或最快路线',
			soThat: '尽可能缩短行程时间',
			acceptanceCriteria: [
				'默认时间优先，同时给出高速优先选项',
				'拥堵时主动提示切换路线及预计节省时间',
				'高速费在预估价格中单列'
			],
			priority: 'P0',
			estimate: 3,
			assignee: '王五',
			epic: '行程中',
			tags: ['路线', '高速', '赶车场景'],
			status: 'todo',
			blocked: true,
			blockedReason: '依赖地图 API v2 的实时路况字段，尚未开通'
		},
		{
			key: 'US-07',
			title: '行程分享',
			asA: '与家人同行的乘客',
			iWant: '把当前行程分享到微信',
			soThat: '同行的人能同步看到进度',
			acceptanceCriteria: [
				'支持分享到微信与复制链接',
				'被分享人无需登录即可查看行程状态',
				'分享页不展示完整手机号'
			],
			priority: 'P2',
			estimate: 2,
			assignee: '赵六',
			epic: '等待安全感',
			tags: ['分享', '微信'],
			status: 'backlog'
		},
		{
			key: 'US-08',
			title: '下车点推荐',
			asA: '第一次去火车站的乘客',
			iWant: '系统推荐离进站口最近的下车点',
			soThat: '少走路、不绕到错误的广场',
			acceptanceCriteria: [
				'按车次与进站口推荐下车点',
				'展示下车后步行距离与预计耗时',
				'司机可一键导航到推荐下车点'
			],
			priority: 'P2',
			estimate: 3,
			assignee: '李四',
			epic: '到达与异常处理',
			tags: ['下车点', '火车站'],
			status: 'backlog'
		},
		{
			key: 'US-09',
			title: '误车补偿',
			asA: '因平台原因误车的乘客',
			iWant: '在线提交误车证明并申请补偿',
			soThat: '不用反复打客服电话',
			acceptanceCriteria: [
				'支持上传车票与误车证明',
				'明确展示可补偿金额与到账时间',
				'48 小时内给出审核结果'
			],
			priority: 'P1',
			estimate: 5,
			assignee: '赵六',
			epic: '异常与补救',
			tags: ['补偿', '客服'],
			status: 'backlog',
			blocked: true,
			blockedReason: '补偿规则未与法务确认'
		}
	];
	let rank = 1;
	for (const raw of demoStories) {
		const story = buildStory(state, { ...raw, projectId: project.id, boardId: board.id }, { projectId: project.id, boardId: board.id, status: raw.status }, clock);
		story.rank = rank;
		rank += 1;
		state.stories.push(story);
	}
	recordActivity(state, 'demo.seeded', '载入示例：滴滴赶车场景', { productId: product.id, projectId: project.id, boardId: board.id }, at);
	return { ok: true, value: { created: true, product, project, board, stories: demoStories.length }, changed: true };
}

/* -------------------------------------------------------------------------- */
/* Markdown import                                                            */
/* -------------------------------------------------------------------------- */

/** Strip Markdown emphasis and list markers from a line. */
const cleanLine = (line) => line.replace(/\*\*/g, '').replace(/__/g, '').trim();

/**
 * Parse a user-story document (the shape `user-story-crafter` writes) into
 * plain story objects. Deliberately tolerant: headings carrying `US-nn` start
 * a story, the Connextra sentence is read in Chinese or English, and both
 * bullet lists and Given/When/Then blocks become acceptance criteria.
 */
export function parseStoriesMarkdown(markdown) {
	if (typeof markdown !== 'string' || markdown.trim() === '') return [];
	const lines = markdown.split(/\r?\n/);
	const blocks = [];
	let current = null;

	/** A story starts on `**US-01：…**`, `#### US-01 …`, or a bare `US-01：…` line. */
	const storyStartOf = (line) => {
		const bold = /^\s*\*\*\s*(US[\s-_]?\d{1,4})\s*[：:.\-–—]?\s*(.*?)\s*\*\*\s*$/.exec(line);
		if (bold !== null) return { key: bold[1], title: bold[2].trim() };
		const heading = /^\s*#{2,6}\s+(?:\[[^\]]*\]\s*)?(US[\s-_]?\d{1,4})\s*[：:.\-–—]?\s*(.*)$/.exec(line);
		if (heading !== null) return { key: heading[1], title: heading[2].trim() };
		const plain = /^\s*(US[\s-_]?\d{1,4})\s*[：:.\-–—]\s*(.+)$/.exec(line);
		if (plain !== null) return { key: plain[1], title: plain[2].trim() };
		return null;
	};

	for (const line of lines) {
		const start = storyStartOf(line);
		if (start !== null) {
			if (current !== null) blocks.push(current);
			current = { key: start.key, title: start.title, lines: [] };
			continue;
		}
		if (/^\s*#{1,6}\s+/.test(line) === true) {
			if (current !== null) {
				blocks.push(current);
				current = null;
			}
			continue;
		}
		if (current !== null) current.lines.push(line);
	}
	if (current !== null) blocks.push(current);

	const stories = [];
	for (const block of blocks) {
		const joined = block.lines.join('\n');
		const key = normalizeStoryKey(block.key) ?? normalizeStoryKey(joined);
		const title = block.title
			.replace(/^\[[^\]]*\]\s*/, '')
			.replace(/\*\*/g, '')
			.trim();
		if (title === '') continue;
		const story = {
			key,
			title,
			asA: '',
			iWant: '',
			soThat: '',
			acceptanceCriteria: []
		};

		const cn = /作为(?:一个|一名|一位)?\s*([^，,。\n]+)[，,]\s*我(?:想要|希望|需要|要)\s*([^，,。\n]+)[，,]\s*以便(?:于)?\s*([^。\n]+)[。]?/.exec(joined.replace(/\n/g, ' '));
		const en = /As an?\s+([^,]+),\s*I\s+(?:want|need|would like)\s+([^,]+),\s*so that\s+([^.\n]+)[.]?/i.exec(joined.replace(/\n/g, ' '));
		const match = cn ?? en;
		if (match !== null) {
			story.asA = cleanLine(match[1]);
			story.iWant = cleanLine(match[2]);
			story.soThat = cleanLine(match[3]);
		}

		const priority = /(?:优先级|Priority)\s*[：:]\s*(P[0-3])/i.exec(joined);
		if (priority !== null) story.priority = priority[1].toUpperCase();
		const estimate = /(?:估算|故事点|Story\s*Points?|SP)\s*[：:]?\s*(\d+(?:\.\d+)?)/i.exec(joined);
		if (estimate !== null) story.estimate = Number(estimate[1]);
		const assignee = /(?:负责人|Assignee|Owner)\s*[：:]\s*@?([^\s，,|）)]+)/i.exec(joined);
		if (assignee !== null) story.assignee = assignee[1];
		const epic = /(?:Epic|史诗)\s*[：:]\s*([^\n]+)/i.exec(joined);
		if (epic !== null) story.epic = cleanLine(epic[1]);
		const tags = /(?:标签|Tags?)\s*[：:]\s*([^\n]+)/i.exec(joined);
		if (tags !== null) story.tags = normalizeTags(tags[1]);

		const criteria = [];
		let inAc = false;
		for (const rawLine of block.lines) {
			const line = cleanLine(rawLine);
			if (line === '') continue;
			if (/^(?:验收标准(?:[（(]AC[)）])?|AC|Acceptance\s+Criteria)\s*[：:]?\s*$/i.test(line) === true) {
				inAc = true;
				continue;
			}
			if (/^(?:优先级|Priority|估算|故事点|Story\s*Points?|SP|负责人|Assignee|Owner|标签|Tags?|Epic|史诗)\s*[：:]/i.test(line) === true) {
				inAc = false;
				continue;
			}
			if (/^(INVEST|假设|待确认|备注|附录)/i.test(line) === true) {
				inAc = false;
				continue;
			}
			const bullet = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
			if (bullet !== null) {
				if (inAc === true) criteria.push(bullet[1].replace(/\*\*/g, '').trim());
				continue;
			}
			if (/^(Given|When|Then|And|But)\b/i.test(line) === true) {
				criteria.push(line);
				inAc = true;
				continue;
			}
			if (inAc === true && criteria.length === 0) criteria.push(line);
		}
		story.acceptanceCriteria = normalizeAcceptance(criteria);
		stories.push(story);
	}
	return stories;
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

/** File-backed, serialized command store. UI routes and agent tools share it. */
export class StoryBoardStore {
	/**
	 * @param {{ file?: string | null, clock?: () => string }} options
	 *   `file: null` gives an in-memory store for tests.
	 */
	constructor({ file = null, clock = () => new Date().toISOString() } = {}) {
		this.file = file;
		this.clock = clock;
		this._state = emptyState();
		this._loaded = false;
		this._loadError = null;
		this._mtimeMs = 0;
		this._queue = Promise.resolve();
	}

	/** Absolute path of the persisted document, when file-backed. */
	get path() {
		return this.file;
	}

	/**
	 * Load the document, re-reading it when another process changed the file
	 * since our last read/write. This keeps a UI process and an agent process
	 * sharing one store from serving stale snapshots; writes are still
	 * last-writer-wins across processes (within one process they serialize).
	 */
	async load() {
		if (this.file === null) {
			this._loaded = true;
			return this._state;
		}
		if (this._loaded === true) {
			try {
				const info = await stat(this.file);
				if (info.mtimeMs === this._mtimeMs) return this._state;
			} catch {
				return this._state;
			}
		}
		try {
			const info = await stat(this.file);
			this._state = normalizeState(JSON.parse(await readFile(this.file, 'utf8')));
			this._mtimeMs = info.mtimeMs;
			this._loadError = null;
		} catch (error) {
			if (error?.code === 'ENOENT') {
				if (this._loaded !== true) this._state = emptyState();
			} else {
				this._loadError = String(error?.message ?? error);
				if (this._loaded !== true) this._state = emptyState();
			}
		}
		this._loaded = true;
		return this._state;
	}

	/** Serialize one mutation (and its write) behind earlier ones. */
	_enqueue(task) {
		const run = this._queue.then(task, task);
		this._queue = run.then(() => undefined, () => undefined);
		return run;
	}

	/** Persist atomically with a temp file + rename. */
	async save() {
		if (this.file === null) return;
		await mkdir(dirname(this.file), { recursive: true });
		const temporary = `${this.file}.${String(process.pid)}.tmp`;
		await writeFile(temporary, `${JSON.stringify(this._state, null, 2)}\n`, 'utf8');
		await rename(temporary, this.file);
		try {
			this._mtimeMs = (await stat(this.file)).mtimeMs;
		} catch {
			this._mtimeMs = Date.now();
		}
	}

	/** Apply a command; never throws for caller mistakes. */
	async command(action, input = {}) {
		return this._enqueue(async () => {
			await this.load();
			// A command mutates in memory and then persists. If either the
			// mutation or the write fails, restore the pre-command document so
			// an unpersisted change never leaks into the next read.
			const before = structuredClone(this._state);
			try {
				const result = mutate(this._state, action, input, { clock: this.clock });
				if (result.changed !== false) await this.save();
				return result;
			} catch (error) {
				this._state = before;
				return {
					ok: false,
					error: {
						code: error?.code ?? 'command_failed',
						message: error?.message ?? String(error)
					}
				};
			}
		});
	}

	/** Read the whole document plus response metadata (statuses, priorities, load health). */
	async snapshot() {
		await this.load();
		return {
			...structuredClone(this._state),
			meta: {
				schemaVersion: SCHEMA_VERSION,
				statuses: STATUSES.map((status) => ({ ...status })),
				priorities: [...PRIORITIES],
				colors: [...PRODUCT_COLORS],
				loadError: this._loadError,
				storePath: this.file
			}
		};
	}

	/** Read one view with optional filters (used by the query tool). */
	async query(view, filters = {}) {
		await this.load();
		const state = this._state;
		const projectId = textOf(filters.projectId, 40);
		const boardId = textOf(filters.boardId, 40);
		const productId = textOf(filters.productId, 40);
		const stageFilter = textOf(filters.stage, 20);
		const matches = (story) => {
			if (projectId !== '' && story.projectId !== projectId) return false;
			if (boardId !== '' && story.boardId !== boardId) return false;
			// Delivery is the default surface: a research artifact can add twenty
			// discovery stories that must not drown the board. `stage:"all"` re-includes them.
			if (stageFilter !== 'all') {
				if (stageFilter === 'discovery' || stageFilter === 'delivery') {
					if (story.stage !== stageFilter) return false;
				} else if (filters.stage === undefined && story.stage === 'discovery') {
					return false;
				}
			}
			if (filters.status !== undefined && statusOf(filters.status) !== undefined && story.status !== statusOf(filters.status)) return false;
			if (filters.priority !== undefined && priorityOf(filters.priority) !== undefined && story.priority !== priorityOf(filters.priority)) return false;
			if (typeof filters.assignee === 'string' && filters.assignee !== '' && story.assignee !== filters.assignee) return false;
			if (typeof filters.epic === 'string' && filters.epic !== '' && story.epic !== filters.epic) return false;
			if (typeof filters.epicRef === 'string' && filters.epicRef !== '' && story.epicRef !== normalizeRef(filters.epicRef)) return false;
			if (typeof filters.releaseRef === 'string' && filters.releaseRef !== '' && story.releaseRef !== normalizeRef(filters.releaseRef)) return false;
			if (typeof filters.review === 'string' && filters.review !== '' && story.review?.status !== filters.review) return false;
			if (typeof filters.query === 'string' && filters.query.trim() !== '') {
				const needle = filters.query.trim().toLowerCase();
				const haystack = `${story.key} ${story.ref} ${story.title} ${story.asA} ${story.iWant} ${story.soThat} ${story.tags.join(' ')} ${story.epic}`.toLowerCase();
				if (haystack.includes(needle) !== true) return false;
			}
			if (filters.includeDone === false && story.status === 'done') return false;
			return true;
		};

		const storySummary = (story) => ({
			id: story.id,
			key: story.key,
			ref: story.ref,
			title: story.title,
			status: story.status,
			priority: story.priority,
			estimate: story.estimate,
			epicRef: story.epicRef,
			themeRef: story.themeRef,
			releaseRef: story.releaseRef,
			taskRef: story.taskRef,
			activityRef: story.activityRef,
			review: story.review?.status ?? 'needs_review',
			readiness: story.readiness,
			acCount: story.acceptanceCriteria.length,
			blocked: story.blocked
		});
		const boardOfStory = (story) => state.boards.find((board) => board.id === story.boardId) ?? null;

		switch (view) {
			case 'overview':
				return { view, ...summarize(state), activity: state.activity.slice(-12).reverse() };
			case 'products':
				return {
					view,
					items: state.products.map((product) => ({
						...product,
						projects: state.projects.filter((project) => project.productId === product.id).length,
						boards: state.boards.filter((board) => state.projects.some((project) => project.id === board.projectId && project.productId === product.id)).length,
						personas: state.personas.filter((persona) => persona.productId === product.id).length,
						features: state.features.filter((feature) => feature.productId === product.id).length,
						stories: state.stories.filter((story) => state.projects.some((project) => project.id === story.projectId && project.productId === product.id)).length
					}))
				};
			case 'projects':
				return {
					view,
					items: state.projects
						.filter((project) => projectId === '' || project.id === projectId)
						.filter((project) => filters.productId === undefined || project.productId === filters.productId)
						.map((project) => ({
							...project,
							product: state.products.find((product) => product.id === project.productId)?.name ?? '',
							boards: state.boards.filter((board) => board.projectId === project.id).length,
							stories: state.stories.filter((story) => story.projectId === project.id && story.stage !== 'discovery').length,
							discoveryStories: state.stories.filter((story) => story.projectId === project.id && story.stage === 'discovery').length,
							epics: state.epics.filter((epic) => epic.projectId === project.id).length,
							themes: state.themes.filter((theme) => theme.projectId === project.id).length,
							journeys: state.journeys.filter((journey) => journey.projectId === project.id).length
						}))
				};
			case 'boards':
				return {
					view,
					items: state.boards
						.filter((board) => projectId === '' || board.projectId === projectId)
						.filter((board) => filters.projectId === undefined || board.projectId === filters.projectId)
						.map((board) => ({
							...board,
							project: state.projects.find((project) => project.id === board.projectId)?.name ?? '',
							stories: state.stories.filter((story) => story.boardId === board.id).length,
							wip: boardWip(state, board.id)
						}))
				};
			case 'stories':
				return {
					view,
					items: state.stories.filter(matches).sort((left, right) => left.boardId === right.boardId
						? (PRIORITY_RANK[left.priority] ?? 9) - (PRIORITY_RANK[right.priority] ?? 9) || left.rank - right.rank
						: String(left.boardId ?? '').localeCompare(String(right.boardId ?? ''))),
					total: state.stories.length
				};
			case 'story': {
				const needle = filters.id ?? filters.key ?? filters.ref ?? filters.query;
				const story = typeof needle !== 'string' || needle === '' ? undefined : state.stories.find((entry) => entry.id === needle
					|| sameStoryKey(entry.key, needle)
					|| (entry.ref !== '' && entry.ref === normalizeRef(needle)));
				if (story === undefined) return { view, story: null };
				return {
					view,
					story,
					project: state.projects.find((project) => project.id === story.projectId) ?? null,
					board: boardOfStory(story),
					epic: state.epics.find((epic) => epic.projectId === story.projectId && epic.ref === story.epicRef) ?? null,
					theme: state.themes.find((theme) => theme.projectId === story.projectId && theme.ref === story.themeRef) ?? null
				};
			}
			case 'board': {
				const board = state.boards.find((entry) => entry.id === (filters.boardId ?? ''));
				if (board === undefined) return { view, board: null, stories: [] };
				return {
					view,
					board,
					project: state.projects.find((project) => project.id === board.projectId) ?? null,
					stories: state.stories.filter((story) => story.boardId === board.id).sort((left, right) => left.rank - right.rank),
					wip: boardWip(state, board.id)
				};
			}
			case 'research': {
				const product = state.products.find((entry) => entry.id === productId)
					?? (productId === '' ? state.products[0] : undefined);
				if (product === undefined) return { view, product: null, personas: [], features: [], insights: [], sources: [], stories: [] };
				const discovery = state.stories.filter((story) => story.stage === 'discovery'
					&& state.projects.some((project) => project.id === story.projectId && project.productId === product.id));
				return {
					view,
					product,
					personas: state.personas.filter((entry) => entry.productId === product.id),
					features: state.features.filter((entry) => entry.productId === product.id).map((feature) => ({
						...feature,
						stories: discovery.filter((story) => story.featureRefs.includes(feature.ref)).map(storySummary)
					})),
					insights: state.insights.filter((entry) => entry.productId === product.id),
					sources: state.sources.filter((entry) => entry.productId === product.id),
					stories: discovery.map(storySummary),
					stats: {
						personas: state.personas.filter((entry) => entry.productId === product.id).length,
						features: state.features.filter((entry) => entry.productId === product.id).length,
						insights: state.insights.filter((entry) => entry.productId === product.id).length,
						sources: state.sources.filter((entry) => entry.productId === product.id).length,
						stories: discovery.length
					}
				};
			}
			case 'planning': {
				// Without an explicit project, prefer the one that actually carries a
				// plan: a product may hold more than one project, and answering with
				// an empty one would look like the import failed.
				const planCarrier = (entry) => (entry.planning?.objective ?? '') !== ''
					|| entry.impactMap !== null
					|| state.epics.some((epic) => epic.projectId === entry.id)
					|| state.storyMaps.some((map) => map.projectId === entry.id);
				const project = state.projects.find((entry) => entry.id === projectId)
					?? (productId !== ''
						? state.projects.filter((entry) => entry.productId === productId).find(planCarrier)
							?? state.projects.find((entry) => entry.productId === productId)
						: projectId === '' ? state.projects.find(planCarrier) ?? state.projects[0] : undefined);
				if (project === undefined) return { view, project: null, journeys: [], storyMaps: [], themes: [], epics: [] };
				return {
					view,
					project,
					product: state.products.find((product) => product.id === project.productId) ?? null,
					planning: project.planning,
					actors: project.actors,
					impactMap: project.impactMap,
					journeys: state.journeys.filter((entry) => entry.projectId === project.id),
					storyMaps: state.storyMaps.filter((entry) => entry.projectId === project.id),
					themes: state.themes.filter((entry) => entry.projectId === project.id).map((theme) => ({
						...theme,
						epics: state.epics.filter((epic) => epic.projectId === project.id && epic.themeRef === theme.ref).map((epic) => epic.ref)
					})),
					epics: state.epics.filter((entry) => entry.projectId === project.id).map((epic) => ({
						...epic,
						stories: state.stories.filter((story) => story.projectId === project.id && story.epicRef === epic.ref).map(storySummary)
					})),
					sources: state.sources.filter((entry) => entry.productId === project.productId),
					boards: state.boards.filter((entry) => entry.projectId === project.id).map((board) => ({
						id: board.id,
						name: board.name,
						kind: board.kind,
						releaseRef: board.releaseRef,
						stories: state.stories.filter((story) => story.boardId === board.id).length
					}))
				};
			}
			case 'storymap': {
				const mapCarrier = (entry) => state.storyMaps.some((map) => map.projectId === entry.id);
				const project = state.projects.find((entry) => entry.id === projectId)
					?? (productId !== ''
						? state.projects.filter((entry) => entry.productId === productId).find(mapCarrier)
							?? state.projects.find((entry) => entry.productId === productId)
						: state.projects.find(mapCarrier) ?? state.projects[0]);
				if (project === undefined) return { view, project: null, columns: [], rows: [], unmapped: [] };
				const maps = state.storyMaps.filter((entry) => entry.projectId === project.id);
				const map = maps.find((entry) => entry.journeyRef === normalizeRef(filters.journeyRef)) ?? maps[0];
				if (map === undefined) return { view, project, storyMap: null, columns: [], rows: [], unmapped: [] };
				const projectStories = state.stories.filter((story) => story.projectId === project.id && story.stage !== 'discovery');
				const byRef = (ref) => projectStories.find((story) => story.ref === ref || sameStoryKey(story.key, ref));
				const columns = map.backbone.map((activity) => ({
					ref: activity.ref,
					name: activity.name,
					order: activity.order,
					stageRefs: activity.stageRefs,
					tasks: activity.tasks.map((task) => ({ ref: task.ref, name: task.name, order: task.order, storyRefs: task.storyRefs }))
				}));
				const rows = map.releaseSlices.map((slice) => ({
					ref: slice.ref,
					name: slice.name,
					sequence: slice.sequence,
					intent: slice.intent,
					userOutcome: slice.userOutcome,
					excludedScope: slice.excludedScope,
					basis: slice.basis,
					board: state.boards.find((board) => board.projectId === project.id && board.releaseRef === slice.ref) ?? null,
					// A cell is (task, slice): the story sits under a backbone task and
					// is part of this horizontal cut. Anything else stays in `unmapped`.
					cells: columns.flatMap((column) => column.tasks.map((task) => ({
						activityRef: column.ref,
						taskRef: task.ref,
						stories: slice.includedStoryRefs
							.map(byRef)
							.filter((story) => story !== undefined && story.taskRef === task.ref)
							.map(storySummary)
					}))),
					stories: slice.includedStoryRefs.map(byRef).filter((story) => story !== undefined).map(storySummary)
				}));
				const placedRefs = new Set();
				for (const slice of map.releaseSlices) for (const ref of slice.includedStoryRefs) placedRefs.add(ref);
				const unmapped = projectStories
					.filter((story) => story.ref === '' || placedRefs.has(story.ref) !== true || story.taskRef === '')
					.map(storySummary);
				return {
					view,
					project,
					journey: state.journeys.find((journey) => journey.projectId === project.id && journey.ref === map.journeyRef) ?? null,
					storyMap: map,
					walkingSkeleton: map.walkingSkeleton,
					columns,
					rows,
					unmapped
				};
			}
			case 'review': {
				const kind = textOf(filters.kind, 20);
				const statusFilter = textOf(filters.status, 40);
				const inProject = (entry) => projectId === '' || entry.projectId === projectId;
				const wanted = (record) => statusFilter === ''
					? true
					: statusFilter === 'pending'
						? record.status !== 'approved'
						: record.status === statusFilter;
				const items = [];
				if (kind === '' || kind === 'story') {
					for (const story of state.stories) {
						if (story.stage === 'discovery' || inProject(story) !== true) continue;
						const status = story.review?.status ?? 'needs_review';
						if (wanted({ status }) !== true) continue;
						items.push({
							kind: 'story',
							id: story.id,
							key: story.key,
							ref: story.ref,
							title: story.title,
							status,
							review: story.review,
							readiness: story.readiness,
							epicRef: story.epicRef,
							themeRef: story.themeRef,
							acCount: story.acceptanceCriteria.length,
							invest: story.invest?.overall ?? null,
							board: boardOfStory(story),
							updatedAt: story.updatedAt
						});
					}
				}
				if (kind === '' || kind === 'epic') {
					for (const epic of state.epics) {
						if (inProject(epic) !== true) continue;
						const status = epic.review?.status ?? 'needs_review';
						if (wanted({ status }) !== true) continue;
						items.push({
							kind: 'epic',
							id: epic.id,
							key: epic.ref,
							ref: epic.ref,
							title: epic.title,
							status,
							review: epic.review,
							decompositionStatus: epic.decompositionStatus,
							childCount: state.stories.filter((story) => story.projectId === epic.projectId && story.epicRef === epic.ref).length,
							updatedAt: epic.updatedAt
						});
					}
				}
				if (kind === '' || kind === 'theme') {
					for (const theme of state.themes) {
						if (inProject(theme) !== true) continue;
						const status = theme.review?.status ?? 'needs_review';
						if (wanted({ status }) !== true) continue;
						items.push({
							kind: 'theme',
							id: theme.id,
							key: theme.ref,
							ref: theme.ref,
							title: theme.name,
							status,
							review: theme.review,
							epicCount: state.epics.filter((epic) => epic.projectId === theme.projectId && epic.themeRef === theme.ref).length,
							updatedAt: theme.updatedAt
						});
					}
				}
				const counts = {
					stories: items.filter((item) => item.kind === 'story').length,
					epics: items.filter((item) => item.kind === 'epic').length,
					themes: items.filter((item) => item.kind === 'theme').length
				};
				return { view, items, counts, total: items.length };
			}
			case 'epic': {
				const epic = state.epics.find((entry) => entry.id === (filters.id ?? '') || (filters.ref !== undefined && entry.ref === normalizeRef(filters.ref)));
				if (epic === undefined) return { view, epic: null, stories: [] };
				return {
					view,
					epic,
					theme: state.themes.find((theme) => theme.projectId === epic.projectId && theme.ref === epic.themeRef) ?? null,
					stories: state.stories.filter((story) => story.projectId === epic.projectId && story.epicRef === epic.ref).sort((left, right) => left.rank - right.rank)
				};
			}
			case 'theme': {
				const theme = state.themes.find((entry) => entry.id === (filters.id ?? '') || (filters.ref !== undefined && entry.ref === normalizeRef(filters.ref)));
				if (theme === undefined) return { view, theme: null, epics: [] };
				return {
					view,
					theme,
					epics: state.epics.filter((epic) => epic.projectId === theme.projectId && epic.themeRef === theme.ref),
					stories: state.stories.filter((story) => story.projectId === theme.projectId && story.themeRef === theme.ref).map(storySummary)
				};
			}
			case 'journey': {
				const journey = state.journeys.find((entry) => entry.id === (filters.id ?? '') || (filters.ref !== undefined && entry.ref === normalizeRef(filters.ref)));
				if (journey === undefined) return { view, journey: null };
				return {
					view,
					journey,
					stories: state.stories.filter((story) => story.projectId === journey.projectId && story.journeyRef === journey.ref).map((story) => ({
						...storySummary(story),
						stageRef: story.stageRef
					}))
				};
			}
			default:
				throw new BadInput(`未知 view：${String(view)}`);
		}
	}
}
