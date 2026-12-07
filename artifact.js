/**
 * dsh-story-board — product-discovery artifact reader.
 *
 * The `product-discovery-toolkit` skill produces two JSON documents:
 *
 *   product-research.json  — product facts, capabilities, JTBD, personas,
 *                            initial (discovery) user stories, sources.
 *   agile-planning.json    — impact map, journeys, story maps, release slices,
 *                            themes, epics, INVEST/3C-refined stories.
 *
 * This module turns either document into a *plan*: a plain object whose
 * collections use the artifact's own stable refs (`P-01`, `F-02`, `US-001`,
 * `AS-001`, …) as identity. It never mutates the store and has no I/O, so the
 * mapping is testable on its own and the domain layer stays the only writer.
 *
 * Everything here is tolerant on purpose: real artifacts drift from the
 * published schema (a plain `"pass"` where the schema wants
 * `{status, rationale}`, a missing title, `ACT-01` where the schema wants
 * `P-01`). We normalise what we can, drop what is unusable, and never invent a
 * fact the artifact does not contain.
 */

export const RESEARCH_ARTIFACT = 'product-research';
export const PLANNING_ARTIFACT = 'agile-planning';

const isObject = (value) => value !== null && typeof value === 'object' && Array.isArray(value) !== true;
const obj = (value) => (isObject(value) ? value : {});
const arr = (value) => (Array.isArray(value) ? value : []);

/** Trim and cap a string; anything else becomes ''. */
function text(value, max = 600) {
	const raw = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
	const trimmed = raw.trim();
	return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** A bounded list of non-empty trimmed strings. */
function lines(value, { max = 40, maxLength = 600 } = {}) {
	const out = [];
	for (const entry of arr(value)) {
		const clean = text(entry, maxLength);
		if (clean === '') continue;
		out.push(clean);
		if (out.length >= max) break;
	}
	return out;
}

/** A bounded list of refs (`SRC-01`, `AS-003`, …). */
function refs(value, max = 60) {
	const out = [];
	const seen = new Set();
	for (const entry of arr(value)) {
		const clean = text(entry, 40).toUpperCase();
		if (clean === '' || seen.has(clean) === true) continue;
		seen.add(clean);
		out.push(clean);
		if (out.length >= max) break;
	}
	return out;
}

/**
 * Identify which artifact a parsed document is. The document_type wins; a
 * shape check is the fallback so a hand-written or older artifact still lands.
 */
export function detectArtifact(document) {
	if (isObject(document) !== true) return null;
	const type = text(document.document_type, 80);
	if (type === 'product_feature_jtbd_user_story_analysis') return RESEARCH_ARTIFACT;
	if (type === 'agile_product_planning') return PLANNING_ARTIFACT;
	if (Array.isArray(document.feature_groups) === true && isObject(document.product_level_jtbd) === true) return RESEARCH_ARTIFACT;
	if (Array.isArray(document.story_items) === true || Array.isArray(document.story_maps) === true) return PLANNING_ARTIFACT;
	return null;
}

/* ------------------------------------------------------------------ */
/* Connextra / job-story parsing                                      */
/* ------------------------------------------------------------------ */

const WANT_MARKS = ['我希望能够', '我希望能', '我希望', '我想要', '我需要', '我想'];
const VALUE_MARKS = ['这样我就可以', '这样我就能', '以便于', '以便', '从而', '使得', '这样的话'];

/** First occurrence of any marker in `source` at or after `from`. */
function firstMark(source, marks, from = 0) {
	let best = -1;
	let hit = '';
	for (const mark of marks) {
		const index = source.indexOf(mark, from);
		if (index === -1) continue;
		if (best === -1 || index < best) {
			best = index;
			hit = mark;
		}
	}
	return best === -1 ? null : { index: best, mark: hit };
}

/** Last occurrence of any marker in `source`. */
function lastMark(source, marks) {
	let best = -1;
	let hit = '';
	for (const mark of marks) {
		const index = source.lastIndexOf(mark);
		if (index > best) {
			best = index;
			hit = mark;
		}
	}
	return best === -1 ? null : { index: best, mark: hit };
}

/** Strip a trailing full stop and surrounding whitespace. */
function cleanSentence(value) {
	return text(value, 1200).replace(/^[\s,，、;；。.]+/, '').replace(/[\s,，、;；。.]+$/, '').trim();
}

/**
 * Split a Connextra or job-story sentence into role / want / value.
 * Both `作为 A，我希望 B，以便 C` and `As a A, I want B, so that C` are
 * recognised; an unstructured sentence falls back to being the want with no
 * role, which is still more useful than dropping the story.
 */
export function parseConnextra(raw) {
	const source = text(raw, 1200);
	if (source === '') return { asA: '', iWant: '', soThat: '' };

	const english = /^as an?\s+(.+?),\s*i\s+(?:want|would like|need)\s+(?:to\s+)?(.+?)(?:,?\s*so that\s+(.+))?[.!]?$/i.exec(source);
	if (english !== null) {
		return {
			asA: cleanSentence(english[1]),
			iWant: cleanSentence(english[2]),
			soThat: cleanSentence(english[3] ?? '')
		};
	}

	// Drop a leading "作为" and the Chinese comma that follows the role.
	let body = source.replace(/^(?:作为一个|作为一位|作为一名|作为)\s*/, '');
	const want = firstMark(body, WANT_MARKS);
	if (want === null) {
		return { asA: '', iWant: cleanSentence(body), soThat: '' };
	}
	const role = cleanSentence(body.slice(0, want.index));
	const rest = body.slice(want.index + want.mark.length);
	const value = lastMark(rest, VALUE_MARKS);
	if (value === null) {
		return { asA: role, iWant: cleanSentence(rest), soThat: '' };
	}
	return {
		asA: role,
		iWant: cleanSentence(rest.slice(0, value.index)),
		soThat: cleanSentence(rest.slice(value.index + value.mark.length))
	};
}

/** A short card title from the want clause, falling back to the feature name. */
export function titleFromStatement(statement, fallback = '') {
	const { iWant } = parseConnextra(statement);
	const source = iWant !== '' ? iWant : text(statement, 200);
	if (source === '') return text(fallback, 200);
	const cut = source.split(/[。；;]/)[0];
	return text(cut, 200);
}

/* ------------------------------------------------------------------ */
/* product-research.json                                              */
/* ------------------------------------------------------------------ */

function featureJtbd(jtbd) {
	const source = obj(jtbd);
	return {
		when: text(source.when, 400),
		iWantTo: text(source.i_want_to, 400),
		soICan: text(source.so_i_can, 400),
		functionalJob: text(source.functional_job, 400),
		emotionalJob: text(source.emotional_job, 400),
		socialJob: text(source.social_job, 400)
	};
}

/** Turn product-research.json into an import plan. */
export function researchPlan(document) {
	const doc = obj(document);
	const product = obj(doc.product);
	const notes = obj(doc.research_notes);
	const jtbd = obj(doc.product_level_jtbd);

	const features = arr(doc.feature_groups).map((entry) => {
		const feature = obj(entry);
		const availability = obj(feature.availability);
		const side = obj(feature.product_side);
		return {
			ref: text(feature.id, 20).toUpperCase(),
			category: text(feature.category, 80),
			name: text(feature.name, 120),
			tier: text(availability.tier, 60),
			tierNote: text(availability.note, 400),
			capability: text(feature.capability, 2000),
			userTrigger: text(feature.user_trigger, 600),
			userPain: text(feature.user_pain, 800),
			jtbd: featureJtbd(feature.jtbd),
			productMotivation: text(feature.product_motivation, 800),
			userMotivation: text(feature.user_motivation, 800),
			productGoal: text(side.goal, 400),
			designPrinciples: lines(side.design_principles, { max: 12, maxLength: 300 })
		};
	});

	const stories = [];
	for (const entry of arr(doc.feature_groups)) {
		const feature = obj(entry);
		const featureRef = text(feature.id, 20).toUpperCase();
		const featureName = text(feature.name, 120);
		for (const raw of arr(feature.user_stories)) {
			const story = obj(raw);
			const statement = text(story.story, 1200);
			const ref = text(story.id, 20).toUpperCase();
			if (ref === '' && statement === '') continue;
			const card = parseConnextra(statement);
			stories.push({
				ref,
				stage: 'discovery',
				format: 'user_story',
				title: titleFromStatement(statement, featureName),
				statement,
				asA: card.asA,
				iWant: card.iWant,
				soThat: card.soThat,
				featureRef,
				personaRef: text(story.persona, 20).toUpperCase(),
				acceptanceCriteria: arr(story.acceptance_criteria),
				priority: story.priority,
				sourceRefs: refs(story.source_ids)
			});
		}
	}

	return {
		kind: RESEARCH_ARTIFACT,
		product: {
			name: text(product.name, 80),
			publisher: text(product.publisher, 160),
			platform: text(product.platform, 240),
			currentVersion: text(product.current_version, 80),
			versionReleasedAt: text(product.current_version_release_date, 40),
			researchAsOf: text(product.research_as_of, 40),
			homepage: text(product.official_homepage, 300),
			positioning: text(product.positioning_summary, 1600)
		},
		researchNotes: {
			scope: text(notes.scope, 1200),
			versionInterpretation: text(notes.version_interpretation, 1200),
			featureAccessCaveat: text(notes.feature_access_caveat, 1200),
			analysisMethod: text(notes.analysis_method, 1200),
			notInScope: lines(notes.not_in_scope, { max: 20, maxLength: 400 })
		},
		productJtbd: {
			coreJob: text(jtbd.core_job, 1200),
			functionalJobs: lines(jtbd.functional_jobs, { max: 16 }),
			emotionalJobs: lines(jtbd.emotional_jobs, { max: 16 }),
			socialJobs: lines(jtbd.social_jobs, { max: 16 }),
			strategyHypothesis: text(jtbd.product_strategy_hypothesis, 2000)
		},
		personas: arr(doc.personas).map((entry) => {
			const persona = obj(entry);
			return {
				ref: text(persona.id, 20).toUpperCase(),
				name: text(persona.name, 120),
				goals: lines(persona.goals, { max: 12 }),
				painPoints: lines(persona.pain_points, { max: 12 })
			};
		}).filter((persona) => persona.ref !== '' && persona.name !== ''),
		features: features.filter((feature) => feature.ref !== '' && feature.name !== ''),
		insights: arr(doc.cross_feature_product_insights).map((entry) => {
			const insight = obj(entry);
			return {
				ref: text(insight.id, 20).toUpperCase(),
				insight: text(insight.insight, 1200),
				evidence: text(insight.evidence, 1600),
				productImplication: text(insight.product_implication, 1200)
			};
		}).filter((insight) => insight.ref !== ''),
		sources: arr(doc.sources).map((entry) => {
			const source = obj(entry);
			return {
				ref: text(source.id, 20).toUpperCase(),
				title: text(source.title, 300),
				url: text(source.url, 400),
				publisher: text(source.publisher, 160),
				publishedAt: text(source.published_at, 40),
				usedFor: text(source.used_for, 600)
			};
		}).filter((source) => source.ref !== ''),
		stories
	};
}

/* ------------------------------------------------------------------ */
/* agile-planning.json                                                */
/* ------------------------------------------------------------------ */

/** Normalise one INVEST dimension: a bare `"pass"` becomes `{status, rationale}`. */
function investDimension(value) {
	if (typeof value === 'string') {
		return { status: text(value, 40).toLowerCase() === '' ? 'not_assessed' : text(value, 40).toLowerCase(), rationale: '' };
	}
	const source = obj(value);
	return {
		status: text(source.status, 40).toLowerCase() || 'not_assessed',
		rationale: text(source.rationale, 600)
	};
}

const INVEST_OVERALL = ['ready', 'needs_refinement', 'blocked', 'not_assessed'];

function investOf(value) {
	if (isObject(value) !== true) return null;
	const source = obj(value);
	const overall = investDimension(source.overall_status ?? source.overall);
	// The published schema and real artifacts disagree on the overall enum
	// ("needs_discussion" vs "needs_refinement"); map the drift so every plan
	// leaves this module already shaped like the domain.
	if (INVEST_OVERALL.includes(overall.status) !== true) {
		overall.status = overall.status === 'needs_discussion' || overall.status === 'fail'
			? 'needs_refinement'
			: overall.status === 'pass' ? 'ready' : 'not_assessed';
	}
	return {
		independent: investDimension(source.independent),
		negotiable: investDimension(source.negotiable),
		valuable: investDimension(source.valuable),
		estimable: investDimension(source.estimable),
		small: investDimension(source.small),
		testable: investDimension(source.testable),
		overall
	};
}

/** Map the skill's confirmation status onto the review workflow. */
export function reviewStatusOf(value) {
	const clean = text(value, 40).toLowerCase();
	if (clean === 'confirmed' || clean === 'approved') return 'approved';
	if (clean === 'draft') return 'draft';
	if (clean === 'needs_review' || clean === 'in_review') return 'needs_review';
	if (clean === 'changes_requested' || clean === 'rejected') return 'changes_requested';
	return 'needs_review';
}

function journeyOf(entry) {
	const journey = obj(entry);
	return {
		ref: text(journey.id, 20).toUpperCase(),
		personaRef: text(journey.persona_id, 20).toUpperCase(),
		jobStatement: text(journey.job_statement, 1200),
		scenario: text(journey.scenario, 1200),
		entryTrigger: text(journey.entry_trigger, 800),
		exitOutcome: text(journey.exit_outcome, 800),
		stages: arr(journey.stages).map((raw) => {
			const stage = obj(raw);
			return {
				ref: text(stage.id, 20).toUpperCase(),
				name: text(stage.name, 120),
				order: Number.isFinite(Number(stage.order)) ? Math.max(1, Math.trunc(Number(stage.order))) : 1,
				userGoal: text(stage.user_goal, 400),
				userActions: lines(stage.user_actions, { max: 12 }),
				touchpoints: lines(stage.touchpoints, { max: 12 }),
				painPoints: lines(stage.pain_points, { max: 12 }),
				opportunities: lines(stage.opportunities, { max: 12 })
			};
		}).sort((left, right) => left.order - right.order)
	};
}

function storyMapOf(entry) {
	const map = obj(entry);
	const skeleton = obj(map.walking_skeleton);
	const hasSkeleton = Object.keys(skeleton).length > 0;
	return {
		ref: text(map.id, 20).toUpperCase(),
		journeyRef: text(map.journey_id, 20).toUpperCase(),
		backbone: arr(map.backbone).map((raw) => {
			const activity = obj(raw);
			return {
				ref: text(activity.id, 24).toUpperCase(),
				name: text(activity.name, 160),
				order: Number.isFinite(Number(activity.order)) ? Math.max(1, Math.trunc(Number(activity.order))) : 1,
				stageRefs: refs(activity.journey_stage_ids),
				tasks: arr(activity.tasks).map((taskRaw) => {
					const task = obj(taskRaw);
					return {
						ref: text(task.id, 24).toUpperCase(),
						name: text(task.name, 200),
						order: Number.isFinite(Number(task.order)) ? Math.max(1, Math.trunc(Number(task.order))) : 1,
						storyRefs: refs(task.story_ids)
					};
				}).sort((left, right) => left.order - right.order)
			};
		}).sort((left, right) => left.order - right.order),
		releaseSlices: arr(map.release_slices).map((raw) => {
			const slice = obj(raw);
			return {
				ref: text(slice.id, 20).toUpperCase(),
				name: text(slice.name, 160),
				sequence: Number.isFinite(Number(slice.sequence)) ? Math.max(1, Math.trunc(Number(slice.sequence))) : 1,
				intent: text(slice.intent, 800),
				userOutcome: text(slice.user_outcome, 800),
				includedStoryRefs: refs(slice.included_story_ids),
				excludedScope: lines(slice.excluded_scope, { max: 20 }),
				basis: text(slice.basis, 80) || 'analyst_hypothesis'
			};
		}).sort((left, right) => left.sequence - right.sequence),
		walkingSkeleton: hasSkeleton === true
			? {
				releaseSliceRef: text(skeleton.release_slice_id, 20).toUpperCase(),
				userOutcome: text(skeleton.user_outcome, 800),
				validationGoal: text(skeleton.validation_goal, 800),
				steps: arr(skeleton.end_to_end_steps).map((raw) => {
					const step = obj(raw);
					return {
						order: Number.isFinite(Number(step.order)) ? Math.max(1, Math.trunc(Number(step.order))) : 1,
						userVisibleStep: text(step.user_visible_step, 400),
						storyRef: text(step.story_id, 20).toUpperCase()
					};
				}).sort((left, right) => left.order - right.order),
				excludedScope: lines(skeleton.excluded_scope, { max: 20 })
			}
			: null
	};
}

function impactMapOf(value) {
	const map = obj(value);
	const goal = obj(map.goal);
	if (Object.keys(goal).length === 0) return null;
	return {
		goal: {
			statement: text(goal.statement, 1200),
			basis: text(goal.basis, 60) || 'analyst_hypothesis',
			metric: text(goal.metric, 600),
			target: text(goal.target, 600),
			sourceRefs: refs(goal.source_ids)
		},
		impacts: arr(map.impacts).map((raw) => {
			const impact = obj(raw);
			return {
				ref: text(impact.id, 20).toUpperCase(),
				actorRef: text(impact.actor_id, 20).toUpperCase(),
				behaviorChange: text(impact.behavior_change, 1200),
				rationale: text(impact.rationale, 1200),
				basis: text(impact.basis, 60) || 'analyst_hypothesis',
				sourceRefs: refs(impact.source_ids)
			};
		}).filter((impact) => impact.ref !== ''),
		deliverables: arr(map.deliverables).map((raw) => {
			const deliverable = obj(raw);
			return {
				ref: text(deliverable.id, 20).toUpperCase(),
				impactRef: text(deliverable.impact_id, 20).toUpperCase(),
				description: text(deliverable.description, 1200),
				featureRefs: refs(deliverable.source_feature_ids),
				storyRefs: refs(deliverable.story_ids)
			};
		}).filter((deliverable) => deliverable.ref !== '')
	};
}

/** Turn agile-planning.json into an import plan. */
export function planningPlan(document) {
	const doc = obj(document);
	const product = obj(doc.product);
	const context = obj(doc.planning_context);

	const actors = arr(obj(doc.planning_context).actors).length > 0
		? arr(doc.planning_context.actors)
		: arr(obj(doc.strategic_alignment?.impact_map).actors);
	const personas = arr(doc.personas).length > 0
		? arr(doc.personas)
		: actors;
	const actorPlan = personas.map((raw) => {
		const actor = obj(raw);
		return {
			ref: text(actor.id, 20).toUpperCase(),
			name: text(actor.name, 120),
			context: text(actor.context, 600),
			sourcePersonaRef: text(actor.source_persona_id, 20).toUpperCase()
		};
	}).filter((actor) => actor.ref !== '' && actor.name !== '');

	return {
		kind: PLANNING_ARTIFACT,
		product: {
			name: text(product.name, 80),
			publisher: text(product.publisher, 160),
			platform: text(product.platform, 240),
			currentVersion: text(product.current_version, 80)
		},
		planning: {
			mode: text(context.mode, 60),
			objective: text(context.objective, 2000),
			scope: text(context.scope, 2000),
			asOf: text(context.as_of, 40),
			researchArtifact: text(context.research_artifact, 120),
			assumptions: lines(context.assumptions, { max: 20 }),
			exclusions: lines(context.exclusions, { max: 20 })
		},
		actors: actorPlan,
		impactMap: impactMapOf(doc.strategic_alignment?.impact_map),
		journeys: arr(doc.user_journeys).map(journeyOf).filter((journey) => journey.ref !== ''),
		storyMaps: arr(doc.story_maps).map(storyMapOf).filter((map) => map.ref !== ''),
		themes: arr(doc.themes).map((raw) => {
			const theme = obj(raw);
			return { ref: text(theme.id, 20).toUpperCase(), name: text(theme.name, 160), rationale: text(theme.rationale, 800) };
		}).filter((theme) => theme.ref !== '' && theme.name !== ''),
		epics: arr(doc.epics).map((raw) => {
			const epic = obj(raw);
			return {
				ref: text(epic.id, 20).toUpperCase(),
				title: text(epic.title, 200),
				desiredOutcome: text(epic.desired_outcome, 1200),
				themeRef: text(epic.theme_id, 20).toUpperCase(),
				childStoryRefs: refs(epic.child_story_ids),
				decompositionStatus: text(epic.decomposition_status, 40) || 'not_decomposed',
				decompositionNote: text(epic.decomposition_note, 1200),
				status: text(epic.status, 40)
			};
		}).filter((epic) => epic.ref !== '' && epic.title !== ''),
		sources: arr(doc.sources).map((raw) => {
			const source = obj(raw);
			return {
				ref: text(source.id, 20).toUpperCase(),
				title: text(source.title, 300),
				url: text(source.url, 400),
				publisher: text(source.publisher, 160),
				publishedAt: text(source.published_at, 40),
				usedFor: text(source.used_for, 600)
			};
		}).filter((source) => source.ref !== ''),
		stories: arr(doc.story_items).map((raw) => {
			const story = obj(raw);
			const card = obj(story.card);
			const conversation = obj(story.conversation);
			const confirmation = obj(story.confirmation);
			const parsed = parseConnextra(card.statement);
			return {
				ref: text(story.id, 20).toUpperCase(),
				stage: 'delivery',
				format: text(story.format, 40) || 'user_story',
				title: text(story.title, 200),
				statement: text(card.statement, 1200),
				asA: parsed.asA,
				iWant: parsed.iWant,
				soThat: parsed.soThat,
				acceptanceCriteria: arr(confirmation.acceptance_criteria),
				evidenceBasis: text(story.evidence_basis, 60),
				personaRef: text(story.persona_id, 20).toUpperCase(),
				originRefs: refs(story.origin_story_ids),
				featureRefs: refs(story.source_feature_ids),
				sourceRefs: refs(story.source_ids),
				journeyRef: text(story.journey_id, 20).toUpperCase(),
				stageRef: text(story.journey_stage_id, 20).toUpperCase(),
				activityRef: text(story.activity_id, 24).toUpperCase(),
				taskRef: text(story.task_id, 24).toUpperCase(),
				epicRef: text(story.epic_id, 20).toUpperCase(),
				themeRef: text(story.theme_id, 20).toUpperCase(),
				conversation: {
					context: text(conversation.context, 1200),
					businessRules: lines(conversation.business_rules, { max: 20 }),
					edgeCases: lines(conversation.edge_cases, { max: 20 }),
					assumptions: lines(conversation.assumptions, { max: 20 }),
					openQuestions: lines(conversation.open_questions, { max: 20 }),
					dependencyNotes: lines(conversation.dependency_notes, { max: 20 })
				},
				invest: investOf(story.invest_assessment),
				readiness: text(story.readiness_state, 40) || 'refined',
				reviewStatus: reviewStatusOf(confirmation.status),
				priority: story.priority
			};
		}).filter((story) => story.ref !== '' && (story.title !== '' || story.statement !== ''))
	};
}

/**
 * Read any supported artifact into a plan. Returns `{ kind, plan }` or throws a
 * descriptive error the tool layer can hand back to the model.
 */
export function planOf(document) {
	const kind = detectArtifact(document);
	if (kind === RESEARCH_ARTIFACT) return researchPlan(document);
	if (kind === PLANNING_ARTIFACT) return planningPlan(document);
	const error = new Error('无法识别该文件：需要 product-research.json（document_type=product_feature_jtbd_user_story_analysis）或 agile-planning.json（document_type=agile_product_planning）');
	error.code = 'unknown_artifact';
	throw error;
}
