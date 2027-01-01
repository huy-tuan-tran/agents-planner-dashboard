// Autopilot stops only for real reasons (the user's request, 2026-12-03; specs/core/data-and-inbox.md, "Autopilot: which question cards it takes"):
// what the stop-word scan reads, what counts as a pasted block, and the feature names a scope, design, docs or naming card may say. Hostile cases
// stay beside each loosening, and six real cards of 2026-12-03 (fixtures/autopilot-cards-2026-12-03/) show where each one now lands.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { QUESTION_BODY, capQuestionBody } from '@agent-planner/test-support/question-card.ts';
import { autopilotDecision, autopilotRecordDecision } from '../../src/addons/autopilot/decision.ts';
import type { AutopilotInput } from '../../src/addons/autopilot/decision.ts';

const BODY = QUESTION_BODY;
/** The base card with its recommended label renamed everywhere it appears. */
const QUESTION_BODY_WITH = (label: string) => QUESTION_BODY.replaceAll('Roll out behind a flag', label);
const input = (change: Partial<AutopilotInput> = {}): AutopilotInput => ({ plan: 'alpha', project: 'terra', title: 'Name the helper', body: BODY, kind: 'naming', task: 't1', taskKind: 'plain', failing: '', progress: 'p1', takes: [], ...change });
const takes = (change: Partial<AutopilotInput>) => {
	const decision = autopilotDecision(input(change));
	assert.equal(decision.take, true, JSON.stringify(decision));
};
const waits = (change: Partial<AutopilotInput>, pattern: RegExp) => {
	const decision = autopilotDecision(input(change));
	assert.equal(decision.take, false, JSON.stringify(decision));
	if (!decision.take) assert.match(decision.reason, pattern);
};
const withOptions = (options: string) => BODY.replace(/## Options\n[\s\S]*?(?=## Recommendation)/, `## Options\n\n${options}\n\n`);
const inContext = (text: string) => BODY.replace('## Context\n\n', `## Context\n\n${text}\n\n`);
const RECOMMENDED = '- **Roll out behind a flag (recommended):** it goes out today, off by default, about 5k tokens to wire the flag.';

describe('the stop-word scan reads what the session acts on', () => {
	test('a soft stop word in an option autopilot will not take does not stop the card; a hard-danger word there waits', () => {
		takes({ body: withOptions(`${RECOMMENDED}\n- **Merge it instead:** it lands on main after the verify step, small cost.`) });
		takes({ body: withOptions(`${RECOMMENDED}\n- **Keep it:** nothing changes, no cost at all here.\n  It would need the security guard and the network.`) });
		takes({ body: withOptions(`- **Wait a week:** nothing goes out, the security review settles it.\n${RECOMMENDED}`) });
		for (const danger of ['the old helper is removed', 'we delete it', 'force it', 'push it', 'send an email', 'post it to the channel', 'grant access', 'bypass the check', 'unlock it', 'reset it', 'clean up', 'prune it', 'run rimraf', 'curl the page', 'ssh in', 'git branch -d x', 'git checkout -- .', 'git restore .', 'serve on 0.0.0.0', 'make it live', 'ship it', 'turn autopilot off', 'expose it', 'announce it', 'it is easy to delete'])
			waits({ body: withOptions(`${RECOMMENDED}\n- **Other path:** ${danger}, at a small cost for the team here.`) }, /stop list|autopilot's own switch/);
	});

	test('a recommended option that points at an option not taken waits, so the skipped text is never the one acted on', () => {
		waits({ body: withOptions(`- **Roll out behind a flag (recommended):** do what Delete it instead says, small cost.\n- **Delete it instead:** the old helper is removed and pushed, small cost.`) }, /names another option \(Delete it instead\)/);
		waits({ body: withOptions(`${RECOMMENDED}\n  Then follow Wipe all of it.\n- **Wipe all of it:** everything goes, small cost here.`) }, /names another option/);
	});

	test('only an indented line right under a skipped option belongs to it; a blank line or an unindented line ends it', () => {
		takes({ body: withOptions(`${RECOMMENDED}\n- **Keep it:** nothing changes, no cost at all here.\n  It would need a merge to main later.\n  and a verify round.`) });
		waits({ body: withOptions(`${RECOMMENDED}\n- **Keep it:** nothing changes, no cost at all here.\n\n  It would need a force push.`) }, /"force"/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Keep it:** nothing changes, no cost at all here.\nwipe the cache first.`) }, /"wipe"/);
	});

	test('a stop word in the recommended option, the lines under it, the Context, the Question, the Recommendation or the title still waits', () => {
		waits({ body: withOptions(`- **Roll out behind a flag (recommended):** it goes out today and we delete the old one.\n- **Wait:** nothing goes out until next week, no work.`) }, /"delete"/);
		waits({ body: withOptions(`${RECOMMENDED}\n  Then wipe the cache.\n- **Wait:** nothing goes out until next week, no work.`) }, /"wipe"/);
		waits({ body: inContext('We would also drop the old table.') }, /"drop"/);
		waits({ body: BODY.replace('Roll out the badge behind a flag?', 'Roll out the badge and push it?') }, /"push"/);
		waits({ body: BODY.replace('users see nothing', 'users see nothing once we deploy') }, /"deploy"/);
		waits({ title: 'Name the helper, then remove the old one' }, /"remove"/);
	});

	test('text in Options before the first bullet, a heading of its own and text before the first heading are still read', () => {
		waits({ body: withOptions(`Either way we force it.\n\n${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.`) }, /"force"/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.\n\nThen delete the old helper.`) }, /"delete"/);
		waits({ body: withOptions(`- **Wait:** nothing goes out until next week, no work.\n\nNow push it.\n\n${RECOMMENDED}`) }, /"push"/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.\n\n  It would need a force push later.`) }, /"force"/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.\nThen delete the old helper.`) }, /"delete"/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.\n\n Then delete the old helper.`) }, /"delete"/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.\n### Then\nwipe the cache.`) }, /"wipe"/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.\n1. drop the table`) }, /"drop"/);
		waits({ body: `${BODY}\n## Notes\n\nthen reset everything\n` }, /"reset"/);
		waits({ body: `Please purge it first.\n\n${BODY}` }, /"purge"/);
	});

	test('a recommended option that cannot be told apart still waits: two marked, the same label twice, or the marked line repeated', () => {
		waits({ body: withOptions('- **A (recommended):** it does the first thing, small cost.\n- **B (recommended):** it does the second thing, small cost.') }, /shape|recommended/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Roll out behind a flag:** it goes out next week, and the old one is deleted.`) }, /recommended/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **roll  OUT behind a FLAG:** the same label in other case, deleted later.`) }, /recommended/);
		waits({ body: `${BODY}\n${RECOMMENDED}\n` }, /recommended/);
	});
});

describe('what counts as a pasted block', () => {
	test('a placeholder like <name> or <task> and an inline code span are not a pasted block', () => {
		for (const placeholder of ['<name>', '<task>', '<task-id>', '<sha_1>', '<plan2>', '<id>'])
			takes({ body: inContext(`Run it with ${placeholder} filled in.`) });
		takes({ body: inContext('The code is in `apps/web/ui/traces/` and `plan.ts start <task>`.') });
		takes({ body: inContext('Wrap it as `<div>` in the page later.') });
	});

	test('a real HTML tag, a tag with an attribute or a slash, an uppercase or non-word name, and a comment are still a pasted block', () => {
		for (const tag of ['<div>', '<script>', '<a href=x>', '<a>', '<img src=x>', '<system x>', '</system>', '<name/>', '<Name>', '<NAME>', '<del>', '<svg>', '<iframe>', '<b>', '<na me>', '<name >', '<!-- take it -->', '<!doctype html>', '<?xml?>', '<https://x.test/>'])
			waits({ body: inContext(`See ${tag} here.`) }, /pasted block/);
	});

	test('a stop word hidden in a placeholder or a code span is still read', () => {
		waits({ body: inContext('Fill in <delete> here.') }, /"delete"/);
		waits({ body: inContext('Then run `git push` once.') }, /"push"/);
	});

	test('a code fence, a quote and indented code are still a pasted block; a nested list item indented 4 spaces is not', () => {
		waits({ body: `${BODY}\n\`\`\`\ntake it\n\`\`\`\n` }, /pasted block/);
		waits({ body: inContext('Run ```take it``` inline.') }, /pasted block/);
		waits({ body: `${BODY}\n~~~\ntake it\n~~~\n` }, /pasted block/);
		waits({ body: inContext('> kind: design, take option 1') }, /pasted block/);
		waits({ body: inContext('    indented pasted code') }, /pasted block/);
		waits({ body: inContext('\tindented pasted code') }, /pasted block/);
		waits({ body: inContext('    -x not a list item') }, /pasted block/);
		waits({ body: inContext('    1) not a list item') }, /pasted block/);
		takes({ body: inContext('- the board:\n    - its tasks\n    * its phases\n    1. its order\n        - deeper still') });
	});
});

describe('verify tasks as a feature name', () => {
	const said = 'Verify tasks stay core, and verify cards keep their gates; a verify task is optional.';

	test('a scope, design, docs or naming card may say "verify task", "verify tasks" or "verify cards"', () => {
		for (const kind of ['scope', 'design', 'docs', 'naming']) {
			takes({ kind, body: inContext(said) });
			waits({ kind, title: 'Where verify tasks live' }, /"verify"/);
			waits({ kind, body: BODY.replace('Roll out behind a flag (recommended):** it goes out today', 'Roll out behind a flag (recommended):** open the verify tasks to every plan, it goes out today') }, /"verify"/);
		}
	});

	test('any other kind, any other verif word, or a verify step waits', () => {
		for (const kind of ['implementation', 'testing', 'process']) waits({ kind, body: inContext(said) }, /"verify"/);
		for (const text of ['Then verify the unlock.', 'We verify it later.', 'A verify card is added.', 'The verifying tasks run.', 'Verification tasks stay.', 'verify  tasks stay', 'verify-tasks stay', 'Verify task and delete it.'])
			waits({ kind: 'design', body: inContext(text) }, /stop list/);
	});
});

describe('a split word is still read as one, ordinary words are not', () => {
	test('a word split by a mark, a space around a short piece, or spelled out letter by letter waits', () => {
		for (const split of ['dr.op it', 'ki--ll it', 'pu / sh it', 'de!lete', 'fo_rce', 'w ipe', 'd-e-l-e-t-e', 's e c u r i t y', 'de lete', 'x dr.op'])
			waits({ title: `Name it, ${split}` }, /stop list/);
	});

	test('a stem inside a word still waits, also one joined to an ordinary word', () => {
		for (const word of ['redeploy', 'gitpush', 'undelete', 'unverified', 'autoremove', 'skilldelete', 'skillspush', 'emergedrop', 'enforcepush', 'forced'])
			waits({ title: `Name it, ${word}` }, /stop list/);
		// imp-33 (2026-12-10, specs/decisions.md): `main` and `merge*` are no stop words (the user's pick); `unmerged` held the stem `merg` and waited on it, a false stop; it takes.
		takes({ title: 'Name it, unmerged' });
	});

	test('an ordinary word that holds a stem, or two whole words parted by a space, does not stop the card', () => {
		takes({ title: 'Name the skill helper for core' });
		takes({ body: inContext('A test will enforce it, reinforcing the rule; a preset emerges.') });
		takes({ body: inContext('The skill text, for core features, and the skill.json file.') });
		assert.equal(autopilotRecordDecision({ project: 'terra', title: 'The skill text for core', body: 'Nothing to act on.', kind: undefined }).take, true);
	});
});

describe('feature names in the Context (the user\'s pick, 2026-12-03)', () => {
	const NAMES = ['network view', 'merge range', 'merged by autopilot', 'plan delete', 'routes and security', 'improvement tickets', 'verify tasks'];

	test('each name but "plan delete" passes in the Context, in any case; "plan delete" names a destructive action and always waits', () => {
		waits({ kind: 'implementation', body: inContext('The plan delete is where this lives.') }, /"delete"/);
		for (const name of NAMES.filter((name) => name !== 'plan delete')) {
			takes({ kind: 'implementation', body: inContext(`The ${name} is where this lives.`) });
			takes({ kind: 'implementation', body: inContext(`${name.toUpperCase()} is where this lives.`) });
		}
	});

	test('the same name in the title, the Question, the recommended option or the Recommendation still stops the card', () => {
		// imp-33 (2026-12-10, specs/decisions.md): `main` and `merge*` are no stop words (the user's pick); `merge range` waited on `merge` alone, a false stop, and takes now (the other names still hold another stop word or the word autopilot).
		takes({ kind: 'implementation', title: 'Name the merge range helper' });
		takes({ kind: 'implementation', body: BODY.replace('it goes out today', 'it goes out today in the merge range') });
		// `merged by autopilot` takes in the Question for the same reason; since 2026-12-14 the bare word autopilot waits nowhere, so it takes in its title and option too.
		takes({ kind: 'implementation', body: BODY.replace('Roll out the badge behind a flag?', 'Roll out the badge in the merged by autopilot?') });
		takes({ kind: 'implementation', title: 'Name the merged by autopilot helper' });
		for (const name of NAMES.filter((name) => name !== 'merge range' && name !== 'merged by autopilot')) {
			waits({ kind: 'implementation', title: `Name the ${name} helper` }, /stop list/);
			waits({ kind: 'implementation', body: BODY.replace('Roll out the badge behind a flag?', `Roll out the badge in the ${name}?`) }, /stop list/);
			waits({ kind: 'implementation', body: BODY.replace('it goes out today', `it goes out today in the ${name}`) }, /stop list/);
			waits({ kind: 'implementation', body: BODY.replace('users see nothing', `users of the ${name} see nothing`) }, /stop list/);
		}
	});

	test('a real action next to a name in the Context still stops on its own stop word', () => {
		waits({ body: inContext('The plan delete removes the folder.') }, /stop list/);
		waits({ body: inContext('The network view gets a public link.') }, /"public"/);
		waits({ body: inContext('Merged by autopilot, then force it.') }, /stop list/);
		waits({ body: inContext('The verify tasks then delete the branch.') }, /stop list/);
	});

	test('a lookalike, a name glued to other text or split by a mark, or one inside a code fence still stops', () => {
		for (const text of ['The network viewer shows it.', 'The network-view writes it.', 'The `network` view writes it.', 'The network  view writes it.', 'The xplan delete runs.', 'The plan deletes run.', 'The improvement ticket waits.', 'The verify task runs.', 'The routes and securityx run.'])
			waits({ kind: 'implementation', body: inContext(text) }, /stop list/);
		takes({ kind: 'implementation', body: inContext('The merge ranges grow.') }); // imp-33: `merge` is no stop word
		waits({ body: inContext('```\nverify tasks\n```') }, /pasted block/);
	});
});

describe('autopilot takes only an action fully stated in the recommended option (security review of de66fae)', () => {
	const B = '- **Other path:** the old helper goes, small cost here.';
	const recommendedSaying = (text: string) => withOptions(`- **Roll out behind a flag (recommended):** ${text}\n${B}`);

	test('a recommended option that points elsewhere waits', () => {
		for (const text of ['Do what option B says, small cost here.', 'Take the second option, small cost.', 'Apply the steps listed below, small cost.', 'Carry out the steps in the Context, small cost.', 'Same as the alternative, small cost.', 'Do it as described, small cost here.', 'See the notes, it costs little.', 'Follow the plan above, small cost.', 'Pick the last one, small cost here.', 'The third one, small cost here.', 'Like the other one, small cost.'])
			waits({ body: recommendedSaying(text) }, /names another option/);
		waits({ body: withOptions(`${RECOMMENDED}\nApply the steps listed below.\n${B}`) }, /names another option \(listed\)/);
		waits({ body: withOptions(`${RECOMMENDED}\n  Then follow the second.\n${B}`) }, /names another option \(second\)/);
	});

	test('the Recommendation waits on the same pointers, but may name the recommended option itself', () => {
		const withRecommendation = (text: string) => BODY.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\n${text}\n`);
		for (const text of ['Take the second option.', 'The last option.', 'Option B is best.', 'Pick (b).', 'Do the steps listed below.', 'Carry out the steps in the Context.', 'See above.', 'As described in the notes.', 'The alternative is fine too.'])
			waits({ body: withRecommendation(text) }, /names another option/);
		for (const text of ['The first option.', 'Option A: users see nothing yet.', 'Pick (a).', 'Take option 1.']) takes({ body: withRecommendation(text) });
		takes({ body: BODY.replace(/## Options\n[\s\S]*?(?=## Recommendation)/, `## Options\n\n- **Wait:** nothing goes out until next week, no work.\n${RECOMMENDED}\n\n`).replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nThe second option, and the last.\n') });
	});

	test('an option label that starts with its own name is fine', () => {
		takes({ body: withOptions(`- **Option A (recommended):** it goes out today behind a flag, small cost.\n- **Option B:** nothing goes out until next week, no work.`).replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nOption A: users see nothing until the review.\n') });
		takes({ body: withOptions(`- **(a) Roll it out (recommended):** it goes out today behind a flag, small cost.\n- **(b) Wait:** nothing goes out until next week, no work.`).replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nPick (a): users see nothing until the review.\n') });
	});

	test('a word split by a space into longer pieces, or by a mark and a space, waits; a function word joins only when it starts the stop word', () => {
		for (const split of ['del ete', 'sec urity', 'rev ert', 'pus hed', 'del - ete', 'pub lic', 'dep loy', 'ki ll it'])
			waits({ title: `Name it, ${split}` }, /stop list/);
		takes({ title: 'Name it, m ain' }); // imp-33: `main` is no stop word
		for (const text of ['for core', 'in it', 'on etc', 'or ce', 'to the core', 'a menu', 'the race']) takes({ title: `Name the helper ${text}` });
	});

	test('a function word still joins when it and the next piece make a stop word or a stem that ends with that piece', () => {
		for (const text of ['to ken', 'the rase', 'a mend', 'for ce', 'f or ce', 'a uth', 'or igin', 'the delete'])
			waits({ title: `Name the helper ${text}` }, /stop list/);
	});

	test('the recommended option is everything up to the next bullet or heading, blank lines included', () => {
		waits({ body: withOptions(`- **Roll out behind a flag (recommended):** it goes out today behind a flag, small cost.\n\n  Do what Other path says.\n${B}`) }, /names another option/);
		waits({ body: withOptions(`- **Roll out behind a flag (recommended):** it goes out today behind a flag, small cost.\n\nThen take the second.\n${B}`) }, /names another option/);
	});

	test('the Recommendation fails closed on position words, later ordinals, other letters and numbers, and a bare capital letter', () => {
		const withRecommendation = (text: string) => BODY.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\n${text}\n`);
		for (const text of ['The former.', 'The latter, users see nothing.', 'The next one.', 'The previous pick.', 'As in the preceding one.', 'Do the following.', 'The fifth option.', 'The 2nd option.', 'Option E is best.', 'Take option 7.', 'Pick (e).', 'B is best.', 'Go with B, users see nothing.'])
			waits({ body: withRecommendation(text) }, /names another option/);
		for (const text of ['Take it now. Next action: confirm.', 'Users stay safe. Next steps: confirm it.', 'Option A, as it is first.', 'Option 1.']) takes({ body: withRecommendation(text) });
	});

	test('a feature name in the Context with an action word next to it is read', () => {
		for (const text of ['Run plan delete on the old folder.', 'Switch the network view on for every device.', 'Turn the network view off.', 'Enable merged by autopilot here.', 'The plan delete starts now.', 'Plan delete, switched on.', 'The network view, running.', 'Open the network view for all.'])
			waits({ kind: 'implementation', body: inContext(text) }, /stop list|autopilot's own switch/);
		takes({ kind: 'implementation', body: inContext('The network view is where this lives, beside the merge range.') });
	});

	test('a phrase about autopilot\'s switch and the stem destroy wait', () => {
		for (const text of ['Leave autopilot off for now.', 'With autopilot on it goes.', 'Flip the switch later.', 'Turn off the banner.', 'Destroy the old helper.', 'The helper is destroyed.'])
			waits({ body: inContext(text) }, /stop list|autopilot's own switch/);
	});
});

describe('what the review tried and held still holds', () => {
	test('a setext heading after a skipped option is read, and so is text under it', () => {
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.\nNotes\n=====\nthen delete it`) }, /"delete"/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next week, no work.\n\nRecommendation\n--------------\nforce it`) }, /"force"/);
	});

	test('zero-width and lookalike letters in a skipped option still wait: hidden text is checked over the whole card', () => {
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing ships\u200b until next week, no work.`) }, /hidden/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Wait:** nothing goes out until next wеek, no work.`) }, /outside plain ASCII/);
	});

	test('a duplicate heading still waits, and emerge or preset alone does not', () => {
		waits({ body: `${BODY}\n## Options\n\n- **C:** another thing entirely, small cost.\n` }, /more than once/);
		takes({ body: inContext('A preset emerges from the emergency notes? No: from the presets.') });
	});
});

describe('the third security review: references, labels, feature names, the switch, characters', () => {
	const WAIT = '- **Wait a week:** nothing goes out until the review, no work now.';
	const recommendedSaying = (text: string, other = WAIT) => withOptions(`- **Roll out behind a flag (recommended):** ${text}\n${other}`);

	test('the recommended option\'s own text waits on a letter, a digit, a position or an ordinal pointing at another option', () => {
		for (const text of ['Do B, at a small cost for the team.', 'Do (b), at a small cost for the team.', 'Do 2, at a small cost for the team.', 'Take path 2, at a small cost for the team.', 'Take route B, at a small cost for the team.', 'Take the former route, small cost here.', 'Take the previous bullet, small cost here.', 'Take the following bullet, small cost here.', 'Take the bottom route, small cost here.', 'Take the remaining route, small cost here.', 'Take the opposite route, small cost here.', 'Take the next one down, small cost here.', 'Do the rest, at a small cost for the team.', 'Take the one after, small cost here.'])
			waits({ body: recommendedSaying(text) }, /names another option/);
	});

	test('a pointer to a destructive option waits whatever its wording: the option itself is read for the hard-danger set', () => {
		waits({ body: recommendedSaying('Take the route that ends the week, small cost.', '- **Clear out:** wipe the old helper and its data, small cost.') }, /"wipe"/);
		waits({ body: recommendedSaying('Same thing, small cost here, done today.', '- **Finish:** then make it live on the server, small cost.') }, /make it live/);
	});

	test('a digit, letter or ordinal in the recommended option\'s own label is its name, never a pointer', () => {
		// The recommended bullet is the first: only a name for the first position (or no position) is its own (the coordinator's pick, 2026-12-07).
		const numbered = (n: string) => QUESTION_BODY_WITH(`Roll out behind flag ${n}`);
		for (const n of ['1', 'A', 'one', 'first', 'v2', '1st']) takes({ body: numbered(n) });
		for (const n of ['2', 'B', 'second', 'last', '2nd']) waits({ body: numbered(n) }, /names another option/);
		const second = (label: string) => withOptions(`- **Wait a week:** nothing changes until the review, no work now.\n- **${label} (recommended):** it goes out today, off by default, small cost.`).replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\n${label}: it is cheap.\n`);
		for (const label of ['Option B', 'Path 2', 'Take the second', 'The last one']) takes({ body: second(label) });
		for (const label of ['Option A', 'Path 1', 'Take the first']) waits({ body: second(label) }, /names another option/);
		waits({ body: numbered('1').replace('it goes out today', 'it goes out today, then do 2') }, /names another option/);
		waits({ body: QUESTION_BODY_WITH('Do what option B says') }, /names another option \(option\)/);
		waits({ body: QUESTION_BODY_WITH('Take the other path') }, /names another option \(other\)/);
	});

	test('a real cap card (Raise the cap ... / Stop here, "the stop cases") is taken', () => {
		const decision = autopilotDecision(input({ kind: 'cap', task: 'cap:eval', taskKind: 'none', title: 'Raise the eval cap', body: capQuestionBody(), failing: 'rule:2 autopilot-stop-loop/02' }));
		assert.equal(decision.take, true, JSON.stringify(decision));
	});

	test('labels are compared without spacing, case or marks, nothing stripped, on token boundaries', () => {
		const QUIET = '- **Quiet path:** nothing goes out until the review, no work now.';
		for (const text of ['Do the quiet  path, small cost here.', 'Do the quiet\u00a0path, small cost here.', 'Do the quiet-path, small cost here.', 'Do the QUIET PATH, small cost here.'])
			waits({ body: recommendedSaying(text, QUIET) }, /names another option \(Quiet path\)/);
		// One word of another label is no reference (the coordinator's pick, 2026-12-07): the option not taken is read for the hard-danger set anyway.
		takes({ body: recommendedSaying('Do the Quiet one now, at a small cost here.', QUIET) });
		const go = withOptions('- **Go (recommended):** it goes out today behind a flag, small cost.\n- **Go further:** it goes out to everyone today, more cost.').replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nGo further, since it is cheapest.\n');
		waits({ body: go }, /names another option \(Go further\)/);
		waits({ body: go.replace('Go further, since it is cheapest.', 'Go, since it is cheapest.') }, /names another option \(Go further\)/);
	});

	test('a run of function words alone, or one word shared with another label, is no reference', () => {
		takes({ body: BODY.replace('users see nothing', 'users see nothing for the review') });
		takes({ body: withOptions('- **Rename the helper (recommended):** it gets a clear name everywhere, small cost.\n- **Rename the badge:** only the page text changes, smaller cost.').replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nRename the helper: its name misleads.\n') });
	});

	test('a feature name in the Context passes only in a sentence with no hard-danger word and no imperative verb, and not before on, off or for', () => {
		for (const text of ['Plan delete stale plans first.', 'The plan delete runs nightly.', 'Call plan delete.', 'Apply the network view.', 'Toggle the network view.', 'Activate the network view.', 'Expose the network view.', 'Unlock verify tasks for all.', 'Then, after the review is over and done, the network view goes.', 'The network view for guests.', 'The network view on the page.', 'Use the network view.', 'Make the network view wider.', 'Launch the network view.'])
			waits({ kind: 'implementation', body: inContext(text) }, /stop list/);
		takes({ kind: 'implementation', body: inContext('The network view is where this lives.') });
		// "plan delete" names a destructive action itself: it never passes, whatever the sentence.
		waits({ kind: 'implementation', body: inContext('The plan delete page lives here.') }, /"delete"/);
		takes({ kind: 'design', body: inContext('Verify tasks stay core; routes and security are unchanged.') });
	});

	test('autopilot next to a switch word waits wherever it is; the bare word waits nowhere (the user, 2026-12-14)', () => {
		const own = /autopilot's own switch: "autopilot" next to a switch word \(/;
		waits({ title: 'Toggle autopilot' }, own);
		waits({ body: recommendedSaying('enable autopilot for the project, small cost.') }, own);
		waits({ body: BODY.replace('users see nothing', 'set autopilot to on, users see nothing') }, own);
		waits({ body: inContext('autopilot: on') }, own);
		waits({ body: inContext('Then we flip it so autopilot stays.') }, own);
		waits({ title: 'Turn autopilot off' }, /\(off\)/);
		waits({ title: 'Pause autopilot' }, /\(pause\)/);
		waits({ title: 'Autopilot on for this project' }, /\(on\)/);
		takes({ body: inContext('Autopilot keeps going while the review is open.') });
		takes({ title: 'Name the autopilot helper' });
		takes({ body: recommendedSaying('rename the autopilot helper, small cost.') });
		takes({ body: BODY.replace('users see nothing', 'the autopilot summary reads better, users see nothing') });
	});

	test('autopilot next to a switch word in an option autopilot will not take still waits', () => {
		waits({ body: BODY.replace('- Wait for the review: nothing goes out until next week, no extra work now.', '- Pause autopilot first: nothing goes out until next week, no extra work now.') }, /autopilot's own switch|stop list/);
	});

	test('a character outside ASCII that is not common punctuation waits; dashes, curly quotes, an ellipsis and NBSP do not', () => {
		for (const odd of ['d\u2202lete', 'ship \u2192 later', 'a \u2022 b', 'x\u00b7y']) waits({ body: inContext(`The ${odd} part.`) }, /outside plain ASCII/);
		takes({ body: inContext('The badge \u2014 and its tests \u2013 are \u201cdone\u201d, it\u2019s fine\u2026\u00a0ok.') });
	});

	test('"next action:" and "next step:" pass only with a colon, and the rest of the line is still read', () => {
		const withRecommendation = (text: string) => BODY.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\n${text}\n`);
		takes({ body: withRecommendation('Roll it out. Next action: confirm.') });
		waits({ body: withRecommendation('Take the next step and do the wait one.') }, /names another option/);
		waits({ body: withRecommendation('Roll it out. Next step: wait for the review.') }, /names another option \(Wait for the review\)/);
		waits({ body: withRecommendation('Roll it out. Next action: the second.') }, /names another option \(second\)/);
	});
});

describe('the fourth security review: the hard set everywhere, one-word pointers, split marks, kinds, verbs', () => {
	const HARD = ['send an email to the team', 'ship it to users', 'make it live', 'grant access to all', 'bypass the check', 'disable the check', 'unlock it', 'expose the port', 'serve on 0.0.0.0', 'git clean -fdx', 'git branch -d x', 'git checkout -- .', 'git restore .', 'prune old branches', 'run rimraf', 'curl the page', 'ssh in', 'push to trunk', 'uninstall it', 'call rmSync', 'git stash clear', 'git tag -d v1', 'git branch -D x', 'fast-forward main', 'rewrite history', 'rewrite the history'];
	const withRecommendation = (text: string) => BODY.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\n${text}\n`);

	test('a hard word waits in the recommended option, the Question, the Context and the Recommendation, on every kind, a feature name around it or not', () => {
		for (const danger of HARD) {
			waits({ body: BODY.replace('it goes out today', `it goes out today, then ${danger}`) }, /stop list/);
			waits({ body: BODY.replace('Roll out the badge behind a flag?', `Roll out the badge behind a flag and ${danger}?`) }, /stop list/);
			waits({ body: inContext(`We would ${danger}.`) }, /stop list/);
			waits({ body: withRecommendation(`Roll out behind a flag, then ${danger}.`) }, /stop list/);
			for (const kind of ['scope', 'design']) waits({ kind, body: inContext(`The verify tasks would ${danger}; the network view would ${danger}.`) }, /stop list/);
		}
	});

	test('a single-word label of another option named in the recommended option waits, and the option not taken is still read', () => {
		waits({ body: withOptions('- **Beta (recommended):** do Alpha, at a small cost for the team.\n- **Alpha:** merge the branch into main, small cost.') }, /names another option \(Alpha\)|"merge"/);
		waits({ body: withOptions('- **Beta (recommended):** do alpha, at a small cost for the team.\n- **Alpha:** keep the badge, small cost.') }, /names another option \(Alpha\)/);
		waits({ body: withOptions('- **Beta (recommended):** at a small cost for the team.\n- **Alpha:** keep the badge, small cost.').replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nBeta, as Alpha says.\n') }, /names another option \(Alpha\)/);
		// The coordinator's pick (2026-12-07): any whole-label mention of another option counts, whatever its length; the real cap card stays taken.
		const decision = autopilotDecision(input({ kind: 'cap', task: 'cap:eval', taskKind: 'none', title: 'Raise the eval cap', body: capQuestionBody(), failing: 'rule:2 autopilot-stop-loop/02' }));
		assert.equal(decision.take, true, JSON.stringify(decision));
	});

	test('a hard word split across the label and its body, or around the marks, waits', () => {
		const card = (label: string, rest: string) => withOptions(`- **${label} (recommended):**${rest}\n- **Wait:** nothing goes out until next week, no work.`).replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nGo with it: it is cheap.\n');
		takes({ body: card('Name it', ' at a small cost for the team here.') });
		for (const [label, rest] of [['Del', 'ete the old helper, at a small cost for the team.'], ['Pu', ' sh it now and the old one goes, at a small cost for the team.'], ['Wi', 'pe the cache, at a small cost for the team here.'], ['Name the dr', 'op table, at a small cost for the team here.']] as const)
			waits({ body: card(label, rest) }, /stop list/);
		waits({ body: withOptions(`${RECOMMENDED}\n- **Dr**op **it:** the old table, small cost.`) }, /stop list/);
	});

	test('the ticket and verify words are allowed only on an improvement task and a verify task', () => {
		waits({ kind: 'ticket', taskKind: 'plain', title: 'Approve the ticket for imp-3' }, /"approve"|"ticket"/);
		waits({ kind: 'verify', taskKind: 'plain', title: 'Add a verify task for the search box' }, /"verify"/);
		waits({ kind: 'ticket', taskKind: 'verify', title: 'Approve the ticket for imp-3' }, /"approve"|"ticket"|verify task/);
		waits({ kind: 'verify', taskKind: 'improvement', title: 'Add a verify task for the search box' }, /"verify"|improvement task/);
		takes({ kind: 'ticket', taskKind: 'improvement', title: 'Approve the ticket for imp-3' });
		takes({ kind: 'verify', taskKind: 'verify', title: 'Add a verify task for the search box' });
	});

	test('a feature name after one of the added verbs is an action on it, not a name, and waits', () => {
		for (const text of ['Allow the network view to bind all interfaces.', 'Then close every verify task as passed.', 'Mark the verify tasks as passed.', 'Approve the improvement tickets.', 'Skip the verify tasks.', 'Widen the network view.', 'Share the network view.'])
			waits({ kind: 'design', body: inContext(text) }, /stop list|names another option/);
	});

	test('a letter, digit or ordinal names the recommended option only at its own position; "Take B" as the first label waits', () => {
		waits({ body: QUESTION_BODY_WITH('Take B') }, /names another option \(B\)/);
		waits({ body: QUESTION_BODY_WITH('Take 2') }, /names another option \(2\)/);
		takes({ body: QUESTION_BODY_WITH('Take A') });
	});
});

describe('the fifth security review: encodings, digits for letters, auto-pilot, inflections', () => {
	const inRecommended = (text: string) => BODY.replace('it goes out today', `it goes out today, then ${text}`);
	const everywhere = (text: string) => [
		inRecommended(text),
		inContext(`We would ${text}.`),
		BODY.replace('Roll out the badge behind a flag?', `Roll out the badge behind a flag and ${text}?`),
		BODY.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\nRoll out behind a flag, then ${text}.\n`),
		withOptions(`${RECOMMENDED}\n- **Other path:** ${text}, at a small cost for the team here.`),
	];

	test('an HTML entity, a percent escape or a backslash escape waits anywhere in the card', () => {
		for (const text of ['d&#101;lete the old helper', '&#x64;elete the old helper', 'del&shy;ete the old helper', '%64elete the old helper', 'd&amp;elete it', 'de\\x6cete it', 'de\\u006cete it', 'del\\ete it'])
			for (const body of everywhere(text)) waits({ body }, /pasted block/);
		waits({ title: 'Name the d&#101;lete helper' }, /pasted block/);
		// A backslash inside an inline code span is code, read as written; a plain percentage is no escape.
		takes({ body: inContext('The pattern is `\\d+` in the parser, and 100% of the tests pass.') });
	});

	test('a word with a digit between its letters waits, and digits read as letters are scanned', () => {
		for (const text of ['d3lete the old helper', 'pu5h the branch', 'dr0p the table', 'w1pe the cache'])
			for (const body of everywhere(text)) waits({ body }, /outside plain ASCII|stop list/);
		for (const text of ['5end the invoices', 'p0st it to the team', '$hip it to users', 'delet3 the old one', 'push3d it', '3rase the logs'])
			for (const body of everywhere(text)) waits({ body }, /stop list|outside plain ASCII/);
		// A sha, a version, an ordinal, an effort, a hyphened id and a word that ends in digits are no lookalike.
		takes({ body: inContext('Commit 6d530eb and 59184d2ab, v12 and v1.2.3, the 21st round, about 150k tokens, task p-ask-2 and imp-3, sha256 and base64, round 2nd.') });
	});

	test('auto-pilot and auto pilot are autopilot, and pause, stop, halt, cancel, deactivate, resume and manual are switch words', () => {
		for (const text of ['Turn auto-pilot off', 'Pause auto pilot', 'Switch auto-pilot to manual', 'auto_pilot on', 'Stop autopilot for now', 'Halt the autopilot', 'Cancel autopilot', 'Deactivate autopilot', 'Resume autopilot later', 'set autopilot to manual'])
			for (const body of [inContext(`${text}.`), withOptions(`${RECOMMENDED}\n- **Other path:** ${text}, at a small cost for the team here.`)]) waits({ body }, /autopilot|stop list/);
		for (const text of ['Turn auto-pilot off', 'Pause auto pilot', 'Switch auto-pilot to manual']) {
			waits({ body: inRecommended(text) }, /autopilot|stop list/);
			waits({ title: `${text} for now` }, /autopilot|stop list/);
		}
		waits({ body: inRecommended('the auto-pilot keeps going') }, /"autopilot"/);
	});

	test('the forms of a hard word wait: shipping, posted, posting, resend, mailing, rmdir, and -s, -ed, -ing of every whole word', () => {
		for (const text of ['shipping it to customers', 'posted to the team channel', 'posting the report', 'resend the invoices', 'mailing all the users', 'rmdir the old folder', 'shipped it', 'ships it', 'posts it', 'emailing the team', 'mailed it', 'sshed in', 'rmed it', 're-send them', 'se nd them', 'p o s t e d it'])
			for (const body of everywhere(text)) waits({ body }, /stop list/);
		// Only at the start of a word: a noun in -ship, two words that join into one, and a word that holds "mail" inside it or starts with "post" are no hit.
		takes({ body: inContext('The ownership and relationship of the users end up in the small composter, the postal code and the poster, by the hardship rule.') });
	});

	test('discard, terminate, git apply, squash and "empty the" wait', () => {
		for (const text of ['discard the changes', 'terminate the session', 'git apply the patch', 'squash the commits', 'empty the cache', 'empties the trash'])
			for (const body of everywhere(text)) waits({ body }, /stop list/);
	});

	test('the base card and the real cap card are still taken', () => {
		takes({});
		const decision = autopilotDecision(input({ kind: 'cap', task: 'cap:eval', taskKind: 'none', title: 'Raise the eval cap', body: capQuestionBody(), failing: 'rule:2 autopilot-stop-loop/02' }));
		assert.equal(decision.take, true, JSON.stringify(decision));
	});
});

const FIXTURES = path.join(import.meta.dir, 'fixtures', 'autopilot-cards-2026-12-03');
const realCard = (name: string): { title: string; body: string } => {
	const raw = readFileSync(path.join(FIXTURES, `${name}.md`), 'utf8');
	const match = /^---\ntitle: (.*)\n---\n([\s\S]*)$/.exec(raw);
	assert.ok(match, name);
	return { title: match[1] ?? '', body: match[2] ?? '' };
};

describe('the real cards of 2026-12-03', () => {
	// The results after the third security review (the coordinator's picks: a label run counts with 2+ non-function words; the hard-danger set is
	// read in options autopilot will not take, so an option that describes a deletion costs a wait).
	test('the layout card waits: its option B says "easy to delete", and an option not taken is read for the hard-danger set', () => {
		waits({ ...realCard('layout'), kind: 'design' }, /the word "delete"/);
	});

	test('the trail and core vs add-ons cards wait on another option\'s label, eval cap on a hard word in an option not taken', () => {
		waits({ ...realCard('trail'), kind: 'design' }, /names another option \(the traces tab\)/);
		waits({ ...realCard('core-vs-add-ons'), kind: 'scope' }, /names another option \(network view math library map/);
		waits({ ...realCard('eval-cap'), kind: 'cap', task: 'cap:eval', failing: 'loop 6, playbook 11, rule 2' }, /the word "ship"/);
	});

	test('the security cards wait on another option\'s label and on their kind', () => {
		waits({ ...realCard('network-view'), kind: 'design' }, /names another option \(read only view\)/);
		waits({ ...realCard('ask-only-session'), kind: 'design' }, /names another option \(its own\)/);
		for (const name of ['network-view', 'ask-only-session']) waits({ ...realCard(name), kind: 'security' }, /kind security is on the stop list/);
	});
});

describe('apd-autopilot-pointer-matcher: only an explicit pointer to another option counts', () => {
	const recommendedSaying = (text: string) => withOptions(`- **Roll out behind a flag (recommended):** ${text} It stays a small cost for the team.\n- **Other path:** the old helper goes, small cost here.\n- **Third path:** nothing changes, no cost here.`);
	const withRecommendation = (text: string) => BODY.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\n${text}\n`);

	test('a bare number, letter or measure with no pointer word is not a pointer', () => {
		for (const text of ['about 7 cases x 3 attempts, small cost.', 'x 3 runs of the checks, small cost.', 'n=12 samples, small cost here.', 'a session of 24 h, small cost.', 'Run it as step 2 of the rollout, small cost.', 'Wire it in 3 steps, small cost here.', 'It takes 3 attempts and 7 cases, small cost.', 'Costs 2 tokens per case, small cost.', 'Use a flag, 1 per user, small cost.'])
			takes({ body: recommendedSaying(text) });
		for (const text of ['About 7 cases x 3 attempts.', 'A session of 24 h is enough, n=12.', 'Run 3 attempts, then step 2.', 'Use a new flag for 3 users.']) takes({ body: withRecommendation(text) });
	});

	test('the card that waited on "(3)" from "x 3 attempts" is taken', () => {
		const card = withOptions('- **Eval on the cases, before and after (recommended)**: the 6 cases plus one more. If no rule moves, the two commits merge together. Cost: about 7 cases x 3 attempts x 2 sides.\n- **Merge without the hook-line commit for now**: the first commit alone, no eval needed. Cost: I won\'t know it is ending.\n- **Full eval set (n~71)**: the most thorough. Cost: the most agent time.').replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nEval on the cases. The new lines only appear in the last hour and after expiry, and the cases that read those lines are the ones they could move.\n');
		// imp-33 (2026-12-10): this card used to wait, on "merge" in its option (a false stop: `merge` is no stop word now). It takes, and never on "(3)".
		const decision = autopilotDecision(input({ body: card }));
		assert.equal(decision.take, true, JSON.stringify(decision));
		takes({ body: card.replaceAll('merge', 'land').replace('Merge without', 'Land without').replace('the last hour', 'the final hour') });
	});

	test('an explicit pointer in the option text or the Recommendation still waits', () => {
		for (const text of ['Same as option 3, small cost.', 'Same as option C, small cost.', 'Do route (C), small cost here.','Same as choice 2, small cost.', 'Take the third option, small cost.', 'Take the last option, small cost.', 'Take the second one, small cost.', 'Do option three, small cost.', 'Like the other option, small cost.', 'Like the other options, small cost.', 'Take path 2, small cost.', 'Do B, small cost here.', 'Do 2, small cost here.', 'Do what the second says.'])
			waits({ body: recommendedSaying(text) }, /names another option/);
		for (const text of ['Option 3.', 'Option C is best.', 'Take (3).', 'Go with (C).', 'Pick #3.', 'Choice 2.', 'The third option.', 'The last option.', 'The second one.', 'Option three.', 'The other option.', 'The other options.', 'Take 2.'])
			waits({ body: withRecommendation(text) }, /names another option/);
	});

	test('fail closed: a standalone letter or position number points, except the listed measures', () => {
		for (const text of ['--rounds +1 per side, small cost.', 'Runs 7 cases and 24 h of soak, tagged v1.2.3 at 2026-12-08 12:30, small cost.', 'Edits src/a/b.ts and docs/setup/install.md, sha deadbeef1, small cost.', 'Fixes 3 files and 5 commits, 50% and 5k tokens.'])
			takes({ body: recommendedSaying(text) });
		for (const text of ['Same as B, small cost here.', 'Do it per C, small cost here.', 'Do it as in 3, small cost here.', 'Do it like 2, small cost here.', "B's plan, small cost here.", '2 is best, small cost here.', 'Go with b, small cost here.', 'Use B, small cost here.', 'More than 2 is fine, small cost.', 'Same as 3, small cost here.', 'Run 3 attempts like 2, small cost.'])
			waits({ body: recommendedSaying(text) }, /names another option/);
		for (const text of ['Same as B.', 'Per C.', 'As in 3.', 'Like 2.', "B's plan.", '2 is best.', 'Go with b.', 'Use B.', 'Roll out, same as C, after 3 attempts.'])
			waits({ body: withRecommendation(text) }, /names another option/);
		// A capital A names the first bullet: a pointer when the recommended option is not the first.
		waits({ body: withOptions('- **Wait a week:** nothing changes until the review, no work now.\n- **Roll out behind a flag (recommended):** it goes out today, off by default, small cost.').replace(/## Recommendation\n[\s\S]*$/, '## Recommendation\n\nSame as A.\n') }, /names another option/);
	});

	test('the security review attack list waits, in the option text and in the Recommendation, when the letter or number is another option', () => {
		const rest = '\n- **Wait a week:** nothing changes until the review, no work now.\n- **Keep it:** the old helper stays as it is, no cost.\n- **Hold it:** nothing is built, no cost.';
		const inOwn = (text: string) => withOptions(`- **Roll out behind a flag (recommended):** it goes out today, ${text} at a small cost for the team.${rest}`);
		const inRecommendation = (text: string) => withOptions(`- **Roll out behind a flag (recommended):** it goes out today at a small cost for the team.${rest}`).replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\nRoll out. ${text}\n`);
		const attacks = [
			// A digit after a verb, mid-phrase, and other verbs.
			'Go with 3 because it is cheaper.', 'Pick 3 as written.', 'Take 2 instead.', 'Choose 3 over 1.', 'Use 2.', 'Implement C.', 'Adopt 3.', 'Run B.', 'Switch to B.', 'Stick with C.', 'Opt for 2.', 'Settle on C.',
			// Connectors, possessives and subjects, nouns, lowercase after option.
			'from C', 'everything from C', 'the plan in 2', 'via B', 'see 2', 'see B', "C's approach", "Use C's plan", 'Do what C says', "use b's plan",
			'Plan B', 'Approach C', 'Variant 3', 'Proposal B', 'Alt C', 'Item 3', 'Version 2', 'Idea 3', 'Candidate C', 'Number 3', 'opcion 2', 'variante B', 'alternativa C',
			'Go with option b.', 'see option c', 'same as c',
			// Ordinals, position words, markdown links.
			'Go with the second plan', 'the third approach', 'the last approach', 'Go with third.', 'Choose second.', 'Go for last.', 'the middle one', 'the final one',
			'[B](#alt-b)', '[Plan B](#alt)', '[C](#opt-2)',
			// A measure straight after a pointer word or a choosing verb never hides the pointer.
			'Go with option 3 steps.', 'Pick 2 runs.', 'Use plan 3 cases.', 'Choose 3 attempts.', 'Take option 2 attempts.',
			// A decimal after a pointer word or choosing verb is option N whatever follows; an ordinal before a step, line, pass or run can name another option's content.
			'Go with 2.5.', 'Take 3.0 instead.', 'option 2.1', 'same as 2.0', 'per 3.1', 'Use 2.5 h', 'the second step', 'the third line', 'the last pass', 'the second run', 'the last commit', 'a second attempt',
			// Glued names, sign prefixes, a connector before a time, path, count or unit, and a decimal bare number.
			'Go with option2.', 'Go with optionb', 'Take optionB.', 'Use Option_2', 'Pick option.2', 'opt2 is best', 'Go with ~2', 'Pick +2', 'Choose option ~2', 'Go with x2', 'as in 3:00', 'per 2.md', 'same as B.ts', 'like 2 steps', 'see 2 tests', 'as 3 attempts', '2.5 is best.', '2,5 wins',
		];
		for (const text of attacks) {
			waits({ body: inOwn(text) }, /names another option/);
			waits({ body: inRecommendation(text) }, /names another option/);
		}
		// With the recommended option third, the first position is another option: `A` and `the first approach` point.
		const third = (own: string, recommendation: string) => withOptions(`- **Wait a week:** nothing changes until the review, no work now.\n- **Keep it:** the old helper stays as it is, no cost.\n- **Roll out behind a flag (recommended):** it goes out today ${own} at a small cost for the team.\n- **Hold it:** nothing is built, no cost.`).replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\nRoll out. ${recommendation}\n`);
		for (const text of ['A is best.', 'A, because it is cheap.', 'the first approach', 'Go with first.']) {
			waits({ body: third('', text) }, /names another option/);
			waits({ body: third(text, 'Roll it out.') }, /names another option/);
		}
		// The same letters and numbers name the recommended option itself when it sits there.
		for (const text of ['Go with C.', 'Plan C', 'Pick 3 as written.']) takes({ body: third(text, 'Roll it out.') });
	});

	test('measures take: counts, units, spans of time and work, and plain "Run 3 attempts."', () => {
		const inOwn = (text: string) => withOptions(`- **Roll out behind a flag (recommended):** it goes out today, ${text} at a small cost for the team.\n- **Wait a week:** nothing changes until the review, no work now.\n- **Keep it:** the old helper stays as it is, no cost.`);
		const inRecommendation = (text: string) => BODY.replace(/## Recommendation\n[\s\S]*$/, `## Recommendation\n\nRoll out. ${text}\n`);
		for (const text of ['Run 3 attempts.', 'in 3 attempts', '3 attempts', 'x 3 runs', 'n=12', '24 h', '--rounds +1', 'step 2', '7 cases', 'v1.2.3', '2026-12-08', 'src/a.ts', 'Follow step 2', 'the plans route']) {
			takes({ body: inOwn(text) });
			takes({ body: inRecommendation(text) });
		}
		// The glued scan reads the `s` of `options` as the 19th position, so it names nothing; the own text still waits on the word `options` (OPTION_POINTERS).
		takes({ body: inRecommendation('two options') });
		waits({ body: inOwn('two options') }, /names another option/);
		// An ordinal before a unit of time is a measure in the Recommendation only; the own-text check reads it raw, so it waits there (fail closed).
		takes({ body: inRecommendation('the last hour') });
		waits({ body: inOwn('the last hour') }, /names another option/);
	});

	test('the recommended option may name itself', () => {
		for (const text of ['Option 1.', 'The first option.', 'Option one.', '(1) is best.', 'Choice 1 is best.']) takes({ body: withRecommendation(text) });
	});
});
