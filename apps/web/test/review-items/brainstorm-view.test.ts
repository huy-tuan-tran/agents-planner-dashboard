// Brainstorm on the page (apps/web/ui/review/review-view.ts): which cards go in Brainstorm and which in the review sections, when a card
// can move to Brainstorm, the state badge of an ask, and what the Ask box sends.
import { askRowTags, itemTags, laneLabel } from '../../ui/review/item-tags.ts';
import { ASK_DELETE_CONFIRM, askDeleteRequestText, askNeedsAnswer } from '../../ui/review/review-view.ts';
import { askState, askTransformPhrase } from '@agent-planner/core/domain/ask.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'bun:test';
import { tabCounts } from '../../ui/tabs/tab-route.ts';
import { attentionView } from '../../ui/header/header-view.ts';
import {
	ASK_MAX_CHARS,
	ASK_READ_ONLY_HINT,
	askArchiveNote,
	askBadge,
	readyFirst,
	askOwnsTag,
	askQuestionOf,
	canMoveBackToReview,
	canMoveToBrainstorm,
	ASK_PREVIEW,
	askEnterSubmits,
	inBrainstorm,
	inList,
	afterTransformRequest,
	sendNowTitle,
	inboxCounts,
	kindLabel,
	TRANSFORM_ASK_TEXT,
	transformRequestedText,
} from '../../ui/review/review-view.ts';

const working = { at: '2026-01-01T10:00:00.000Z', note: '', session: 's', trace: 'tr_1', lastActivityAt: '2026-01-01T10:00:00.000Z' };
const card = (kind: string, status: 'pending' | 'pickup' | 'done', extra: Record<string, unknown> = {}) => ({ kind, status, working: null, outcome: undefined, reason: '', ...extra }) as never as Parameters<typeof inList>[0] & Parameters<typeof askBadge>[0] & { kind: string };

test('a live ask is in Brainstorm and in no review section; an archived ask is in Archived like any card', () => {
	const openAsk = card('ask', 'pending');
	const pickedAsk = card('ask', 'pickup');
	const doneAsk = card('ask', 'done');
	for (const status of ['pending', 'pickup', 'working', 'done'] as const) {
		assert.equal(inList(openAsk, status), false, `a pending ask is not in ${status}`);
		assert.equal(inList(pickedAsk, status), false, `a pickup ask is not in ${status}`);
	}
	assert.equal(inList(openAsk, 'pending', 'brainstorm'), true);
	assert.equal(inList(pickedAsk, 'pending', 'brainstorm'), true, 'an ask moved to pickup stays in Brainstorm, with its Complete');
	assert.equal(inList(doneAsk, 'done'), true);
	assert.equal(inList(doneAsk, 'done', 'brainstorm'), false);
	assert.equal(inBrainstorm(doneAsk), false);
});

test('every other card stays in its review section and never in Brainstorm', () => {
	for (const kind of ['question', 'review', 'comments', 'ticket', 'summary']) {
		assert.equal(inList(card(kind, 'pending'), 'pending'), true, kind);
		assert.equal(inList(card(kind, 'pickup'), 'pickup'), true, kind);
		assert.equal(inList(card(kind, 'pickup', { working }), 'working'), true, kind);
		assert.equal(inList(card(kind, 'done'), 'done'), true, kind);
		assert.equal(inList(card(kind, 'pending'), 'pending', 'brainstorm'), false, kind);
	}
});

test('the counts: asks leave the review counts and are counted as Brainstorm; archived ones count as archived', () => {
	const counts = inboxCounts([card('question', 'pending'), card('ask', 'pending'), card('ask', 'pickup'), card('ask', 'pickup', { working }), card('review', 'pickup'), card('ask', 'done'), card('question', 'done')]);
	assert.deepEqual(counts, { pending: 1, pickup: 1, working: 0, archived: 2, brainstorm: 3 });
});

test('an ask does not count as waiting for review (the Review chip, the banner)', () => {
	const pending = [{ status: 'pending', kind: 'ask' }, { status: 'pending', kind: 'question' }];
	assert.equal(tabCounts({ pending }).review, 1);
	const items = [
		{ id: 'a', kind: 'ask', status: 'pending', title: 'why?' },
		{ id: 'q', kind: 'question', status: 'pending', title: 'which?' },
	];
	const only = attentionView({ pending: [items[0]] } as never);
	assert.equal(only.waiting, false);
	assert.equal(attentionView({ pending: items } as never).firstId, 'q');
});

test('Move to Brainstorm shows only on a question or a review still in Pending review', () => {
	assert.equal(canMoveToBrainstorm(card('question', 'pending')), true);
	assert.equal(canMoveToBrainstorm(card('review', 'pending')), true);
	for (const kind of ['ticket', 'summary', 'comments', 'ask']) assert.equal(canMoveToBrainstorm(card(kind, 'pending')), false, kind);
	for (const status of ['pickup', 'done'] as const) assert.equal(canMoveToBrainstorm(card('question', status)), false, status);
});

test('an ask is open (the default, whatever its answers) or ready to task; archived is transformed or closed', () => {
	assert.equal(askState(card('ask', 'pending')), 'open');
	assert.equal(askState(card('ask', 'pending', { answers: 0 })), 'open');
	assert.equal(askState(card('ask', 'pending', { answers: 1 })), 'open', 'an answer is content, not a status');
	assert.equal(askState(card('ask', 'pending', { askStatus: 'ready' })), 'ready');
	assert.equal(askState(card('ask', 'pickup', { askStatus: 'ready', answers: 2 })), 'ready');
	assert.equal(askState(card('ask', 'done', { outcome: 'transformed', reason: 'task-7' })), 'transformed');
	assert.equal(askState(card('ask', 'done', { outcome: 'answered-no-task', reason: 'answered, no task' })), 'closed');
	assert.equal(askState(card('ask', 'done', { outcome: 'discarded' })), 'closed');
});

test('the chip: Open or Ready to task while live; the archive reason once archived; ready cards sort first', () => {
	assert.deepEqual([askBadge(card('ask', 'pending')).tag, askBadge(card('ask', 'pending')).tone], ['Open', 'unanswered']);
	assert.equal(askBadge(card('ask', 'pending', { answers: 3 })).tag, 'Open', 'answers do not change the chip');
	assert.deepEqual([askBadge(card('ask', 'pending', { askStatus: 'ready' })).tag, askBadge(card('ask', 'pending', { askStatus: 'ready' })).state], ['Ready to task', 'ready']);
	const [a, b, c] = [card('ask', 'pending', { id: 'a' }), card('ask', 'pending', { id: 'b', askStatus: 'ready' }), card('ask', 'pending', { id: 'c' })] as never as { id: string; status: string; outcome: string }[];
	assert.deepEqual(readyFirst([a, b, c] as never).map((item) => (item as never as { id: string }).id), ['b', 'a', 'c']);
	const [i1, o1, r1] = [card('ask', 'pending', { id: 'i1', askStatus: 'idea' }), card('ask', 'pending', { id: 'o1' }), card('ask', 'pending', { id: 'r1', askStatus: 'ready' })];
	assert.deepEqual([askBadge(i1).tag, askBadge(i1).state], ['Idea', 'idea'], 'an idea has its own chip');
	assert.deepEqual(readyFirst([i1, o1, r1] as never).map((item) => (item as never as { id: string }).id), ['r1', 'o1', 'i1'], 'ideas sort last');
	assert.equal(askBadge(card('ask', 'done', { outcome: 'transformed', reason: 'ask-task' })).tag, 'transformed -> ask-task');
	assert.equal(askBadge(card('ask', 'done', { outcome: 'answered-no-task', reason: 'answered, no task' })).tag, 'answered, no task');
	assert.deepEqual([askBadge(card('ask', 'done', { outcome: 'discarded' })).tag, askBadge(card('ask', 'done', { outcome: 'discarded' })).tone], ['discarded', 'discarded']);
});

test('the archive note names the task, or the answer-no-task note the user gave', () => {
	assert.match(askArchiveNote(card('ask', 'done', { outcome: 'transformed', reason: 'ask-task' })), /task ask-task/);
	assert.equal(askArchiveNote(card('ask', 'done', { outcome: 'answered-no-task', reason: 'answered, no task' })), 'Answered, no task.');
	assert.equal(askArchiveNote(card('ask', 'done', { outcome: 'answered-no-task', reason: 'answered, no task: covered in chat' })), 'Answered, no task: covered in chat.');
});

test('an ask own badge replaces the outcome tag only where the outcome tags would be wrong for it', () => {
	assert.equal(askOwnsTag(card('ask', 'pickup')), true, 'live without an outcome: not "no comment yet"');
	assert.equal(askOwnsTag(card('ask', 'done', { outcome: 'transformed' })), true);
	assert.equal(askOwnsTag(card('ask', 'done', { outcome: 'answered-no-task' })), true);
	assert.equal(askOwnsTag(card('ask', 'pickup', { outcome: 'user-complete' })), false, 'completed by you keeps its tag');
	assert.equal(askOwnsTag(card('ask', 'done', { outcome: 'discarded' })), false);
	assert.equal(askOwnsTag(card('question', 'pickup')), false);
});

test('an ask that became a task is not moved back to review; other archived cards and asks are', () => {
	assert.equal(canMoveBackToReview(card('ask', 'done', { outcome: 'transformed', reason: 't' })), false);
	assert.equal(canMoveBackToReview(card('ask', 'done', { outcome: 'answered-no-task' })), true);
	assert.equal(canMoveBackToReview(card('question', 'done', { outcome: 'transformed' })), true);
});

test('Send to Brainstorm on an ask does not promise an in-place edit; it names the Brainstorm session', () => {
	assert.doesNotMatch(sendNowTitle({ kind: 'ask' }), /edit this item in place/);
	assert.match(sendNowTitle({ kind: 'ask' }), /Brainstorm session.*never goes to the main session/);
	assert.match(sendNowTitle({ kind: 'question' }), /edit this item in place/);
});

test('the card pill says Ask, the hint says read only and and names no command', () => {
	assert.equal(kindLabel({ kind: 'ask' } as never), 'Ask');
	assert.match(ASK_READ_ONLY_HINT, /^Read only: answers only\. It becomes a task only when you press Turn into a task\.$/);
	assert.equal(askTransformPhrase('20261208-ask-why'), 'turn 20261208-ask-why into a task');
});

test('the Ask box sends the trimmed question; empty or over the route limit is refused before any request', () => {
	assert.deepEqual(askQuestionOf('  why a queue?  \n'), { question: 'why a queue?' });
	assert.ok('error' in askQuestionOf('   '));
	assert.deepEqual(askQuestionOf('x'.repeat(ASK_MAX_CHARS)), { question: 'x'.repeat(ASK_MAX_CHARS) });
	assert.ok('error' in askQuestionOf('x'.repeat(ASK_MAX_CHARS + 1)));
});

// The Brainstorm panel is its own section above Pending review, with compact ask cards (the page sources are read, the pages need a browser).
const source = (file: string) => readFileSync(new URL(`../../ui/${file}`, import.meta.url), 'utf8');

test('Brainstorm is its own foldable section above Pending review, and its list shows a few asks until Show all', () => {
	const section = source('review/ReviewSection.svelte');
	assert.ok(section.indexOf('id="brainstorm-section"') < section.indexOf('id="pending-section"'));
	for (const id of ["brainstorm-fold", "brainstorm-show-all", "brainstorm-count"]) assert.ok(section.includes(`id="${id}"`), id);
	assert.ok(ASK_PREVIEW >= 3 && ASK_PREVIEW <= 6);
	assert.equal(inList(card('ask', 'pending'), 'pending', 'review'), false);
	assert.equal(inList(card('ask', 'pickup'), 'pickup', 'review'), false);
});

test('an ask row in the panel is one line: tags, title and Open, with no body, hint or phrase', () => {
	const pending = source('review/Pending.svelte');
	const start = pending.indexOf("{#if lane === 'brainstorm'}");
	const compact = pending.slice(start, pending.indexOf('{:else}', start));
	assert.ok(compact.length > 0);
	for (const wanted of ['<ItemTags', 'item.title', 'open-detail']) assert.ok(compact.includes(wanted), wanted);
	assert.ok(compact.includes('askActions(item)') && pending.includes('<TransformAskButton page={store.plan} id={item.id}'), 'the row carries the Turn into a task button, in its menu');
	for (const banned of ['item.body', 'parseMarkdown', 'ASK_READ_ONLY_HINT', 'askTransformPhrase']) assert.ok(!compact.includes(banned), banned);
	const detail = source('detail/DetailPanel.svelte');
	for (const wanted of ['ASK_READ_ONLY_HINT', '<TransformAskButton']) assert.ok(detail.includes(wanted), wanted);
	for (const gone of ['askTransformPhrase', 'data-ask-phrase', 'askTransformLine', 'ask.ts', 'The command that turns it into a task']) assert.ok(!detail.includes(gone) && !pending.includes(gone), `the typed phrase and its Copy hint are gone: ${gone}`);
	assert.ok(!detail.includes('clipboard'));
});

test('Turn into a task confirms first, then posts guarded JSON to /api/brainstorm/transform; once requested it shows the request and no button', () => {
	const button = source('review/TransformAskButton.svelte');
	for (const wanted of ['TRANSFORM_ASK_TEXT', 'Turn into a task', 'Yes, turn it into a task', 'requestTransform(page, id)', 'data-ask-transform-requested']) assert.ok(button.includes(wanted), wanted);
	assert.ok(button.includes('onclick={() => (confirming = true)}'), 'the first click only opens the confirm');
	assert.equal(button.split('requestTransform(').length - 1, 1, 'only the confirm posts');
	const state = source('review/brainstorm-state.svelte.ts');
	assert.match(state, /postJson<[^>]*>\(url\('\/api\/brainstorm\/transform'\), \{ \.\.\.pageRefOf\(plan\), id \}\)/);
	assert.match(TRANSFORM_ASK_TEXT, /the main session is told/);
	assert.match(transformRequestedText('2026-12-08T10:00:00.000Z'), /^Turn into a task requested at .*: waits for the main session, which sees it at its next message/);
	assert.match(transformRequestedText(''), /^Turn into a task requested: /);
});

test('an ask with Turn into a task requested leaves Brainstorm for Ready for pickup (or Picked up once worked on)', () => {
	const asked = card('ask', 'pickup', { askTransformRequested: '2026-12-09T10:00:00.000Z' });
	assert.equal(inBrainstorm(asked), false);
	assert.equal(inList(asked, 'pending', 'brainstorm'), false);
	assert.equal(inList(asked, 'pickup'), true);
	assert.equal(inList(asked, 'working'), false);
	assert.equal(inList(card('ask', 'pickup', { askTransformRequested: 'x', working }), 'working'), true);
	assert.equal(inList(card('ask', 'done', { askTransformRequested: 'x' }), 'done'), true);
	assert.deepEqual(inboxCounts([card('ask', 'pending'), asked]), { pending: 0, pickup: 1, working: 0, archived: 0, brainstorm: 1 });
	assert.equal(laneLabel({ ...asked, kind: 'ask' } as never), 'Ready for pickup');
	// Withdrawing (leaving pickup) clears the stamp: the ask is back in Brainstorm.
	assert.equal(inBrainstorm({ ...asked, askTransformRequested: undefined }), true);
});

test('Turn into a task puts the card in the pickup lane the moment the POST resolves, in the plan and the project snapshots', () => {
	const ask = { id: 'ask1', kind: 'ask', status: 'pending', title: 'why?' };
	const other = { id: 'q1', kind: 'question', status: 'pending', title: 'which?' };
	const next = afterTransformRequest({ payload: { pending: [ask, other] } as never, project: { planInboxes: [{ plan: 'p', pending: [{ ...ask }] }] } as never }, 'ask1', '2026-12-09T10:00:00.000Z');
	const items = (next.payload as never as { pending: Parameters<typeof inList>[0][] }).pending;
	assert.equal(inList(items[0]!, 'pickup'), true, 'in Ready for pickup');
	assert.equal(inList(items[0]!, 'pending', 'brainstorm'), false, 'and out of Brainstorm');
	assert.equal(inList(items[1]!, 'pending'), true, 'another card is untouched');
	assert.equal(inList((next.project as never as { planInboxes: { pending: never[] }[] }).planInboxes[0]!.pending[0]!, 'pickup'), true);
	// requestTransform applies it straight after its POST, with no snapshot wait.
	const state = source('review/brainstorm-state.svelte.ts');
	assert.match(state, /await postJson<[^>]*>\(url\('\/api\/brainstorm\/transform'\)[\s\S]*afterTransformRequest\(/);
});

test('Ask box keys: Enter submits, Shift+Enter is a newline, composing and blank text never submit, busy waits', () => {
	assert.equal(askEnterSubmits({ key: 'Enter', shiftKey: false }, 'why?', false), true);
	assert.equal(askEnterSubmits({ key: 'Enter', shiftKey: true }, 'why?', false), false);
	assert.equal(askEnterSubmits({ key: 'Enter', shiftKey: false, isComposing: true }, 'why?', false), false);
	assert.equal(askEnterSubmits({ key: 'Enter', shiftKey: false, keyCode: 229 }, 'why?', false), false);
	assert.equal(askEnterSubmits({ key: 'Enter', shiftKey: false }, '  \n ', false), false);
	assert.equal(askEnterSubmits({ key: 'Enter', shiftKey: false }, 'why?', true), false);
	assert.equal(askEnterSubmits({ key: 'a', shiftKey: false }, 'why?', false), false);
});

test('one shared Ask composer (the Main session composer under it) is mounted in the Brainstorm panel after its cards and in the Sessions tab, and handles Enter with askEnterSubmits', () => {
	const section = source('review/ReviewSection.svelte');
	assert.match(section, /<AskComposer idPrefix="brainstorm" box=\{brainstorm\} oneRow>/);
	assert.ok(section.indexOf('<AskComposer') > section.indexOf('{@render askCards()}'), 'composer after the cards');
	assert.match(section, /<Head \/>/, 'the add-on control rides in the composer controls');
	assert.doesNotMatch(section, /<textarea|<form/, 'no textarea or form of its own: the shared composer draws them');
	const log = source('addons/chat-engine/AskLogSection.svelte');
	assert.match(log, /<AskComposer idPrefix="ask-log" box=\{askLog\}/);
	const composer = source('review/AskComposer.svelte');
	assert.match(composer, /<ChatComposer/);
	assert.match(composer, /askEnterSubmits\(event, box\.draft/);
	assert.match(composer, /\(sendFn \?\? sendFromPanel\)\(box\)/);
	assert.match(composer, /placeholder=\{oneRow \? ONE_ROW_PLACEHOLDER : placeholder\}/);
	assert.match(composer, /PLACEHOLDER = 'Ask \(saved to Brainstorm\)'/);
	const chat = source('chat/ChatComposer.svelte');
	assert.match(chat, /<textarea id=\{inputId\}/, 'the Main session composer is the one textarea');
	assert.match(composer, /\n\taskRow\n/, 'the status left, the buttons right, Ask last');
	assert.match(source('chat/ChatComposer.svelte'), /class:is-ask-row=\{askRow\}/);
	assert.doesNotMatch(log, /onstop=/, 'the chat composer row keeps only Ask: Restart and Stop are in the heading');
	const bar = source('addons/chat-engine/AskSessionBar.svelte');
	assert.match(bar, /\.ask-bar \{ display: contents/);
	assert.match(bar, /\.ask-line \{[^}]*text-overflow: ellipsis[^}]*white-space: nowrap/);
});


test('an ask card has Delete with a confirm step, and shows a delete request from the Brainstorm session with Confirm delete and Keep: the user\'s own clicks on the guarded route, in the panel\'s compact card, the item\'s page and the full card', () => {
	assert.equal(askDeleteRequestText('a duplicate'), 'Delete requested by the Brainstorm session: a duplicate');
	assert.equal(askDeleteRequestText(undefined), 'Delete requested by the Brainstorm session');
	assert.match(ASK_DELETE_CONFIRM, /for good.*comments go with it.*nothing is archived/);
	const controls = source('review/AskDeleteControls.svelte');
	assert.match(controls, /item\.status === 'pending' && !item\.askTransformRequested/, 'only an ask waiting in Pending review, never one in transform pickup');
	assert.match(controls, /\{askDeleteRequestText\(item\.askDeleteReason\)\}/, 'the reason is drawn as text');
	assert.match(controls, /disabled=\{busy\} onclick=\{\(\) => post\(changed \? \{ restamp: true \} : \{\}, 'Not deleted'\)\}>Confirm delete/, 'a card changed since the request: the first Confirm re-binds it');
	assert.match(controls, /Changed since the delete was requested/);
	assert.match(controls, /post\(\{ keep: true \}, 'Not kept'\)\}>Keep/);
	assert.match(controls, /url\('\/api\/brainstorm\/delete'\)/);
	assert.match(controls, /\{ASK_DELETE_CONFIRM\}/);
	assert.match(controls, />Yes, delete it</);
	assert.doesNotMatch(controls, /\{@html/);
	const pending = source('review/Pending.svelte');
	const row = pending.slice(pending.indexOf('class="item ask-row"'), pending.indexOf('</article>', pending.indexOf('class="item ask-row"')));
	const actions = pending.slice(pending.indexOf('{#snippet askActions'), pending.indexOf('{/snippet}', pending.indexOf('{#snippet askActions')));
	assert.match(actions, /<AskDeleteControls page=\{store\.plan\} \{item\} plan=\{askListActions\(item\)\} \/>/, 'the row\'s actions hold it');
	assert.match(row, /<details class="ask-menu">[\s\S]*\{@render askActions\(item\)\}/, 'in the ... menu under the one-line row');
	assert.match(row, /\{#if askNeedsAnswer\(item\)\}<div class="ask-row-decision">\{@render askActions\(item\)\}/, 'a requested delete waits under the row, never hidden in the menu');
	assert.match(source('detail/DetailPanel.svelte'), /<AskDeleteControls page=\{pageId\} item=\{liveAsk\} \{plan\} \/>/, 'the item\'s own page shows it');
});


test('an ask row is one line: the kind tag, the state tag only when it is not Open, the title with its whole text as the tooltip, and Open', () => {
	const open = { kind: 'ask', status: 'pending', askStatus: 'open' } as never;
	const ready = { kind: 'ask', status: 'pending', askStatus: 'ready' } as never;
	assert.deepEqual(askRowTags(itemTags(open, { size: 'compact' })).map((tag) => tag.text), ['Ask']);
	assert.deepEqual(askRowTags(itemTags(ready, { size: 'compact' })).map((tag) => tag.text), ['Ask', 'Ready to task']);
	assert.equal(askNeedsAnswer({ status: 'pending', askStatus: 'open' } as never), false);
	assert.equal(askNeedsAnswer({ status: 'pending', askStatus: 'delete-requested', askDeleteRequested: '2026-12-21T10:00:00Z' } as never), true);
	const pending = source('review/Pending.svelte');
	assert.match(pending, /class="item-title is-static ask-row-title" title=\{item\.title\}>\{item\.title\}<\/span>/, 'the title is text, its tooltip the whole title');
	assert.match(pending, /\.ask-row-line \.ask-row-title \{[^}]*white-space: nowrap/, 'cut to one line');
	assert.match(pending, /class="quiet-link open-detail" href=\{`#review\/\$\{encodeURIComponent\(item\.id\)\}`\}/, 'Open goes to the ask\'s own page');
});

test('the Brainstorm panel\'s composer is one row: the field, Send and a ... menu with the session controls', () => {
	assert.match(source('review/ReviewSection.svelte'), /<AskComposer idPrefix="brainstorm" box=\{brainstorm\} oneRow>/);
	assert.match(source('review/AskComposer.svelte'), /\{oneRow\}/);
	const composer = source('chat/ChatComposer.svelte');
	assert.match(composer, /rows=\{oneRow \? 1 : 2\}/);
	assert.match(composer, /\{#if oneRow && controls\}\s*<details class="chat-more">/);
});
