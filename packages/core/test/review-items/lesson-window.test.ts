// The lessons of a Complete session window: only lines after the window's start, a repeated cause grouped, a lesson a merge of the window fixed marked,
// the Results line, and the git-reading wrapper over real plan logs.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { lessonFixOf, lessonResultLine, lessonsForWindow } from '@agent-planner/core/domain/lesson-window.ts';
import type { LessonLinks } from '@agent-planner/core/domain/lesson-window.ts';

const merges = [
	{ sha: 'abcdef1234567890abcdef1234567890abcdef12', at: '2026-12-09T20:00:00+00:00' },
	{ sha: '1234567890abcdef1234567890abcdef12345678', at: '2026-12-09T21:00:00+00:00' },
];
const noLinks: LessonLinks = { tasks: new Set(), merged: new Map(), causes: [], fixes: [] };
const links: LessonLinks = { ...noLinks, tasks: new Set(['alpha/apd-other-task', 'alpha/apd-open']), merged: new Map([['alpha/apd-other-task', merges[1]?.sha ?? '']]) };
const of = (task: string) => ({ scope: 'alpha', task });
const fixedOf = (entries: ReturnType<typeof entry>[], extra: Partial<LessonLinks> = {}) => lessonsForWindow(entries, '', merges, { ...links, ...extra }).map((lesson) => lesson.fixedIn);
const entry = (at: string, text: string, source = 'alpha') => ({ source, at, text });

describe('lessonsForWindow', () => {
	test('keeps only the lines logged after the window start', () => {
		const found = lessonsForWindow([entry('2026-12-08T10:00:00Z', 'old | old cause | fix'), entry('2026-12-09T10:00:00Z', 'new | new cause | fix')], '2026-12-09T00:00:00Z', [], noLinks);
		assert.deepEqual(found.map((lesson) => lesson.what), ['new']);
		assert.equal(lessonsForWindow([entry('2026-12-08T10:00:00Z', 'old | c | f')], '', [], noLinks).length, 1);
	});

	test('groups a repeated cause (or the same what with no cause) into one with a count', () => {
		const found = lessonsForWindow(
			[entry('2026-12-09T10:00:00Z', 'gate ignored the switch | The gate reads words | open'), entry('2026-12-09T11:00:00Z', 'gate ignored it again | the gate reads words! | fixed', 'beta'), entry('2026-12-09T12:00:00Z', 'a lone note'), entry('2026-12-09T12:30:00Z', 'A lone note')],
			'',
			[],
			noLinks,
		);
		assert.deepEqual(found.map((lesson) => [lesson.what, lesson.count, lesson.source]), [['gate ignored the switch', 2, 'alpha'], ['a lone note', 2, 'alpha']]);
		assert.equal(found[0]?.fix, 'open');
	});

	test('marks a lesson fixed when its own line says so, naming a merge sha or a task that merged', () => {
		const found = lessonsForWindow(
			[entry('2026-12-09T10:00:00Z', 'bug one | cause one | fixed by abcdef1 | origin: work'), entry('2026-12-09T10:01:00Z', 'bug two | cause two | fixed by task apd-other-task'), entry('2026-12-09T10:02:00Z', 'bug three | cause three | not yet')],
			'',
			merges,
			links,
		);
		assert.deepEqual(found.map((lesson) => lesson.fixedIn), ['abcdef12', '12345678', '']);
		assert.equal(found[0]?.origin, 'work');
	});

	test('a sha or a task id that only appears in a lesson is no link', () => {
		for (const text of ['x | abcdef1 made one gap longer | open', 'x | c | reported fixed in abcdef1 but still fails', 'x | no case reaches apd-other-task | add one', 'the wrap-up eval measured nothing | c | f']) {
			assert.deepEqual(fixedOf([entry('2026-12-09T10:00:00Z', text)]), [''], text);
		}
	});

	test('a lesson fix line or an improvement with the same cause links the task, and its merge record gives the commit', () => {
		const lines = [entry('2026-12-09T10:00:00Z', 'the flag was dropped | first value wins | take a list')];
		assert.deepEqual(fixedOf(lines, { fixes: [{ ...of('apd-other-task'), what: 'The flag was dropped.' }] }), ['12345678']);
		assert.deepEqual(fixedOf(lines, { causes: [{ ...of('apd-other-task'), cause: 'First value wins' }] }), ['12345678']);
		assert.deepEqual(fixedOf(lines, { causes: [{ ...of('apd-other-task'), cause: 'first value wins, and other gaps' }] }), [''], 'a cause that only holds it is another one');
		assert.deepEqual(fixedOf(lines, { causes: [{ ...of('apd-other-task'), cause: 'first value wins' }, { ...of('apd-open'), cause: 'first value wins' }] }), [''], 'one of its tasks has not merged');
		assert.deepEqual(fixedOf(lines, { fixes: [{ ...of('apd-no-record'), what: 'the flag was dropped' }] }), ['']);
	});

	test('a lesson logged again after the merge is not fixed by it', () => {
		const fixes = [{ ...of('apd-other-task'), what: 'flaky' }];
		assert.deepEqual(fixedOf([entry('2026-12-09T10:00:00Z', 'flaky | timing | a'), entry('2026-12-09T22:00:00Z', 'flaky | timing | b')], { fixes }), ['']);
		assert.deepEqual(fixedOf([entry('2026-12-09T10:00:00Z', 'x | same cause | fixed in abcdef1'), entry('2026-12-09T22:00:00Z', 'x | same cause | back again')]), ['']);
	});

	test('a later lesson with the same "what went wrong" and another cause means it came back: no entry says that merge fixed it', () => {
		const fixes = [{ ...of('apd-other-task'), what: 'flaky port' }];
		const first = entry('2026-12-09T10:00:00Z', 'flaky port | port reuse in runner');
		for (const again of ['flaky port', 'Flaky port. | the OS handed it out twice']) {
			assert.deepEqual(fixedOf([first, entry('2026-12-09T22:00:00Z', again)], { fixes }), ['', ''], again);
			assert.deepEqual(fixedOf([first, entry('2026-12-09T20:30:00Z', again)], { fixes }), ['12345678', '12345678'], `before the merge: ${again}`);
		}
		const stated = entry('2026-12-09T10:00:00Z', 'x | cause one | fixed by abcdef1');
		assert.deepEqual(fixedOf([stated, entry('2026-12-09T22:00:00Z', 'x | cause two')]), ['', '']);
		assert.deepEqual(fixedOf([stated, entry('2026-12-09T22:00:00Z', 'x | cause two | fixed by 1234567')]), ['', '12345678'], 'a later merge fixed what came back');
		assert.deepEqual(fixedOf([stated, entry('2026-12-09T22:00:00Z', 'x | cause two | fixed by abcdef1')]), ['abcdef12', 'abcdef12'], 'a line that states the fix may be logged after it');
	});

	test('text in another alphabet is its own words, and text with no letter or digit matches nothing', () => {
		const fixes = [{ ...of('apd-other-task'), what: 'ビルドが失敗した' }];
		assert.deepEqual(fixedOf([entry('2026-12-09T10:00:00Z', 'テストが失敗した')], { fixes }), ['']);
		assert.deepEqual(fixedOf([entry('2026-12-09T10:00:00Z', 'ビルドが失敗した')], { fixes }), ['12345678']);
		assert.deepEqual(fixedOf([entry('2026-12-09T10:00:00Z', '???')], { fixes: [{ ...of('apd-other-task'), what: '!!!' }] }), ['']);
		assert.equal(lessonsForWindow([entry('2026-12-09T10:00:00Z', '???'), entry('2026-12-09T11:00:00Z', '!!!')], '', [], noLinks).length, 2);
	});

	test('a duplicate that says it was fixed later makes the whole group fixed', () => {
		const after = lessonsForWindow([entry('2026-12-09T10:00:00Z', 'x | same cause | open'), entry('2026-12-09T22:00:00Z', 'x | same cause | fixed in abcdef1')], '', merges, noLinks);
		assert.deepEqual([after.length, after[0]?.count, after[0]?.fixedIn], [1, 2, 'abcdef12'], 'a line that states the fix may be logged after it');
		const before = lessonsForWindow([entry('2026-12-09T10:00:00Z', 'x | same cause | open'), entry('2026-12-09T11:00:00Z', 'x | same cause | fixed in abcdef1')], '', merges, noLinks);
		assert.equal(before[0]?.fixedIn, 'abcdef12');
	});

	test('reads a lesson fix log line', () => {
		assert.deepEqual(lessonFixOf('lesson fix: apd-x | the gate ignored the switch'), { task: 'apd-x', what: 'the gate ignored the switch' });
		assert.equal(lessonFixOf('the lesson fix: apd-x is done'), null);
	});
});

describe('lessonResultLine', () => {
	test('says fixed in the commit, else the decided fix, else that none is decided; a repeat shows its count', () => {
		const base = { source: 'alpha', what: 'the gate ignored the switch', cause: 'c', fix: '', origin: '' as const, count: 1, fixedIn: '' };
		assert.equal(lessonResultLine({ ...base, fixedIn: 'abcdef12' }), '- the gate ignored the switch: fixed in abcdef12');
		assert.equal(lessonResultLine(base, 'improvement ticket, approved'), '- the gate ignored the switch: improvement ticket, approved');
		assert.equal(lessonResultLine({ ...base, count: 3 }), '- the gate ignored the switch (3 times): fix not decided');
	});
});
