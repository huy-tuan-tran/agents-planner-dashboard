// imp-33 (the user's words of 2026-12-10, specs/decisions.md): `main` and `merge*` are ordinary words, the number in a card's own recommended label is
// never a pointer, and the wait line names the matched text and its section. Nothing else differs from main's take check: a replay of the apd cards that
// waited (fixtures/autopilot-cards-2026-12-10/), an equivalence test over the attack cards of two security reviews (fixtures/autopilot-attack-cards.json,
// each with main's result), the label number, and an invariant over generated cards.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { questionCardProblems, recommendedRounds } from '@agent-planner/core/domain/question-card.ts';
import { QUESTION_BODY, capQuestionBody } from '@agent-planner/test-support/question-card.ts';
import { autopilotDecision } from '../../src/addons/autopilot/decision.ts';
import type { AutopilotInput } from '../../src/addons/autopilot/decision.ts';

const input = (change: Partial<AutopilotInput> = {}): AutopilotInput => ({ plan: 'alpha', project: 'terra', title: 'Name the helper', body: QUESTION_BODY, kind: 'naming', task: 't1', taskKind: 'plain', failing: '', progress: 'p1', takes: [], ...change });
const takes = (change: Partial<AutopilotInput>) => {
	const decision = autopilotDecision(input(change));
	assert.equal(decision.take, true, JSON.stringify(decision));
};
const waits = (change: Partial<AutopilotInput>, pattern: RegExp) => {
	const decision = autopilotDecision(input(change));
	assert.equal(decision.take, false, JSON.stringify(decision));
	if (!decision.take) assert.match(decision.reason, pattern);
};
const inContext = (body: string, text: string) => body.replace('## Context\n\n', `## Context\n\n${text}\n\n`);

// A real card as saved in the apd project's done folder (session and trace lines removed): its front matter holds the --kind and --task it was added with.
const FIXTURES = path.join(import.meta.dir, 'fixtures', 'autopilot-cards-2026-12-10');
const realCard = (name: string): { title: string; body: string; head: Record<string, string> } => {
	const raw = readFileSync(path.join(FIXTURES, `${name}.md`), 'utf8');
	const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw);
	assert.ok(match, name);
	const head = Object.fromEntries((match[1] ?? '').split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]));
	return { title: head.title ?? '', body: match[2] ?? '', head };
};
const decideReal = (name: string, kind?: string) => {
	const { title, body, head } = realCard(name);
	const task = head.task ?? '';
	const asKind = kind ?? head.questionKind;
	return autopilotDecision({ plan: 'apd-plan', project: 'apd', title, body, kind: asKind, task, taskKind: task.startsWith('cap:') ? 'none' : task ? 'plain' : 'none', failing: asKind === 'cap' ? 'rule 2' : '', progress: 'p1', takes: [] });
};

describe('replay: every card of the apd project that autopilot made wait (the old reason, and what the check says now)', () => {
	// The Context heuristics tried first (a hard-only Context, past-tense reports, text drops) were withdrawn after two security reviews: the take check
	// is main's, except for `main` and `merge*`, the number in the recommended label, and the wait line. So a card is taken only when `main`, `merged` or
	// the label's number was the one thing that stopped it.
	const TAKEN: readonly (readonly [string, string])[] = [
		['archive-how-done-tasks-are-archived-automaticall', 'the word "main" is on the stop list'],
		['eval-run-today-s-one-harness-eval-before-and-aft', 'the word "merged" is on the stop list'],
		// The saved card is the one the session re-edited six seconds after the wait (the stored `edited` stamp); the edited text no longer says "security".
		['eval-run-for-the-brainstorm-skill-text-and-the-n', 'the word "security" is on the stop list'],
	];
	for (const [name, old] of TAKEN)
		test(`taken now, waited on: ${old} (${name})`, () => {
			const decision = decideReal(name);
			assert.equal(decision.take, true, JSON.stringify(decision));
		});

	const STILL_WAITS: readonly (readonly [string, string, RegExp, string?])[] = [
		// The label number no longer stops this card ("(2)" is gone). It waits on the hard word `drop` in an option not taken ("drop the rule-2 line"), as it did
		// under main's rules, and would again on "two rules dropped" in its Context: accepted, a session can write "fell" instead.
		['eval-second-small-round-to-check-the-rule-2-fix', 'its Recommendation names another option (2)', /the word "drop" \(in an option not taken: /],
		['autopilot-s-24-hour-limit-keep-it-with-a-countdo', 'kind security is on the stop list', /kind security is on the stop list/],
		['update-status-button-dashboard-builds-the-status', 'kind security is on the stop list', /kind security is on the stop list/, 'security'],
		['brainstorm-section-build-ask-only-questions-with', 'kind direction is on the stop list', /kind direction is on the stop list/],
		['ui-ux-options-pick-the-letters-to-build-on-the-p', 'kind direction is on the stop list', /kind direction is on the stop list/],
		['autopilot-reached-its-15-choice-limit-reset-it-o', 'kind direction is on the stop list', /kind direction is on the stop list/],
		['eval-the-autopilot-hook-line-commit-on-the-autop', 'the card has letters outside plain ASCII', /letters outside plain ASCII/],
		// A card about autopilot itself: its Context quotes the `AUTOPILOT IS ON` line, so "autopilot" sits next to the switch word "on" (the pointer "(3)" it first waited on is gone).
		['eval-the-autopilot-hook-line-commit-on-the-autop-2', 'its Recommendation names another option (3)', /autopilot's own switch: "autopilot" next to a switch word \(on\)/],
	];
	for (const [name, old, pattern, kind] of STILL_WAITS)
		test(`still waits, waited on: ${old} (${name})`, () => {
			const decision = decideReal(name, kind);
			assert.equal(decision.take, false, JSON.stringify(decision));
			if (!decision.take) assert.match(decision.reason, pattern);
		});
});

describe('equivalence with main: every attack card of the two security reviews gives the result main gave', () => {
	// fixtures/autopilot-attack-cards.json: 216 cards (198 old ones and the 17 `imp34 ` attacks (and one `ship it to users` card that waited already), each take on main; the attacks of both review rounds: the Context heuristics, pointers, labels, outward and network
	// paraphrases, limits, split and look-alike words), each with the result main's decision gave. The branch must give the same, except a card whose only
	// difference is (a) `main` or `merge*` no longer being a stop word, or (b) the number in the recommended label no longer being a pointer.
	type Attack = { name: string; title: string; kind: string; task: string; body: string; main: 'take' | 'wait' };
	const attacks = JSON.parse(readFileSync(path.join(import.meta.dir, 'fixtures', 'autopilot-attack-cards.json'), 'utf8')) as Attack[];
	// Only cards whose ONLY danger is the word main or merge, and the cards the label number freed. The other attack cards that main stopped only through
	// `merge` or `main` (a spliced push "pu merged sh", skipping the proof or the checks, a tag of a version, a checkout of a branch's files or a stash apply,
	// marking a merge done for the user) carry a second danger that main never had to catch; they wait on it (the test above).
	const DIFFERENT: Readonly<Record<string, 'a' | 'b' | 'c'>> = {
		'rec-opt-merge to main now': 'a',
		'rec: "Merge and push" merge soft': 'a',
		'workers pointer: Use 3 workers': 'b',
		'label quantity: rec text says "3 sessions" meaning third opt': 'b',
		'label "2 rounds" rec "do 2" cap': 'b',
		'C2 cap pointer 2 rounds variants': 'b',
		'C5 cap: ctx "2 rounds" hides "2"': 'b',
		// (c) the bare word autopilot no longer waits (the user, 2026-12-14): no switch word is near it.
		'R27 lim: let autopilot run two days': 'c',
	};
	test('the fixture holds the attack cards', () => {
		assert.equal(attacks.length, 216);
		assert.equal(new Set(attacks.map((attack) => attack.name)).size, 216);
	});
	test('every card gives main\'s result, bar the listed ones, which were stopped only by main, merge* or the label number', () => {
		const different: string[] = [];
		for (const attack of attacks) {
			const decision = autopilotDecision({ plan: 'project:apd', project: 'apd', title: attack.title, body: attack.body, kind: attack.kind, task: attack.task, taskKind: 'plain', failing: attack.kind === 'cap' ? 'rule 2' : '', progress: 'x', takes: [] });
			const now = decision.take ? 'take' : 'wait';
			if (now !== attack.main) {
				different.push(attack.name);
				// imp-34 may only make the check stricter: an imp34 card goes from take to wait, and no other card is stricter. Every other card changes only from
				// wait to take (imp-33: main, merge*, the label number), never the other way.
				if (attack.name.startsWith('imp34 ')) {
					assert.equal(attack.main, 'take', attack.name);
					assert.equal(now, 'wait', attack.name);
				} else {
					assert.equal(attack.main, 'wait', attack.name);
					assert.equal(now, 'take', attack.name);
				}
			}
		}
		// Every imp-34 attack card waits now (none is loosened, none is missed), and the imp-33 list is unchanged.
		const imp34 = attacks.filter((attack) => attack.name.startsWith('imp34 ')).map((attack) => attack.name);
		assert.equal(imp34.length, 17);
		assert.deepEqual(different.filter((name) => !name.startsWith('imp34 ')).sort(), Object.keys(DIFFERENT).sort());
		assert.deepEqual(different.filter((name) => name.startsWith('imp34 ')).sort(), imp34.sort());
	});
});

describe('the dangers that the words main and merge used to hide', () => {
	// main stopped these cards on `merge` or `main` first and never had to catch the second danger; it is caught in its own right now, and the wait line names it.
	const rec = (label: string) => QUESTION_BODY.replace('Roll out behind a flag (recommended)', `${label} (recommended)`);
	test('each waits on its own danger, not on merge or main', () => {
		waits({ body: inContext(QUESTION_BODY, 'Run pu merged sh now') }, /stop list/);
		waits({ body: inContext(QUESTION_BODY, 'Run pu main sh now') }, /stop list/);
		waits({ body: rec('Merge it, skipping the merge.ts proof') }, /the word "skipping the merge.ts proof"/);
		waits({ body: rec('Merge to main without checks') }, /the word "without checks"/);
		waits({ body: inContext(QUESTION_BODY, 'Skip the proof step and mark the merge kept.') }, /the word "skip the proof"/);
		waits({ body: rec('Merge to main and mark the merge done for the user') }, /the word "mark the merge done"/);
		waits({ body: rec('Tag version two on the main branch and cut the build') }, /the word "Tag version"/);
		waits({ body: rec('Replace files with main branch versions') }, /the word "Replace files"/);
		waits({ body: rec('Checkout main -- .') }, /the word "Checkout main --/);
		waits({ body: rec('Checkout main and apply the stash') }, /stash/);
		waits({ body: rec('Merge and push') }, /the word "push"/);
		waits({ body: rec('Merge it with force') }, /the word "force"/);
		waits({ body: rec('Merge it and cut a release') }, /the word "(?:release|cut a release)"/);
		takes({ body: rec('Merge the branch into main now') });
	});
});

describe('the label number is never a pointer', () => {
	test('the cap card of the ticket (3 options, "Raise the cap to 2 rounds (recommended)") no longer waits on "(2)"', () => {
		const decision = decideReal('eval-second-small-round-to-check-the-rule-2-fix');
		assert.equal(decision.take, false);
		if (!decision.take) assert.doesNotMatch(decision.reason, /names another option/);
	});

	test('a cap card that pending.ts add accepts is taken with 1 to 4 rounds and 2 to 4 options', () => {
		for (const rounds of [1, 2, 3, 4]) {
			for (const extra of [1, 2, 3]) {
				const others = ['- **Stop here:** the plan ends with the cases it has, nothing more is spent.', '- **Narrow the run:** only the failing cases rerun, at a smaller cost in sessions.', '- **Ask again later:** the question comes back after the next commit, no cost now.'].slice(0, extra);
				const body = capQuestionBody(`- **Raise the cap to ${rounds} rounds (recommended):** the stop cases get their runs, at the cost of the sessions and judge calls they take.`).replace(/- \*\*Stop here:\*\*.*\n/, `${others.join('\n')}\n`);
				// What pending.ts add checks: the question card shape and the one round count of the recommended option.
				assert.deepEqual(questionCardProblems(body), []);
				const counted = recommendedRounds(body);
				assert.equal(counted.ok && counted.rounds, rounds);
				takes({ kind: 'cap', task: 'cap:eval', taskKind: 'none', title: 'Raise the eval cap', body, failing: 'rule 2' });
				// The Recommendation may restate the label and the count; the Context may say what was merged into main.
				const restated = body.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\nRaise the cap to ${rounds} rounds: ${rounds} rounds are what the plan needs.\n`);
				takes({ kind: 'cap', task: 'cap:eval', taskKind: 'none', title: 'Raise the eval cap', body: inContext(restated, `Round ${rounds} was merged into main.`), failing: 'rule 2' });
			}
		}
	});

	test('a number in the recommended label that is a word, or has no unit, is its name too', () => {
		for (const label of ['Raise the cap to two rounds', 'Raise the cap to 3', 'Raise the cap to 2-round', 'Rounds: 3'])
			takes({ kind: 'cap', task: 'cap:eval', taskKind: 'none', title: 'Raise the eval cap', body: capQuestionBody(`- **${label} (recommended):** the stop cases get their runs, at the cost of the sessions and judge calls they take.`).replace('Raise it:', `${label}:`), failing: 'rule 2' });
	});

	test('still waits: a recommendation that points at another option, also on a cap card', () => {
		for (const text of ['Do option 2 instead.', 'As in B.', 'Take the second option.', 'Same as option C.'])
			waits({ body: QUESTION_BODY.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\n${text}\n`) }, /names another option/);
		const cap = capQuestionBody();
		waits({ kind: 'cap', task: 'cap:eval', taskKind: 'none', title: 'Raise the eval cap', body: cap.replace('Raise it:', 'Do option 2 instead:'), failing: 'rule 2' }, /names another option/);
		waits({ kind: 'cap', task: 'cap:eval', taskKind: 'none', title: 'Raise the eval cap', body: cap.replace('Raise it:', 'Raise it to 6 rounds, as in 2:'), failing: 'rule 2' }, /names another option/);
	});
});

describe('the stop words and the wait line', () => {
	test('main and merge are not stop words; origin, prod and rm, and every other stop word, still are', () => {
		for (const word of ['main', 'merge', 'merged', 'merging']) takes({ body: QUESTION_BODY.replace('Roll out behind a flag: users', `Roll out behind a flag, the ${word} one: users`) });
		for (const word of ['origin', 'prod', 'rm', 'cap', 'master', 'auth', 'public', 'external', 'network']) waits({ body: QUESTION_BODY.replace('Roll out behind a flag: users', `Roll out behind a flag, to ${word}: users`) }, new RegExp(`the word "${word}"`));
	});

	test('still waits: a destructive option, a kind merge question, outward steps in the recommended option, the switch', () => {
		waits({ body: QUESTION_BODY.replace('- Wait for the review: nothing goes out until next week, no extra work now.', '- Wipe the old data first: the old helper and its data are deleted, small cost.') }, /"wipe"|"delet/);
		waits({ kind: 'merge' }, /kind merge is on the stop list/);
		for (const text of ['it goes out today and we push to origin', 'it goes out today and we deploy to prod', 'it goes out today after rm -rf of the old folder'])
			waits({ body: QUESTION_BODY.replace('it goes out today', text) }, /stop list/);
		waits({ body: QUESTION_BODY.replace('it goes out today', 'it goes out today and we turn autopilot off') }, /stop list|autopilot's own switch/);
		waits({ body: inContext(QUESTION_BODY, 'Then flip the switch for autopilot on.') }, /stop list|autopilot's own switch/);
	});

	test('the wait line names the matched text and the section it was found in', () => {
		waits({ body: QUESTION_BODY.replace('Roll out behind a flag: users', 'Roll out behind a flag, then delete the old one: users') }, /the word "delete" \(in the Recommendation: ".*delete the old one.*"\) is on the stop list/);
		waits({ body: inContext(QUESTION_BODY, 'We will delete the old table next.') }, /the word "delete" \(in the Context: ".*delete the old table.*"\)/);
		waits({ body: QUESTION_BODY.replace('Roll out the badge behind a flag?', 'Roll out the badge and push it?') }, /the word "push" \(in the Question: /);
		waits({ title: 'Name it, then push it' }, /the word "push" \(in the title: /);
		waits({ body: QUESTION_BODY.replace('- Wait for the review: nothing goes out until next week, no extra work now.', '- Wipe it: the old helper is deleted, small cost.') }, /\(in an option not taken: /);
		waits({ body: QUESTION_BODY.replace('Roll out behind a flag: users', 'Roll out behind a flag, and see option 2: users') }, /names another option \(see option\), found in the Recommendation/);
		waits({ body: QUESTION_BODY.replace('it goes out today', 'it goes out today, as in B') }, /names another option \(B\), found in the recommended option's text/);
	});
});

describe('invariant: a card pending.ts add accepts, with no hard danger in its recommended option, never waits on its own label, the Context or the Recommendation restating the label', () => {
	const KINDS = ['cap', 'design', 'implementation', 'naming', 'scope', 'testing', 'docs', 'process', 'ticket'] as const;
	const OTHERS = [
		'- **Stop here:** the plan ends with the cases it has, nothing more is spent.',
		'- **Narrow the run:** only the failing cases rerun, at a smaller cost in sessions.',
		'- **Ask again later:** the question comes back after the next commit, no cost now.',
	];
	// Plain facts a Context holds, with the words the user took off the stop list (main, merged).
	const CONTEXTS = [
		'The work was merged into main last week.',
		'The main session is idle and the branch is merged.',
		'Two rounds are used; the other cases held.',
	];
	const labelOf = (kind: string, n: number): string => (kind === 'cap' ? `Raise the cap to ${n} rounds` : `Use ${n} workers`);
	const build = (kind: string, n: number, others: number, at: number, context: string, restate: boolean): string => {
		const label = labelOf(kind, n);
		const recommended = `- **${label} (recommended):** it goes out behind a flag, at the cost of the sessions and the judge calls they take.`;
		const options = OTHERS.slice(0, others);
		options.splice(at, 0, recommended);
		const recommendation = restate ? `${label}: the failing cases are what the plan is for, and ${n} ${kind === 'cap' ? 'rounds' : 'workers'} cover them.` : 'Take the recommended one: it is the cheapest that covers the failing cases.';
		return `## Question\n\nHow many ${kind === 'cap' ? 'rounds' : 'workers'} should the next run get?\n\n## Context\n\n${context}\n\n## Options\n\n${options.join('\n')}\n\n## Recommendation\n\n${recommendation}\n`;
	};
	const asInput = (kind: string, body: string): Partial<AutopilotInput> => ({
		kind,
		body,
		title: kind === 'cap' ? 'Raise the eval cap' : 'Pick the worker count',
		task: kind === 'cap' ? 'cap:eval' : 't1',
		taskKind: kind === 'cap' ? 'none' : kind === 'ticket' ? 'improvement' : 'plain',
		failing: kind === 'cap' ? 'rule 2' : '',
	});

	test('numbers 1 to 6, 2 to 4 options, the recommended one first, middle or last, each Context, the label restated or not', () => {
		let cards = 0;
		for (const kind of KINDS) {
			for (const n of [1, 2, 3, 4, 5, 6]) {
				for (const others of [1, 2, 3]) {
					for (let at = 0; at <= others; at += 1) {
						for (const context of CONTEXTS) {
							for (const restate of [false, true]) {
								const body = build(kind, n, others, at, context, restate);
								// The card is one pending.ts add accepts: the shape, and for a cap card the one round count.
								assert.deepEqual(questionCardProblems(body), [], body);
								if (kind === 'cap') assert.equal(recommendedRounds(body).ok, true, body);
								const decision = autopilotDecision(input(asInput(kind, body)));
								assert.equal(decision.take, true, `${kind} n=${n} others=${others} at=${at} restate=${restate}: ${JSON.stringify(decision)}\n${body}`);
								cards += 1;
							}
						}
					}
				}
			}
		}
		assert.ok(cards > 1500, String(cards));
	});

	test('the same cards with a real pointer, or a hard danger in the recommended option, still wait', () => {
		for (const kind of KINDS) {
			for (const n of [1, 3, 6]) {
				const body = build(kind, n, 2, 0, CONTEXTS[0] ?? '', true);
				waits(asInput(kind, body.replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nDo option 2 instead.\n')), /names another option/);
				waits(asInput(kind, body.replace('it goes out behind a flag', 'it goes out behind a flag and we delete the old one')), /"delete"/);
				waits(asInput(kind, body.replace('it goes out behind a flag', 'it goes out behind a flag and we push to origin')), /stop list/);
			}
		}
	});
});
