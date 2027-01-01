// The chat engine's prompt registry (apps/server/src/addons/chat-engine/chat-host/prompts.ts): single-use 128-bit ids tied to the root plan and the host run,
// the first answer wins, the rule filter for Allow for this session, answers checked against the captured input, and cards closed by the
// SDK's abort signal.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { DENY_MESSAGE, DETAIL_CAP, OTHER_CAP, PLAN_CAP, PLAN_TOO_LARGE_ERROR, PROMPT_ID_RE, PromptRegistry, SETTLED_ERROR, cardFor, parseAnswers, plainText, questionAnswers, sessionRulesFrom, type PromptAnswerRequest } from '../../src/addons/chat-engine/chat-host/prompts.ts';
import type { SdkPermissionRequest, SdkPermissionResult } from '../../src/addons/chat-engine/chat-host/sdk.ts';
import type { ChatPrompt, ChatPromptQuestion } from '../../src/types.ts';
import { defined, failed, succeeded } from '@agent-planner/test-support/values.ts';

const PLAN = 'alpha';
const EPOCH = 'e1';
const BASH_SUGGESTIONS = [
	{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' },
	{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'projectSettings' },
	{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }], behavior: 'deny', destination: 'localSettings' },
	{ type: 'setMode', mode: 'acceptEdits', destination: 'session' },
	{ type: 'addDirectories', directories: ['/'], destination: 'session' },
];
const QUESTIONS = { questions: [{ question: 'Pick a color', header: 'Color', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }], multiSelect: false }, { question: 'Pick toppings', header: 'Toppings', options: [{ label: 'Cheese', description: '' }, { label: 'Olives', description: '' }, { label: 'Basil', description: '' }], multiSelect: true }] };

/** A registry and its cards as `onChange` saw them. */
function registry() {
	const seen: ChatPrompt[][] = [];
	const prompts = new PromptRegistry(PLAN, EPOCH, () => seen.push(prompts.cards()));
	return { prompts, seen };
}

function ask(prompts: PromptRegistry, toolName: string, input: Record<string, unknown>, extra: Partial<SdkPermissionRequest> = {}) {
	const controller = new AbortController();
	const result: Promise<SdkPermissionResult> = prompts.ask(toolName, input, { signal: controller.signal, ...extra });
	const card = defined(prompts.cards().at(-1), 'the open card');
	return { card, result, controller };
}

const answer = (card: ChatPrompt, fields: Partial<PromptAnswerRequest>): PromptAnswerRequest => ({ promptId: card.id, plan: PLAN, epoch: EPOCH, decision: 'allow', ...fields });

describe('ids and settling', () => {
	test('each card gets a fresh 128-bit hex id, and onChange sees it open and close', async () => {
		const { prompts, seen } = registry();
		const first = ask(prompts, 'Bash', { command: 'ls' });
		const second = ask(prompts, 'Bash', { command: 'pwd' });
		assert.match(first.card.id, PROMPT_ID_RE);
		assert.notEqual(first.card.id, second.card.id);
		assert.equal(prompts.size, 2);
		succeeded(prompts.answer(answer(first.card, {})));
		assert.deepEqual(await first.result, { behavior: 'allow', updatedInput: { command: 'ls' } });
		assert.deepEqual(seen.map((cards) => cards.length), [1, 2, 1]);
	});

	test('the first answer wins; a second one, another plan, another host run and an unknown id are all "settled"', async () => {
		const { prompts } = registry();
		const { card, result } = ask(prompts, 'Bash', { command: 'ls' });
		for (const stale of [answer(card, { plan: 'beta' }), answer(card, { epoch: 'e0' }), answer(card, { promptId: 'f'.repeat(32) }), answer(card, { promptId: 'not-an-id' })]) {
			assert.deepEqual(prompts.answer(stale), { ok: false, code: 'settled', error: SETTLED_ERROR });
		}
		assert.deepEqual(succeeded(prompts.answer(answer(card, { decision: 'deny' }))), { ok: true, decision: 'deny', toolName: 'Bash' });
		assert.deepEqual(await result, { behavior: 'deny', message: DENY_MESSAGE });
		assert.equal(failed(prompts.answer(answer(card, { decision: 'allow' }))).code, 'settled', 'single use');
	});

	test('the SDK aborting the call closes its card with a denial; closeAll denies every open card', async () => {
		const { prompts } = registry();
		const aborted = ask(prompts, 'Bash', { command: 'sleep 9' });
		const left = ask(prompts, 'Read', { file_path: '/x' });
		aborted.controller.abort();
		assert.deepEqual(await aborted.result, { behavior: 'deny', message: DENY_MESSAGE });
		assert.deepEqual(prompts.cards().map((card) => card.id), [left.card.id]);
		assert.equal(failed(prompts.answer(answer(aborted.card, {}))).code, 'settled');
		prompts.closeAll();
		assert.deepEqual(await left.result, { behavior: 'deny', message: DENY_MESSAGE });
		assert.equal(prompts.size, 0);
	});

	test('a call whose signal is already aborted never stays open', async () => {
		const { prompts } = registry();
		const controller = new AbortController();
		controller.abort();
		assert.deepEqual(await prompts.ask('Bash', { command: 'ls' }, { signal: controller.signal }), { behavior: 'deny', message: DENY_MESSAGE });
		assert.equal(prompts.size, 0);
	});
});

describe('approval cards', () => {
	test('Allow for this session keeps only allow rules with a specifier, forced to this session; the card shows their exact text', async () => {
		assert.deepEqual(sessionRulesFrom(BASH_SUGGESTIONS), [{ toolName: 'Bash', ruleContent: 'npm test:*' }]);
		const { prompts } = registry();
		const { card, result } = ask(prompts, 'Bash', { command: 'npm test -- --watch', description: 'run the tests' }, { suggestions: BASH_SUGGESTIONS, title: 'Claude wants to run npm test -- --watch' });
		assert.equal(card.kind, 'approval');
		assert.deepEqual(card.kind === 'approval' && card.sessionRules, ['Bash(npm test:*)']);
		assert.equal(card.title, 'Claude wants to run npm test -- --watch');
		succeeded(prompts.answer(answer(card, { decision: 'allow-session' })));
		assert.deepEqual(await result, { behavior: 'allow', updatedInput: { command: 'npm test -- --watch', description: 'run the tests' }, updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'session' }] });
	});

	test('a rule whose specifier is only wildcards or separators allows the whole tool, so it is never kept', () => {
		const rule = (ruleContent: string) => ({ toolName: 'Bash', ruleContent });
		const suggestions = [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: ['*', ':*', '**', ' * ', '/', './**', '*.*', '::'].map(rule).concat([{ toolName: 'Read', ruleContent: '**' }]) }];
		assert.deepEqual(sessionRulesFrom(suggestions), []);
		const named = [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [rule('ls:*'), rule('*.md'), { toolName: 'Read', ruleContent: './docs/**' }] }];
		assert.deepEqual(sessionRulesFrom(named).map((kept) => kept.ruleContent), ['ls:*', '*.md', './docs/**'], 'a specifier that names something stays');
	});

	test('with no rule to keep (a bare Bash, a deny), Allow for this session is refused as invalid and the card stays open', () => {
		const { prompts } = registry();
		const { card } = ask(prompts, 'Bash', { command: 'make' }, { suggestions: [BASH_SUGGESTIONS[1], BASH_SUGGESTIONS[2]] });
		assert.deepEqual(card.kind === 'approval' && card.sessionRules, []);
		assert.equal(failed(prompts.answer(answer(card, { decision: 'allow-session' }))).code, 'invalid');
		assert.equal(failed(prompts.answer(answer(card, { decision: 'answer' }))).code, 'invalid');
		assert.equal(prompts.size, 1);
	});

	test('every input field is on the card: a Bash command whole with its other fields beside it, another tool\'s whole input as JSON', () => {
		const signal = new AbortController().signal;
		const long = `echo ${'x'.repeat(100_000)}`;
		const bash = cardFor('a'.repeat(32), 'Bash', { command: long, dangerouslyDisableSandbox: true, run_in_background: true }, { signal }, '');
		assert.deepEqual(bash.card.kind === 'approval' && [bash.card.detail, bash.card.detailClipped], [long, false]);
		assert.deepEqual(bash.card.kind === 'approval' && JSON.parse(bash.card.extraInput ?? 'null'), { dangerouslyDisableSandbox: true, run_in_background: true });
		const plain = cardFor('c'.repeat(32), 'Bash', { command: 'ls' }, { signal }, '').card;
		assert.equal(plain.kind === 'approval' && plain.extraInput, null, 'a command alone has no other fields');
		const content = 'y'.repeat(200_000);
		const write = cardFor('b'.repeat(32), 'Write', { file_path: '/f', content }, { signal }, '');
		assert.deepEqual(write.card.kind === 'approval' && [JSON.parse(write.card.detail), write.card.detailClipped, write.card.extraInput], [{ file_path: '/f', content }, false, null]);
	});

	test('an input too large to show whole can only be denied', async () => {
		const { prompts } = registry();
		const { card, result } = ask(prompts, 'Write', { file_path: '/f', content: 'z'.repeat(DETAIL_CAP + 1) });
		assert.ok(card.kind === 'approval' && card.detailClipped);
		assert.match(failed(prompts.answer(answer(card, { decision: 'allow' }))).error, /too large to show whole/);
		succeeded(prompts.answer(answer(card, { decision: 'deny' })));
		assert.deepEqual(await result, { behavior: 'deny', message: DENY_MESSAGE });
	});
});

describe('question cards', () => {
	const questions: ChatPromptQuestion[] = QUESTIONS.questions;

	test('answers are keyed by question text, picked labels must be offered, multi-select joins with ", ", Other is cleaned and capped', async () => {
		assert.deepEqual(succeeded(questionAnswers(questions, { 'Pick a color': { labels: ['Blue'] }, 'Pick toppings': { labels: ['Cheese', 'Basil'], other: 'more\ncheese‮' } })).answers, { 'Pick a color': 'Blue', 'Pick toppings': 'Cheese, Basil, more cheese' });
		assert.equal(succeeded(questionAnswers(questions, { 'Pick a color': { other: 'x'.repeat(OTHER_CAP + 50) }, 'Pick toppings': { labels: ['Olives'] } })).answers['Pick a color']?.length, OTHER_CAP);
		const refused = (answers: Parameters<typeof questionAnswers>[1]) => failed(questionAnswers(questions, answers)).error;
		assert.match(refused({ 'Pick a color': { labels: ['Green'] }, 'Pick toppings': { labels: ['Olives'] } }), /option the question does not offer/);
		assert.match(refused({ 'Pick a color': { labels: ['Red', 'Blue'] }, 'Pick toppings': { labels: ['Olives'] } }), /single-choice question takes one answer/);
		assert.match(refused({ 'Pick a color': { labels: ['Red'], other: 'and green' }, 'Pick toppings': { labels: ['Olives'] } }), /single-choice/);
		assert.match(refused({ 'Pick a color': { labels: ['Red'] } }), /answer every question/);
		assert.match(refused({ 'Pick a color': { labels: ['Red'] }, 'Pick toppings': { other: '  ' } }), /answer every question/);
		assert.match(refused({ 'Pick a color': { labels: ['Red'] }, 'Pick toppings': { labels: ['Olives'] }, 'Pick a size': { other: 'L' } }), /does not ask/);
		assert.match(refused({ 'Pick a color': { labels: ['Red'] }, 'Pick toppings': { labels: ['Olives', 'Olives'] } }), /one option twice/);
		assert.match(refused(undefined), /answer every question/);

		const { prompts } = registry();
		const { card, result } = ask(prompts, 'AskUserQuestion', QUESTIONS);
		assert.deepEqual(card.kind === 'question' && card.questions, questions);
		succeeded(prompts.answer(answer(card, { decision: 'answer', answers: { 'Pick a color': { labels: ['Red'] }, 'Pick toppings': { labels: ['Olives'] } } })));
		assert.deepEqual(await result, { behavior: 'allow', updatedInput: { ...QUESTIONS, answers: { 'Pick a color': 'Red', 'Pick toppings': 'Olives' } } });
	});

	test('a question card takes only an answer; a malformed AskUserQuestion input becomes a plain approval card', () => {
		const { prompts } = registry();
		const { card } = ask(prompts, 'AskUserQuestion', QUESTIONS);
		assert.equal(failed(prompts.answer(answer(card, { decision: 'allow' }))).code, 'invalid');
		assert.equal(ask(prompts, 'AskUserQuestion', { questions: 'nope' }).card.kind, 'approval');
		assert.equal(ask(prompts, 'AskUserQuestion', { questions: [{ question: 'Q', options: [] }] }).card.kind, 'approval');
	});

	test('parseAnswers checks the request shape only', () => {
		assert.deepEqual(parseAnswers({ Q: { labels: ['A'], other: 'B' }, R: {} }), { Q: { labels: ['A'], other: 'B' }, R: {} });
		for (const bad of [[], 'x', { Q: 'A' }, { Q: { labels: 'A' } }, { Q: { labels: [1] } }, { Q: { other: 3 } }, Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`Q${index}`, {}]))]) assert.equal(parseAnswers(bad), null, JSON.stringify(bad));
	});
});

describe('plan cards', () => {
	test('the card shows the plan and its file as text; Approve allows the input, Keep planning denies with the cleaned feedback (or the fixed message)', async () => {
		const { prompts } = registry();
		const input = { plan: '1. Say hi.\n2. Stop.', planFilePath: '/home/u/.claude/plans/x.md' };
		const approve = ask(prompts, 'ExitPlanMode', input);
		assert.deepEqual(approve.card.kind === 'plan' && [approve.card.plan, approve.card.planFilePath], [input.plan, input.planFilePath]);
		assert.equal(failed(prompts.answer(answer(approve.card, { decision: 'allow' }))).code, 'invalid');
		succeeded(prompts.answer(answer(approve.card, { decision: 'plan-approve' })));
		assert.deepEqual(await approve.result, { behavior: 'allow', updatedInput: input });
		const keep = ask(prompts, 'ExitPlanMode', input);
		succeeded(prompts.answer(answer(keep.card, { decision: 'deny', feedback: '  Split step 2\r\ninto two.​ ' })));
		assert.deepEqual(await keep.result, { behavior: 'deny', message: 'Split step 2\ninto two.' });
		const bare = ask(prompts, 'ExitPlanMode', input);
		succeeded(prompts.answer(answer(bare.card, { decision: 'deny' })));
		assert.deepEqual(await bare.result, { behavior: 'deny', message: DENY_MESSAGE });
	});

	test('a plan up to 200,000 characters shows whole and can be approved; a longer one is cut and can only be sent back with Keep planning', async () => {
		const { prompts } = registry();
		const long = 'x'.repeat(PLAN_CAP);
		assert.ok(PLAN_CAP >= 200_000);
		const whole = ask(prompts, 'ExitPlanMode', { plan: long });
		assert.deepEqual(whole.card.kind === 'plan' && [whole.card.plan.length, whole.card.planClipped], [PLAN_CAP, false]);
		succeeded(prompts.answer(answer(whole.card, { decision: 'plan-approve' })));
		assert.deepEqual(await whole.result, { behavior: 'allow', updatedInput: { plan: long } });
		const cut = ask(prompts, 'ExitPlanMode', { plan: `${long}!` });
		assert.deepEqual(cut.card.kind === 'plan' && [cut.card.plan.length, cut.card.planClipped], [PLAN_CAP, true]);
		assert.deepEqual(failed(prompts.answer(answer(cut.card, { decision: 'plan-approve' }))), { ok: false, code: 'invalid', error: PLAN_TOO_LARGE_ERROR });
		assert.equal(prompts.size, 1, 'the card stays open');
		succeeded(prompts.answer(answer(cut.card, { decision: 'deny', feedback: 'Shorter, please.' })));
		assert.deepEqual(await cut.result, { behavior: 'deny', message: 'Shorter, please.' });
	});

	test('plainText drops controls and invisible format characters, folds lines unless asked, and caps', () => {
		assert.equal(plainText('a\u0007b‮c\nd\te', 100), 'abc d e');
		assert.equal(plainText('a\r\nb‍', 100, { lines: true }), 'a\nb');
		assert.equal(plainText('abcdef', 3), 'abc');
	});
});
