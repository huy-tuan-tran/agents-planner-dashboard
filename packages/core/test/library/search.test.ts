// The search maths (packages/core/src/domain/library-search.ts): weighted RRF, the filters and the per-item cap after fusion, the score
// floor, the feedback list and its guards, the "unsure" triggers and the auto-verify gate, and the section --expand adds.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import {
	CHUNKS_PER_ITEM,
	FEEDBACK_HALF_LIFE_DAYS,
	RRF_K,
	aboveFloor,
	capPerItem,
	feedbackDecay,
	fuseResults,
	nearAnyQuery,
	normalizeQuery,
	rankFeedback,
	sectionChunks,
	shouldAutoVerify,
	unsureTriggers,
	weightedRrf,
} from '@agent-planner/core/domain/library-search.ts';
import type { FeedbackSignal, VerifyThresholds } from '@agent-planner/core/domain/library-search.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const hits = (...chunks: string[]) => chunks.map((chunk) => ({ chunk, item: chunk.split(':')[0] ?? chunk }));
const order = (results: readonly { chunk: string }[]) => results.map((result) => result.chunk);

describe('weighted RRF', () => {
	test('each list adds weight / (60 + rank), and a key repeated in one list counts once', () => {
		const scores = weightedRrf([
			{ weight: 1, keys: ['a', 'b', 'a'] },
			{ weight: 0.5, keys: ['b'] },
		]);
		assert.equal(scores.get('a'), 1 / (RRF_K + 1));
		assert.equal(scores.get('b'), 1 / (RRF_K + 2) + 0.5 / (RRF_K + 1));
	});

	test('a chunk both lists rank beats one only one list ranks first', () => {
		const fused = fuseResults({ keyword: hits('x:1', 'y:1'), vector: hits('z:1', 'y:1') });
		assert.equal(fused[0]?.chunk, 'y:1');
		assert.deepEqual([fused[0]?.keywordRank, fused[0]?.vectorRank], [2, 2]);
	});
});

describe('after fusion', () => {
	test('at most 3 chunks per item, then the top k', () => {
		const keyword = hits('a:1', 'a:2', 'a:3', 'a:4', 'b:1', 'c:1');
		const fused = fuseResults({ keyword, vector: [], limit: 4 });
		assert.deepEqual(order(fused), ['a:1', 'a:2', 'a:3', 'b:1']);
		assert.equal(capPerItem(keyword).filter((hit) => hit.item === 'a').length, CHUNKS_PER_ITEM);
	});

	test('filters run after fusion, on every list (feedback included), so a hidden item takes no place', () => {
		const fused = fuseResults({
			keyword: hits('gone:1', 'kept:1'),
			vector: hits('gone:1'),
			feedback: [{ item: 'gone', chunk: 'gone:0' }, { item: 'other', chunk: 'other:0' }],
			keep: (item) => item !== 'gone',
		});
		assert.deepEqual(order(fused), ['kept:1', 'other:0']);
	});

	test('ties go to the chunk id, so the order is stable', () => {
		assert.deepEqual(order(fuseResults({ keyword: [], vector: [], feedback: [{ item: 'b', chunk: 'b:0' }] })), ['b:0']);
		const twice = fuseResults({ keyword: hits('b:1'), vector: hits('a:1') });
		assert.deepEqual(order(twice), ['a:1', 'b:1']);
	});
});

describe('feedback in the fusion', () => {
	test('it enters at weight 0.5: first in feedback and in one list still loses to an item both lists rank near the top', () => {
		const fused = fuseResults({ keyword: hits('liked:1', 'top:1'), vector: hits('top:1'), feedback: [{ item: 'liked', chunk: 'liked:0' }] });
		assert.deepEqual(order(fused), ['top:1', 'liked:1']);
		assert.equal(fused[1]?.feedbackRank, 1);
		assert.equal(fused[1]?.score, 1 / (RRF_K + 1) + 0.5 / (RRF_K + 1));
	});

	test('it does lift an item over one only a single list ranks first', () => {
		const fused = fuseResults({ keyword: hits('single:1', 'liked:1'), vector: hits('liked:1'), feedback: [{ item: 'liked', chunk: 'liked:0' }] });
		assert.equal(fused[0]?.chunk, 'liked:1');
	});

	test('an item only feedback knows shows its own chunk', () => {
		const fused = fuseResults({ keyword: hits('a:1'), vector: [], feedback: [{ item: 'remembered', chunk: 'remembered:0' }] });
		assert.deepEqual(order(fused), ['a:1', 'remembered:0']);
	});

	test('a demotion pushes an item down without removing it', () => {
		const lists = { keyword: hits('bad:1', 'good:1'), vector: hits('bad:1', 'good:1') };
		assert.deepEqual(order(fuseResults(lists)), ['bad:1', 'good:1']);
		assert.deepEqual(order(fuseResults({ ...lists, demotion: new Map([['bad', 0.5]]) })), ['good:1', 'bad:1']);
	});
});

describe('the score floor and queries', () => {
	test('vector hits under the floor are dropped, the rest keep their order', () => {
		assert.deepEqual(aboveFloor([{ score: 0.6 }, { score: 0.25 }, { score: 0.249 }], 0.25), [{ score: 0.6 }, { score: 0.25 }]);
	});

	test('a query is normalised for the cache: NFC, lower case, whitespace collapsed', () => {
		assert.equal(normalizeQuery('  Người\tdùng  RETRY '), normalizeQuery('người dùng retry'));
		assert.equal(normalizeQuery('Người'), 'người');
	});

	test('a past query this close to an eval question is one the eval must ignore', () => {
		const question = new Float32Array([1, 0]);
		assert.equal(nearAnyQuery(new Float32Array([1, 0.1]), [question]), true);
		assert.equal(nearAnyQuery(new Float32Array([1, 1]), [question]), false);
	});
});

describe('the feedback list', () => {
	const now = new Date('2026-11-19T00:00:00Z');
	const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString();
	const signal = (fields: Partial<FeedbackSignal> & Pick<FeedbackSignal, 'item' | 'verdict'>): FeedbackSignal => ({ search: 's1', by: 'agent', at: at(0), similarity: 1, ...fields });

	test('its weight halves every 30 days', () => {
		assert.equal(feedbackDecay(at(0), now), 1);
		assert.ok(Math.abs(feedbackDecay(at(FEEDBACK_HALF_LIFE_DAYS), now) - 0.5) < 1e-9);
		assert.ok(Math.abs(feedbackDecay(at(60), now) - 0.25) < 1e-9);
		assert.equal(feedbackDecay('not a date', now), 0);
		const ranking = rankFeedback([signal({ item: 'old', verdict: 'useful', at: at(60), search: 's1' }), signal({ item: 'new', verdict: 'partly', at: at(0), search: 's2' })], now);
		assert.deepEqual(ranking.items, ['new', 'old'], 'partly today (0.5) beats useful two half-lives ago (0.25)');
	});

	test('only queries with cosine >= 0.85 count', () => {
		assert.deepEqual(rankFeedback([signal({ item: 'a', verdict: 'useful', similarity: 0.84 })], now).items, []);
		assert.deepEqual(rankFeedback([signal({ item: 'a', verdict: 'relevant', similarity: 0.85 })], now).items, ['a']);
	});

	test("an agent's mark beats the verifier's for the same search and item, whatever their order", () => {
		const agentSaysNo = signal({ item: 'a', verdict: 'not-useful', by: 'agent', at: at(1) });
		const verifierSaysYes = signal({ item: 'a', verdict: 'relevant', by: 'verifier', at: at(0) });
		for (const signals of [[agentSaysNo, verifierSaysYes], [verifierSaysYes, agentSaysNo]]) {
			const ranking = rankFeedback(signals, now);
			assert.deepEqual(ranking.items, []);
			assert.ok(defined(ranking.demotion.get('a'), 'the demotion') < 1);
		}
	});

	test('no or not-useful on a near-identical query (>= 0.95) pushes down; on a merely similar one it does nothing', () => {
		const ranking = rankFeedback([signal({ item: 'a', verdict: 'no', by: 'verifier', similarity: 0.96 }), signal({ item: 'b', verdict: 'not-useful', similarity: 0.9 })], now);
		assert.equal(ranking.demotion.get('a'), 0.5);
		assert.equal(ranking.demotion.has('b'), false);
		assert.deepEqual(ranking.items, []);
	});
});

describe('"unsure"', () => {
	const thresholds: VerifyThresholds = { floor: 0.25, confident: 0.6, gap: 0.05 };
	const agreeing = { keywordItems: ['a', 'b', 'c'], vectorItems: ['a', 'b', 'd'] };

	test('every trigger fires as specified, and a sure search fires none', () => {
		assert.deepEqual(unsureTriggers({ vectorScores: [0.8, 0.5], ...agreeing }, thresholds), []);
		assert.deepEqual(unsureTriggers({ vectorScores: [0.5, 0.3], ...agreeing }, thresholds), ['weak-best']);
		assert.deepEqual(unsureTriggers({ vectorScores: [0.8, 0.78], ...agreeing }, thresholds), ['close-top']);
		assert.deepEqual(unsureTriggers({ vectorScores: [0.8, 0.5], keywordItems: ['a', 'x', 'y'], vectorItems: ['a', 'b'] }, thresholds), ['lists-disagree']);
		assert.deepEqual(unsureTriggers({ vectorScores: [0.2], ...agreeing }, thresholds), [], 'a best cosine under the floor is not "between"');
	});

	test('the top 5 compare items, not chunks', () => {
		const sameItemTwice = { vectorScores: [0.9, 0.5], keywordItems: ['a', 'a', 'b'], vectorItems: ['a', 'b'] };
		assert.deepEqual(unsureTriggers(sameItemTwice, thresholds), []);
	});

	test('nothing auto-verifies before the eval wrote thresholds, nor on a keyword-only search', () => {
		const input = { vectorScores: [0.5, 0.49], ...agreeing };
		assert.equal(shouldAutoVerify({ thresholds, autoVerify: true, semantic: true, input }), true);
		assert.equal(shouldAutoVerify({ thresholds: null, autoVerify: true, semantic: true, input }), false);
		assert.equal(shouldAutoVerify({ thresholds, autoVerify: true, semantic: false, input }), false);
		assert.equal(shouldAutoVerify({ thresholds, autoVerify: false, semantic: true, input }), false, 'the eval found the verifier lowers recall@5 or MRR');
	});
});

describe('--expand', () => {
	const chunks = [
		{ ord: 0, heading_path: '' },
		{ ord: 1, heading_path: 'Setup' },
		{ ord: 2, heading_path: 'Use' },
		{ ord: 3, heading_path: 'Use' },
	];

	test("a chunk's section is its item's chunks under the same heading, in order; the summary chunk has none", () => {
		assert.deepEqual(sectionChunks(chunks, defined(chunks[3], 'chunk 3')).map((chunk) => chunk.ord), [2, 3]);
		assert.deepEqual(sectionChunks(chunks, defined(chunks[0], 'chunk 0')), []);
	});
});
