// The add-on switch's reader and writer (packages/core/src/storage/addons-file.ts, domain/addon-switch.ts): addons.json counts only where the
// latest addon.set trace event of its add-on proves it, and a missing, damaged, oversized or symlinked file means every add-on's default. Also
// the check that the user's quoted words name the add-on and the action, and the tool guard's tripwire on addons.json (domain/dashboard-guard.ts).
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { ADDONS, ADDON_IDS, isAddonOn, overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { MAX_SWITCH_PROMPT_WORDS, addonPromptProblem, addonStates, addonWordsProblem, cachedAddonRead, forgetAddonRead, isAddonOnCached, isAddonOnIn } from '@agent-planner/core/domain/addon-switch.ts';
import { guardDenial } from '@agent-planner/core/domain/dashboard-guard.ts';
import { ADDONS_PROOF_MAX_BYTES, SAID_MAX_CHARACTERS, addonsFilePath, addonsProofPath, addonsTraceDir, lastAddonSet, readProvedAddons, writeAddonEntry } from '@agent-planner/core/storage/addons-file.ts';

const root = mkdtempSync(path.join(tmpdir(), 'dashboard-addon-switch-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
const freshData = () => {
	const dir = path.join(root, `d${++count}`, '.agents', 'dashboard');
	mkdirSync(addonsTraceDir(dir), { recursive: true });
	return dir;
};
const WHO = { session: 's', trace: 'tr_test0001', said: 'turn it off please' };
const setAddon = (data: string, name: string, on: boolean, said = WHO.said) => writeAddonEntry(data, name, on, { ...WHO, said });

describe('defaults', () => {
	test('every add-on is on by default, so a dashboard with no addons.json is as it was', () => {
		assert.ok(ADDONS.every((addon) => addon.defaultOn));
		const data = freshData();
		const { addons, problems } = addonStates(data);
		assert.deepEqual(addons.map((addon) => addon.name), [...ADDON_IDS]);
		assert.ok(addons.every((addon) => addon.on && addon.source === 'default'));
		assert.deepEqual(problems, []);
		assert.equal(isAddonOn('network-view'), true, 'with nothing read, the default');
	});

	test('a damaged, oversized, wrong-version or symlinked file means the defaults, with the reason', () => {
		const cases: [string, (file: string) => void, RegExp][] = [
			['damaged', (file) => writeFileSync(file, '{not json'), /not JSON/],
			['oversized', (file) => writeFileSync(file, JSON.stringify({ v: 1, addons: {}, pad: 'x'.repeat(70 * 1024) })), /larger than/],
			['wrong version', (file) => writeFileSync(file, JSON.stringify({ v: 2, addons: { math: { on: false } } })), /not version 1/],
			['symlinked', (file) => {
				const elsewhere = path.join(root, `elsewhere-${count}.json`);
				writeFileSync(elsewhere, JSON.stringify({ v: 1, addons: {} }));
				symlinkSync(elsewhere, file);
			}, /symlink/],
		];
		for (const [label, make, reason] of cases) {
			const data = freshData();
			setAddon(data, 'math', false);
			rmSync(addonsFilePath(data));
			make(addonsFilePath(data));
			const read = readProvedAddons(data);
			assert.equal(read.entries.size, 0, label);
			assert.match(read.problems.join('\n'), reason, label);
			assert.equal(isAddonOnIn(data, 'math'), true, `${label}: the default`);
		}
	});
});

describe('an old addons.json that names a removed add-on (git-viewer, now part of the core)', () => {
	const NOTE = 'git-viewer: not an add-on (any more), ignored';

	test('the entry, on or off, with or without a proof, is ignored with one plain warning, and the other add-ons keep their state', () => {
		for (const on of [true, false]) {
			const data = freshData();
			setAddon(data, 'git-viewer', on);
			setAddon(data, 'math', false);
			const { addons, problems } = addonStates(data);
			assert.deepEqual(addons.map((addon) => addon.name), [...ADDON_IDS]);
			assert.ok(!addons.some((addon) => (addon.name as string) === 'git-viewer'));
			assert.deepEqual(problems, [NOTE]);
			assert.equal(isAddonOnIn(data, 'math'), false);
			assert.equal(isAddonOnIn(data, 'map'), true);
		}
		const bare = freshData();
		writeFileSync(addonsFilePath(bare), JSON.stringify({ v: 1, addons: { 'git-viewer': { on: false, since: new Date().toISOString(), nonce: 'a'.repeat(32) } } }));
		assert.deepEqual(addonStates(bare).problems, [NOTE], 'no proof file: still the one plain warning, not a proof complaint');
		assert.ok(addonStates(bare).addons.every((addon) => addon.on && addon.source === 'default'));
	});
});

describe('the proof in the trace', () => {
	test('a write the trace proves turns the add-on off and on again; other add-ons keep their state; unknown names are ignored', () => {
		const data = freshData();
		setAddon(data, 'math', false);
		setAddon(data, 'map', false);
		assert.equal(isAddonOnIn(data, 'math'), false);
		setAddon(data, 'math', true);
		assert.equal(isAddonOnIn(data, 'math'), true);
		assert.equal(isAddonOnIn(data, 'map'), false, 'the other add-on kept');
		const state = addonStates(data).addons.find((addon) => addon.name === 'map');
		assert.deepEqual([state?.on, state?.source], [false, 'file']);
		assert.ok(lastAddonSet(data, 'math'), 'the last switch time is known');
		assert.equal(lastAddonSet(data, 'library'), null);
		const file = JSON.parse(readFileSync(addonsFilePath(data), 'utf8'));
		file.addons['not-an-addon'] = file.addons.map;
		writeFileSync(addonsFilePath(data), JSON.stringify(file));
		assert.deepEqual(addonStates(data).addons.map((addon) => addon.name), [...ADDON_IDS], 'unknown names are not add-ons');
	});

	test('a hand edit is caught: an entry with no matching event, a flipped value, or an older nonce replayed keeps the default', () => {
		const data = freshData();
		const handWritten = { v: 1, addons: { library: { on: false, since: new Date().toISOString(), nonce: 'a'.repeat(32) } } };
		writeFileSync(addonsFilePath(data), JSON.stringify(handWritten));
		assert.equal(isAddonOnIn(data, 'library'), true, 'no event: the default');
		assert.match(addonStates(data).problems.join('\n'), /library: its proof cannot be checked \(addons-trace\.jsonl is missing\)/);

		const off = setAddon(data, 'math', false);
		const flipped = JSON.parse(readFileSync(addonsFilePath(data), 'utf8'));
		flipped.addons.math.on = true;
		writeFileSync(addonsFilePath(data), JSON.stringify(flipped));
		assert.equal(isAddonOnIn(data, 'math'), true, 'the default (on): the flipped value is not the proved one');
		setAddon(data, 'math', true);
		setAddon(data, 'math', false);
		setAddon(data, 'math', true);
		const replayed = JSON.parse(readFileSync(addonsFilePath(data), 'utf8'));
		replayed.addons.math = off;
		writeFileSync(addonsFilePath(data), JSON.stringify(replayed));
		assert.equal(isAddonOnIn(data, 'math'), true, 'an older event no longer proves its nonce');
	});

	test('nothing is written when the proof line cannot be, and a symlinked file is never written through', () => {
		const data = freshData();
		const elsewhereProof = path.join(root, `proof-${count}.jsonl`);
		writeFileSync(elsewhereProof, '');
		symlinkSync(elsewhereProof, addonsProofPath(data));
		assert.throws(() => setAddon(data, 'math', false), /addons-trace\.jsonl cannot be (?:read|opened)/);
		assert.equal(readFileSync(elsewhereProof, 'utf8'), '', 'not appended through the symlink');
		assert.equal(readProvedAddons(data).entries.size, 0);
		rmSync(addonsProofPath(data));
		const elsewhere = path.join(root, 'target.json');
		writeFileSync(elsewhere, 'kept');
		symlinkSync(elsewhere, addonsFilePath(data));
		assert.throws(() => setAddon(data, 'math', false), /not a regular file/);
		assert.equal(readFileSync(elsewhere, 'utf8'), 'kept');
	});

	test('a test override still wins over the file', () => {
		const data = freshData();
		setAddon(data, 'math', false);
		overrideAddonForTests('math', true);
		try {
			assert.equal(isAddonOnIn(data, 'math'), true);
		} finally {
			overrideAddonForTests('math', null);
		}
	});
});

describe('the server\'s held read', () => {
	test('one read per data folder within the refresh time, then the file again; folders apart; no folder is the default; a damaged file is the defaults', () => {
		const [one, two] = [freshData(), freshData()];
		const start = 1_000_000;
		assert.equal(isAddonOnCached('math'), true, 'no folder: the default');
		assert.equal(cachedAddonRead(one, start).entries.size, 0);
		setAddon(one, 'math', false);
		assert.equal(cachedAddonRead(one, start + 10).entries.size, 0, 'held: the file is not read again yet');
		assert.equal(cachedAddonRead(one, start + 5000).entries.get('math')?.on, false, 'later: the flip is seen');
		assert.equal(cachedAddonRead(two, start + 5000).entries.size, 0, 'another folder is read on its own');
		forgetAddonRead(one);
		assert.equal(isAddonOnCached('math', one), false);
		writeFileSync(addonsFilePath(two), '{not json');
		forgetAddonRead();
		assert.equal(isAddonOnCached('math', two), true, 'damaged: the default');
		forgetAddonRead();
	});
});

describe('a flooded or lost proof', () => {
	test('flooding the global trace changes nothing: the proof is in its own file', () => {
		const data = freshData();
		setAddon(data, 'math', false);
		appendFileSync(path.join(addonsTraceDir(data), 'trace.jsonl'), `${'x'.repeat(1024)}\n`.repeat(9 * 1024));
		assert.equal(isAddonOnIn(data, 'math'), false);
	});

	test('a flooded proof file proves nothing: the default, a warning, and no switch until the user repairs it', () => {
		const data = freshData();
		setAddon(data, 'math', false);
		appendFileSync(addonsProofPath(data), `${'x'.repeat(1024)}\n`.repeat(ADDONS_PROOF_MAX_BYTES / 1024 + 1));
		assert.equal(isAddonOnIn(data, 'math'), true, 'the default');
		assert.match(addonStates(data).problems.join('\n'), /math: its proof cannot be checked \(addons-trace\.jsonl is larger than/);
		assert.throws(() => lastAddonSet(data, 'math'), /larger than/);
		assert.throws(() => setAddon(data, 'math', true), /larger than/);
	});

	test('with the proof file lost, the cutoff is the entry\'s own since, never none', () => {
		const data = freshData();
		const entry = setAddon(data, 'math', false);
		rmSync(addonsProofPath(data));
		assert.equal(isAddonOnIn(data, 'math'), true, 'the default');
		assert.equal(lastAddonSet(data, 'math'), new Date(Date.parse(entry.since)).toISOString());
		assert.equal(lastAddonSet(data, 'map'), null, 'never switched');
	});

	test('the proof line keeps the user\'s words, capped', () => {
		const data = freshData();
		setAddon(data, 'math', false, `turn math off ${'x'.repeat(400)}`);
		const proof = JSON.parse(readFileSync(addonsProofPath(data), 'utf8').trim());
		assert.equal(proof.said.length, SAID_MAX_CHARACTERS);
		assert.match(proof.said, /^turn math off /);
		assert.deepEqual([proof.addon, proof.on, proof.session, proof.trace], ['math', false, 's', 'tr_test0001']);
	});
});

describe("the user's words", () => {
	test('they must name the add-on with the action within two words of the name', () => {
		assert.equal(addonWordsProblem('please turn math off', 'math', false), null);
		assert.equal(addonWordsProblem('turn off math', 'math', false), null);
		assert.equal(addonWordsProblem('turn the network view on', 'network-view', true), null);
		assert.equal(addonWordsProblem('disable network-view', 'network-view', false), null);
		assert.match(addonWordsProblem('please turn the map off', 'math', false) ?? '', /do not name the add-on/);
		assert.match(addonWordsProblem('turn off the mathematics renderer', 'math', false) ?? '', /do not name the add-on/, 'a whole word only');
		assert.match(addonWordsProblem('what about math here', 'math', false) ?? '', /do not say off next to math/);
		assert.match(addonWordsProblem('math is fine but the rest goes off', 'math', false) ?? '', /do not say off next to math/, 'off too far from the name');
	});

	test('the opposite action next to the name refuses: "math on, library off" never turns math off', () => {
		assert.match(addonWordsProblem('math on, library off', 'math', false) ?? '', /put "on" next to math/);
		assert.match(addonWordsProblem('turn math on, library off', 'math', false) ?? '', /put "on" next to math/);
		assert.equal(addonWordsProblem('turn math on, library off', 'math', true), null, 'it is an on for math');
		assert.match(addonWordsProblem('turn math on, library off', 'library', false) ?? '', /put "on" next to library/, 'too close to tell: refused');
		assert.match(addonWordsProblem('enable math or disable it', 'math', false) ?? '', /put "on" next to math/);
	});

	test('the sentence must be a whole plain instruction: no question, hypothetical or reported speech', () => {
		assert.equal(addonPromptProblem('Turn the library off.', 'turn the library off'), null);
		assert.equal(addonPromptProblem('ok, please turn the library off!', 'turn the library off'), null, 'a leading ok or please aside');
		assert.equal(addonPromptProblem('is it working? turn the library off', 'turn the library off'), null, 'another sentence may ask');
		assert.equal(addonPromptProblem('turn the library off\nwhy is that?', 'turn the library off'), null, 'a line break ends the sentence');
		const refused: [string, string, RegExp][] = [
			['should I turn the library off?', 'turn the library off', /not a whole sentence/],
			['should I turn math off', 'should i turn math off', /not an instruction \("should"\)/],
			['if I turn math off what breaks', 'if i turn math off what breaks', /not an instruction \("if"\)/],
			['turn math off why', 'turn math off', /not a whole sentence/],
			['turn math off why', 'turn math off why', /not an instruction \("why"\)/],
			['he said turn math off ok', 'he said turn math off ok', /not an instruction \("said"\)/],
			['turn the library off, ok?', 'turn the library off, ok', /a question/],
			['please turn math off for this dashboard', 'turn math off', /not a whole sentence/],
		];
		for (const [prompt, quoted, reason] of refused) assert.match(addonPromptProblem(prompt, quoted) ?? '', reason, prompt);
		const long = `turn the library off ${'and then more words '.repeat(5)}`;
		assert.match(addonPromptProblem(long, 'turn the library off') ?? '', new RegExp(`at most ${MAX_SWITCH_PROMPT_WORDS} words`));
	});

	test('a curly apostrophe is the same word as a straight one, so a question is never missed for want of a match', () => {
		assert.match(addonPromptProblem('should I turn math’s renderer off?', "turn math's renderer off") ?? '', /not a whole sentence/);
		assert.match(addonPromptProblem('should I turn math’s renderer off?', "should i turn math's renderer off") ?? '', /not an instruction|a question/);
		assert.equal(addonPromptProblem('turn math’s renderer off', "turn math's renderer off"), null);
	});
});

describe('the tool guard', () => {
	const rules = { caller: 'the chat session' };
	test('no file-writing tool writes a data folder\'s addons.json, and no command names it with a data folder', () => {
		const data = freshData();
		for (const tool of ['Write', 'Edit', 'MultiEdit']) assert.match(guardDenial(tool, { file_path: addonsFilePath(data) }, rules) ?? '', /may not write addons\.json/, tool);
		assert.match(guardDenial('Bash', { command: `echo '{}' > ${addonsFilePath(data)}` }, rules) ?? '', /may not name the add-on switch/);
		assert.match(guardDenial('Bash', { command: 'jq . "$AGENT_PLANNER_DATA/addons.json"' }, rules) ?? '', /may not name the add-on switch/);
		assert.match(guardDenial('Write', { file_path: addonsProofPath(data) }, rules) ?? '', /may not write addons-trace\.jsonl/);
		assert.match(guardDenial('Bash', { command: `echo x >> ${addonsProofPath(data)}` }, rules) ?? '', /may not name the add-on switch/);
	});

	test('a write through a symlink into the data folder is caught; an addons.json elsewhere is not the switch', () => {
		const data = freshData();
		const link = path.join(root, `link-${count}.json`);
		symlinkSync(addonsFilePath(data), link);
		assert.match(guardDenial('Write', { file_path: link }, rules) ?? '', /may not write/);
		assert.equal(guardDenial('Write', { file_path: path.join(root, 'app', 'addons.json') }, rules), null);
		assert.equal(guardDenial('Bash', { command: 'cat src/addons.json' }, rules), null);
	});
});
