// `context.ts eval`, the parts that need no index and no process: the eval set in library/eval.jsonl, recall@k and MRR, the thresholds
// fitted from raw cosines, how often "unsure" and the overlap level fire, the gates, and the report. context.ts runs the searches and
// hands their rankings here (specs/addons/library.md, "Evaluation").
//
// Every metric is by item, not by chunk: a question is answered when one of its expected items shows up, whichever chunk brought it.

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_RESULTS, DEFAULT_SCORE_FLOOR, capPerItem, cosine, normalizeQuery, unsureTriggers } from '@agent-planner/core/domain/library-search.ts';
import type { UnsureInput, UnsureTrigger, VerifyThresholds } from '@agent-planner/core/domain/library-search.ts';
import type { QueryEmbedder } from '@agent-planner/core/integrations/library-search-run.ts';
import { errorCode } from '@agent-planner/core/storage/fs-safe.ts';
import { jsonObject, listField, objectFields } from '@agent-planner/core/storage/json-fields.ts';
import type { LibraryPaths } from '@agent-planner/core/storage/library.ts';
import { EVAL_LANGUAGES } from './library-worker.ts';
import type { EvalLanguage } from './library-worker.ts';

export const EVAL_MAX_QUESTIONS = 50;
export const EVAL_FILE = 'eval.jsonl';
export const RECALL_DEPTHS = [5, 20] as const;
// The share of a question's expected items the floor may cut: 5%, so it drops noise and almost never a real answer.
export const FLOOR_PERCENTILE = 0.05;
// "Confident" is where the top hit is right at least this often.
export const CONFIDENT_PRECISION = 0.9;
// A top-two margin smaller than three in four right answers have counts as a toss-up.
export const GAP_PERCENTILE = 0.25;

export const evalFile = (paths: LibraryPaths): string => path.join(paths.root, EVAL_FILE);

/** One row of library/eval.jsonl: a query and the items that answer it. */
export interface EvalQuestion {
	query: string;
	expected: string[];
	lang: EvalLanguage;
	/** `generated` by `eval --generate`, `agent` when written by hand. */
	source: 'generated' | 'agent';
}

/** The rows of eval.jsonl that have a query and at least one expected id, and how many lines were not such a row. */
export function readEvalSet(paths: LibraryPaths): { questions: EvalQuestion[]; unreadable: number } {
	let text: string;
	try {
		text = readFileSync(evalFile(paths), 'utf8');
	} catch (err) {
		if (errorCode(err) === 'ENOENT') return { questions: [], unreadable: 0 };
		throw err;
	}
	const questions: EvalQuestion[] = [];
	let unreadable = 0;
	for (const line of text.split('\n')) {
		if (!line.trim()) continue;
		let fields: Record<string, unknown> | null = null;
		try {
			fields = jsonObject(JSON.parse(line));
		} catch {
			// counted below
		}
		const query = typeof fields?.query === 'string' ? fields.query.trim() : '';
		const expected = [...new Set(listField(fields?.expected).filter((id): id is string => typeof id === 'string' && id.length > 0))];
		if (!query || !expected.length) {
			unreadable += 1;
			continue;
		}
		const lang = EVAL_LANGUAGES.find((known) => known === fields?.lang) ?? 'en';
		questions.push({ query, expected, lang, source: fields?.source === 'generated' ? 'generated' : 'agent' });
	}
	return { questions, unreadable };
}

export function appendEvalQuestions(paths: LibraryPaths, rows: readonly EvalQuestion[]): void {
	if (!rows.length) return;
	mkdirSync(paths.root, { recursive: true });
	appendFileSync(evalFile(paths), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
}

/**
 * The items `eval --generate` has asked Claude about (settings.json eval.asked), so an item whose questions were all already in the set is
 * not asked again; `--retry` clears it.
 */
export function readAskedItems(paths: LibraryPaths): string[] {
	let parsed: Record<string, unknown> | null = null;
	try {
		parsed = jsonObject(JSON.parse(readFileSync(paths.settings, 'utf8')));
	} catch {
		return [];
	}
	return [...new Set(listField(objectFields(parsed?.eval)?.asked).filter((id): id is string => typeof id === 'string' && id.length > 0))];
}

/** Whether the eval set already asks this query (compared as search compares queries). */
export const askedAlready = (questions: readonly Pick<EvalQuestion, 'query'>[], query: string): boolean => questions.some((question) => normalizeQuery(question.query) === normalizeQuery(query));

/** The items the eval set already has questions for. */
export const coveredItems = (questions: readonly EvalQuestion[]): Set<string> => new Set(questions.flatMap((question) => question.expected));

// ---- metrics ----

/** The items of a ranked list of chunks, each once, in the order they first appear. */
export const rankedItems = (results: readonly { item: string }[]): string[] => [...new Set(results.map((result) => result.item))];

/**
 * The items a search shows: those of its first DEFAULT_RESULTS chunks, at most 3 chunks per item, as `context.ts search` prints them.
 * Every mode is scored at this one depth: a mode handed more chunks reaches more items and would win recall@20 without ranking better.
 */
export const shownItems = (results: readonly { item: string }[]): string[] => rankedItems(capPerItem(results).slice(0, DEFAULT_RESULTS));

export interface ModeScore {
	recall5: number;
	recall20: number;
	mrr: number;
}

/** One question's ranking: the items a mode returned, best first, and the items that answer it. */
export interface QuestionRanking {
	ranked: readonly string[];
	expected: readonly string[];
}

/** The share of the expected items found in the top k. */
export function recallAt(ranking: QuestionRanking, k: number): number {
	if (!ranking.expected.length) return 0;
	const top = new Set(ranking.ranked.slice(0, k));
	return ranking.expected.filter((item) => top.has(item)).length / ranking.expected.length;
}

/** 1 / the rank of the first expected item, 0 when none is ranked. */
export function reciprocalRank(ranking: QuestionRanking): number {
	const expected = new Set(ranking.expected);
	const index = ranking.ranked.findIndex((item) => expected.has(item));
	return index === -1 ? 0 : 1 / (index + 1);
}

/** recall@5, recall@20 and MRR, each the mean over the questions (0 for none). */
export function scoreMode(rankings: readonly QuestionRanking[]): ModeScore {
	const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
	return {
		recall5: mean(rankings.map((ranking) => recallAt(ranking, 5))),
		recall20: mean(rankings.map((ranking) => recallAt(ranking, 20))),
		mrr: mean(rankings.map(reciprocalRank)),
	};
}

/**
 * What a search with the verifier returns: only the verified items (at most 5, none for "nothing relevant") when Claude judged the
 * candidates, else (`verified` null: the search was sure, or the verifier failed) the unverified hybrid list.
 */
export const verifiedSearchItems = (hybrid: readonly string[], verified: readonly string[] | null): string[] => [...(verified ?? hybrid)];

// ---- thresholds ----

/** One question's raw vector list (no floor), chunk level, best first, and its expected items. */
export interface RawVectorRanking {
	hits: readonly { item: string; score: number }[];
	expected: readonly string[];
}

/** The value at fraction p of the sorted values (the lower one when p falls between two), or null for none. */
export function percentile(values: readonly number[], p: number): number | null {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(Math.min(1, Math.max(0, p)) * (sorted.length - 1))] ?? null;
}

// Rounded down: a floor or confident level fitted to a cosine must not end up above that same cosine. The 1e-9 keeps float noise
// (0.7 - 0.6 = 0.0999...) from taking a whole step off.
const down4 = (value: number): number => Math.floor(value * 10_000 + 1e-9) / 10_000;

/**
 * The thresholds the "unsure" check and the vector floor read, fitted from each question's raw cosines:
 *   - confident: the lowest best cosine at or above which the top item is an expected one in at least 90% of the questions (1, never
 *     confident, when no level gets there);
 *   - floor: the 5th percentile of each question's best expected-item cosine, so it cuts few real answers; between 0 and confident;
 *   - gap: the 25th percentile of the top-two margin among the questions whose top item was right (0, never a toss-up, when none was).
 */
export function fitThresholds(rankings: readonly RawVectorRanking[]): VerifyThresholds {
	const questions = rankings.flatMap((ranking) => {
		const [top, second] = ranking.hits;
		if (!top) return [];
		const expected = new Set(ranking.expected);
		const bestExpected = ranking.hits.find((hit) => expected.has(hit.item))?.score;
		return [{ best: top.score, right: expected.has(top.item), margin: second ? top.score - second.score : null, bestExpected }];
	});
	let confident = 1;
	for (const level of [...new Set(questions.map((question) => question.best))].sort((a, b) => a - b)) {
		const above = questions.filter((question) => question.best >= level);
		if (above.filter((question) => question.right).length / above.length >= CONFIDENT_PRECISION) {
			confident = level;
			break;
		}
	}
	const floor = percentile(questions.flatMap((question) => (question.bestExpected === undefined ? [] : [question.bestExpected])), FLOOR_PERCENTILE) ?? DEFAULT_SCORE_FLOOR;
	const gap = percentile(questions.flatMap((question) => (question.right && question.margin !== null ? [question.margin] : [])), GAP_PERCENTILE) ?? 0;
	return { floor: down4(Math.min(confident, Math.max(0, floor))), confident: down4(confident), gap: down4(Math.max(0, gap)) };
}

// ---- how often things fire ----

export interface UnsureRate {
	fired: number;
	total: number;
	byTrigger: Record<UnsureTrigger, number>;
}

/** On how many of these searches "unsure" fired under the thresholds, and how often each reason did. */
export function unsureRate(inputs: readonly UnsureInput[], thresholds: VerifyThresholds): UnsureRate {
	const rate: UnsureRate = { fired: 0, total: inputs.length, byTrigger: { 'weak-best': 0, 'close-top': 0, 'lists-disagree': 0 } };
	for (const input of inputs) {
		const triggers = unsureTriggers(input, thresholds);
		if (triggers.length) rate.fired += 1;
		for (const trigger of triggers) rate.byTrigger[trigger] += 1;
	}
	return rate;
}

export interface OverlapRate {
	fired: number;
	total: number;
	level: number;
}

/** How many of these items (notes and docs, by their summary chunk's vector) have another at cosine >= level: the overlap check's refusals. */
export function overlapRate(summaries: readonly { item: string; vector: Float32Array }[], level: number): OverlapRate {
	let fired = 0;
	for (const summary of summaries) {
		if (summaries.some((other) => other.item !== summary.item && cosine(summary.vector, other.vector) >= level)) fired += 1;
	}
	return { fired, total: summaries.length, level };
}

// ---- gates ----

/** The plan's gate for semantic search: hybrid must beat keyword only on recall@20, the metric of finding candidates. */
export const semanticWins = (keyword: ModeScore, hybrid: ModeScore): boolean => hybrid.recall20 > keyword.recall20;

/** The gate for feedback and auto-verify: they must hold or improve recall@5 and MRR, the metrics of ordering. */
export const holdsOrdering = (base: ModeScore, mode: ModeScore): boolean => mode.recall5 >= base.recall5 && mode.mrr >= base.mrr;

export type OrderingGate = 'improves' | 'holds' | 'lowers' | 'not run';

/** `lowers` when recall@5 or MRR went down, `improves` when neither did and one went up, else `holds`. */
export function orderingGate(base: ModeScore, mode: ModeScore): Exclude<OrderingGate, 'not run'> {
	if (!holdsOrdering(base, mode)) return 'lowers';
	return mode.recall5 > base.recall5 || mode.mrr > base.mrr ? 'improves' : 'holds';
}

// ---- the query embedder, once per text ----

/** The embedder with each query embedded once per eval: every mode searches the same questions, and nothing goes to query_cache. */
export function embedOnce(embedder: QueryEmbedder): QueryEmbedder {
	const vectors = new Map<string, Float32Array>();
	return {
		model: embedder.model,
		async embedQueries(texts) {
			const missing = [...new Set(texts.filter((text) => !vectors.has(text)))];
			if (missing.length) {
				const embedded = await embedder.embedQueries(missing);
				missing.forEach((text, index) => {
					const vector = embedded[index];
					if (vector) vectors.set(text, vector);
				});
			}
			return texts.map((text) => vectors.get(text) ?? new Float32Array());
		},
	};
}

// ---- the report ----

export const EVAL_MODES = ['keyword', 'vector', 'hybrid', 'feedback', 'verifier'] as const;
export type EvalMode = (typeof EVAL_MODES)[number];

const MODE_LABELS: Record<EvalMode, string> = { keyword: 'keyword only', vector: 'vector only', hybrid: 'hybrid', feedback: 'hybrid + feedback', verifier: 'hybrid + verifier' };

export interface EvalReport {
	at: string;
	model: string;
	questions: number;
	byLanguage: Record<EvalLanguage, { questions: number; keyword: ModeScore; hybrid: ModeScore }>;
	/** A mode is missing when it did not run; `notes` says why. */
	modes: Partial<Record<EvalMode, ModeScore>>;
	notes: Partial<Record<EvalMode, string>>;
	thresholds: VerifyThresholds;
	unsure: UnsureRate;
	overlap: OverlapRate;
	semantic: boolean;
	gates: { feedback: OrderingGate; verifier: OrderingGate };
	/** The verifier mode ran and held or improved recall@5 and MRR: unsure searches verify by themselves. */
	autoVerify: boolean;
}

const fixed = (value: number): string => value.toFixed(3);

const GATE_VERBS: Record<Exclude<OrderingGate, 'not run'>, string> = { improves: 'improves recall@5 or MRR and lowers neither', holds: 'holds recall@5 and MRR', lowers: 'lowers recall@5 or MRR' };

/** What a gate found against hybrid, with the numbers, and what follows from it. */
function gateLine(what: string, gate: OrderingGate, base: ModeScore | undefined, mode: ModeScore | undefined, note: string | undefined, consequence: { on: string; off: string }): string {
	if (gate === 'not run' || !base || !mode) return `${what}: not judged${note ? ` (${note})` : ''}: ${consequence.off}`;
	const numbers = `recall@5 ${fixed(base.recall5)} -> ${fixed(mode.recall5)}, MRR ${fixed(base.mrr)} -> ${fixed(mode.mrr)}`;
	return `${what}: ${GATE_VERBS[gate]} (${numbers}): ${gate === 'lowers' ? consequence.off : consequence.on}`;
}
const share = (part: number, whole: number): string => `${whole ? Math.round((part / whole) * 100) : 0}%`;

export function evalReportLines(report: EvalReport): string[] {
	const lines = [`eval: ${report.questions} questions (${EVAL_LANGUAGES.map((lang) => `${report.byLanguage[lang].questions} ${lang}`).join(', ')}), model ${report.model}`, `${'mode'.padEnd(20)}recall@5  recall@20  MRR`];
	for (const mode of EVAL_MODES) {
		const score = report.modes[mode];
		const note = report.notes[mode] ? `  (${report.notes[mode]})` : '';
		lines.push(score ? `${MODE_LABELS[mode].padEnd(20)}${fixed(score.recall5).padEnd(10)}${fixed(score.recall20).padEnd(11)}${fixed(score.mrr)}${note}` : `${MODE_LABELS[mode].padEnd(20)}not run${note}`);
	}
	const languages = EVAL_LANGUAGES.filter((lang) => report.byLanguage[lang].questions > 0).map((lang) => `${lang} hybrid ${fixed(report.byLanguage[lang].hybrid.recall20)}, keyword ${fixed(report.byLanguage[lang].keyword.recall20)}`);
	if (languages.length) lines.push(`recall@20 by language: ${languages.join('; ')}`);
	const { unsure, overlap, thresholds } = report;
	const reasons = Object.entries(unsure.byTrigger).map(([trigger, count]) => `${trigger} ${count}`);
	lines.push(
		`unsure fired on ${unsure.fired} of ${unsure.total} questions (${share(unsure.fired, unsure.total)}): ${reasons.join(', ')}`,
		`overlap at ${overlap.level} fired for ${overlap.fired} of ${overlap.total} notes and docs (${share(overlap.fired, overlap.total)})`,
		`thresholds: floor ${thresholds.floor}, confident ${thresholds.confident}, gap ${thresholds.gap}`,
	);
	const keyword = report.modes.keyword;
	const hybrid = report.modes.hybrid;
	if (keyword && hybrid) lines.push(`semantic search: ${report.semantic ? 'on' : 'off'} (hybrid recall@20 ${fixed(hybrid.recall20)} ${report.semantic ? 'beats' : 'does not beat'} keyword only ${fixed(keyword.recall20)})`);
	lines.push(
		gateLine('feedback', report.gates.feedback, report.modes.hybrid, report.modes.feedback, report.notes.feedback, { on: 'you can set DASHBOARD_LIBRARY_FEEDBACK=on', off: 'keep DASHBOARD_LIBRARY_FEEDBACK off' }),
		gateLine('auto-verify', report.gates.verifier, report.modes.hybrid, report.modes.verifier, report.notes.verifier, { on: 'on, an unsure hybrid search is verified by Claude unless --no-verify', off: 'off, search --verify still works by hand' }),
	);
	return lines;
}
