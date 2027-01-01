// The Brainstorm tag pills (apps/web/ui/review/review-view.ts): which pills show with their counts, and which cards a selection keeps.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { askNoMatchText, resolveAskTags, askShownCount, effectiveAskTags, askTagPills, filterAsksByTags, parseAskTags, toggleAskTag } from '../../ui/review/review-view.ts';

const ask = (id: string, askStatus?: string) => ({ id, status: 'pending' as const, outcome: '', reason: '', askStatus });
const cards = [ask('a'), ask('b', 'open'), ask('c', 'idea'), ask('d', 'ready'), ask('e', 'idea')];

test('none selected shows every card', () => {
	assert.deepEqual(filterAsksByTags(cards, []).map((card) => card.id), ['a', 'b', 'c', 'd', 'e']);
});

test('a selection keeps only the cards of those statuses, several at once', () => {
	assert.deepEqual(filterAsksByTags(cards, ['idea']).map((card) => card.id), ['c', 'e']);
	assert.deepEqual(filterAsksByTags(cards, ['open', 'idea']).map((card) => card.id), ['a', 'b', 'c', 'e']);
	assert.deepEqual(filterAsksByTags(cards, ['delete-requested']), []);
});

test('pills carry the count and a status with no cards has none', () => {
	assert.deepEqual(askTagPills(cards).map((pill) => [pill.label, pill.count]), [['Open', 2], ['Ready to task', 1], ['Idea', 2]]);
	assert.deepEqual(askTagPills([]), []);
});

test('toggle and stored selection', () => {
	assert.deepEqual(toggleAskTag([], 'idea'), ['idea']);
	assert.deepEqual(toggleAskTag(['idea', 'open'], 'idea'), ['open']);
	assert.deepEqual(parseAskTags('idea,bogus,open'), ['open', 'idea']);
	assert.deepEqual(parseAskTags(null), []);
});

test('Show all counts only the cards the pressed tags keep', () => {
	const asks = Array.from({ length: 8 }, (_, at) => ({ ...ask(`x${at}`, at < 2 ? 'idea' : at < 4 ? 'ready' : undefined), kind: 'ask' }));
	assert.equal(askShownCount([{ items: asks, selected: [] }]), 8);
	assert.equal(askShownCount([{ items: asks, selected: ['idea'] }]), 2);
	assert.equal(askShownCount([{ items: asks, selected: ['idea', 'ready'] }]), 4);
	assert.equal(askShownCount([{ items: asks, selected: ['idea'] }, { items: asks, selected: [] }]), 10);
	assert.equal(askShownCount([{ items: [{ ...ask('r'), kind: 'question' }], selected: [] }]), 0);
});

test('a saved tag with no cards is ignored, not left hiding every card', () => {
	assert.deepEqual(effectiveAskTags(cards, ['delete-requested']), []);
	assert.deepEqual(effectiveAskTags(cards, ['idea', 'delete-requested']), ['idea']);
	assert.deepEqual(filterAsksByTags(cards, effectiveAskTags(cards, ['delete-requested'])).length, 5);
	const asks = cards.map((card) => ({ ...card, kind: 'ask' }));
	assert.equal(askShownCount([{ items: asks, selected: ['delete-requested'] }]), 5);
});

test('no saved choice shows Open only, a saved empty choice shows all, a saved tag wins', () => {
	assert.deepEqual(filterAsksByTags(cards, resolveAskTags(cards, null)).map((card) => card.id), ['a', 'b']);
	assert.deepEqual(filterAsksByTags(cards, resolveAskTags(cards, [])).map((card) => card.id), ['a', 'b', 'c', 'd', 'e']);
	assert.deepEqual(filterAsksByTags(cards, resolveAskTags(cards, ['idea'])).map((card) => card.id), ['c', 'e']);
	assert.deepEqual(parseAskTags(''), []);
});

test('no Open card and no saved choice keeps Open pressed with a "No open cards" line, never all', () => {
	const noOpen = [ask('c', 'idea'), ask('d', 'ready')];
	const pressed = resolveAskTags(noOpen, null);
	assert.deepEqual(pressed, ['open']);
	assert.deepEqual(filterAsksByTags(noOpen, pressed), []);
	assert.deepEqual(askTagPills(noOpen, pressed).map((pill) => [pill.state, pill.count]), [['open', 0], ['ready', 1], ['idea', 1]]);
	assert.equal(askNoMatchText(null, pressed), 'No open cards');
	assert.equal(askNoMatchText([], ['idea']), 'No cards match these tags');
	assert.equal(askShownCount([{ items: noOpen.map((card) => ({ ...card, kind: 'ask' })), selected: null }]), 0);
});
