import { describe, expect, test } from 'bun:test';
import { failureLines, failuresFromJunit, MAX_FAILURES_KEPT } from '../runner/failures.ts';

const report = (cases: string) => `<?xml version="1.0"?><testsuites><testsuite name="a.test.ts" file="a.test.ts">${cases}</testsuite></testsuites>`;

describe('the failure lines of a full unit run', () => {
	test('a report with no failure gives no line', () => {
		const xml = report('<testcase name="ok" classname="grp" file="a.test.ts" line="2" assertions="1" />');
		expect(failureLines(failuresFromJunit(xml))).toEqual([]);
	});

	test('a failing test gives its describe, name, file and first error line', () => {
		const xml = report(
			'<testcase name="ok" classname="grp" file="a.test.ts" />' +
				'<testcase name="bad one" classname="grp" file="a.test.ts"><failure type="AssertionError" message="expect(received).toBe(expected)&#10;&#10;Expected: 2">x</failure></testcase>',
		);
		expect(failureLines(failuresFromJunit(xml))).toEqual(['(fail) grp > bad one  (a.test.ts)', '  expect(received).toBe(expected)']);
	});

	test('entities are decoded, an empty message falls back to the body, and a test with no describe has no prefix', () => {
		const xml = report(
			'<testcase name="t" classname="t" file="b.test.ts"><failure type="Error" message="">Error: a &lt;b&gt; &amp; &quot;c&quot;&#10;at x</failure></testcase>',
		);
		expect(failureLines(failuresFromJunit(xml))).toEqual(['(fail) t  (b.test.ts)', '  Error: a <b> & "c"']);
	});

	test('past the cap the rest is counted', () => {
		const cases = Array.from({ length: MAX_FAILURES_KEPT + 3 }, (_, at) => `<testcase name="t${at}" classname="g" file="f.test.ts"><failure message="m${at}"/></testcase>`).join('');
		const lines = failureLines(failuresFromJunit(report(cases)));
		expect(lines).toHaveLength(MAX_FAILURES_KEPT * 2 + 1);
		expect(lines.at(-1)).toBe('+3 more');
	});
});
