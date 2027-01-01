// mergeRecordEditRefusal: an edit of a merge record keeps the "## Beyond the request" section and the "- beyond:" check line merge.ts wrote.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { recordBody } from '../../src/addons/autopilot/merge-run.ts';
import { mergeRecordEditRefusal } from '../../src/merge-record-guard.ts';

const record = (beyond: string) => recordBody('what it brings', 'not needed', '', 'none', [], [], '', '', '', '', beyond);
const listed = record('added a fallback\nrenamed the helper');
const plain = record('none');

test('an edit that leaves both parts alone passes: a new summary, an added section, CRLF line ends', () => {
	for (const body of [listed, plain]) {
		assert.equal(mergeRecordEditRefusal(body, body.replace('what it brings', 'what it brings, reverted by abc123')), null);
		assert.equal(mergeRecordEditRefusal(body, `${body}\n## Revert\n\nreverted by abc123\n`), null);
		assert.equal(mergeRecordEditRefusal(body, body.replace(/\n/g, '\r\n')), null);
	}
});

test('dropping or changing the section or the line is refused, and the message holds what to restore', () => {
	const changes: [string, string][] = [
		['the section dropped', listed.slice(listed.indexOf('## Summary'))],
		['one item dropped', listed.replace('- renamed the helper\n', '')],
		['text added in the section', listed.replace('- renamed the helper\n', '- renamed the helper\n\nnone of this matters\n')],
		['the heading renamed', listed.replace('## Beyond the request', '## Notes')],
		['the line dropped', listed.replace(/- beyond: .*\n/, '')],
		['the line set to none', listed.replace(/- beyond: .*\n/, '- beyond: none\n')],
		['the line moved out of Checks', `${listed.replace(/- beyond: .*\n/, '')}\n## Notes\n\n- beyond: added a fallback renamed the helper\n`],
	];
	for (const [what, body] of changes) {
		const refusal = mergeRecordEditRefusal(listed, body) ?? '';
		assert.match(refusal, /Nothing was changed\. Put back this section:\n\n## Beyond the request\n\n- added a fallback\n- renamed the helper\n\nand this line under ## Checks:\n\n- beyond: added a fallback renamed the helper$/, what);
	}
	assert.match(mergeRecordEditRefusal(plain, plain.replace('- beyond: none\n', '')) ?? '', /no "## Beyond the request" section, and this line under ## Checks:\n\n- beyond: none$/);
	assert.ok(mergeRecordEditRefusal(plain, `## Beyond the request\n\n- more\n\n${plain}`), 'a section the gate did not write');
});

test('a record made before the beyond line existed, and any other review, can be edited freely', () => {
	const old = plain.replace('- beyond: none\n', '');
	assert.match(old, /- stop kinds: none\n/);
	assert.equal(mergeRecordEditRefusal(old, 'something else'), null);
	assert.equal(mergeRecordEditRefusal('## Summary\n\nplain review', 'something else'), null);
});

const SECTION = '## Beyond the request';

test('an edit that keeps the text but hides it from the page is refused', () => {
	const afterSection = listed.indexOf('## Summary');
	const hidden: [string, string][] = [
		['a comment opened above and never closed', `<!--\n${listed}`],
		['a comment around the section', `<!--\n${listed.slice(0, afterSection)}-->\n${listed.slice(afterSection)}`],
		['a code fence around the section', `\`\`\`\n${listed.slice(0, afterSection)}\`\`\`\n${listed.slice(afterSection)}`],
		['a tilde fence opened above and never closed', `~~~\n${listed}`],
		['a math block around the section', `$$\n${listed.slice(0, afterSection)}$$\n${listed.slice(afterSection)}`],
		['a comment that shows only with math off', `$$\n<!--\n$$\n${listed}`],
		['a comment past the math budget', `${'$x$ '.repeat(100)}\n\n$$\n<!--\n$$\n${listed}`],
		['a fence that only the stored, trimmed body has', `    \`\`\`\n${listed}`],
		['a comment above the Checks only', listed.replace('## Checks', '<!--\n## Checks')],
		['a fence opened right under the heading', listed.replace(`${SECTION}\n`, `${SECTION}\n\`\`\`\n`)],
		['a lone carriage return that joins the heading to the line above', `intro\r${listed}`],
		['a line separator after the heading', listed.replace(SECTION, `${SECTION}\u2028`)],
	];
	for (const [what, body] of hidden) assert.match(mergeRecordEditRefusal(listed, body) ?? '', /Nothing was changed/, what);
});

test('comments, fences and math that leave both parts shown still pass', () => {
	const kept = [
		`${listed}\n<!-- plan:phase:one -->\n`,
		listed.replace('what it brings', 'what it brings\n\n```\n<!-- not a comment here\n```\n\n$$\nx^2\n$$'),
		`<!-- a marker -->\n${listed}`,
		`${listed}\n\n<!-- never closed, but below everything`,
	];
	for (const body of kept) assert.equal(mergeRecordEditRefusal(listed, body), null, body);
});

test('a heading the raw check does not match cannot forge either part, on a record that hides one or on a "beyond: none" record', () => {
	const hiddenChecks = recordBody('what it brings\n<!-- never closed', 'not needed', '', 'none', [], [], '', '', '', '', 'added a fallback');
	const forged: [string, string, string][] = [
		['a Beyond section on a none record', plain, `## **Beyond the request**\n\n- nothing to see\n\n${plain}`],
		['a Checks line on a record whose Checks are hidden', hiddenChecks, `## **Checks**\n\n- beyond: none\n\n${hiddenChecks}`],
		['a Beyond section on a record whose section is hidden', `<!--\n${listed}`, `## **Beyond the request**\n\n- only a rename\n\n<!--\n${listed}`],
	];
	for (const [what, before, after] of forged) assert.match(mergeRecordEditRefusal(before, after) ?? '', /Nothing was changed/, what);
	assert.match(mergeRecordEditRefusal(hiddenChecks, hiddenChecks.replace('\n<!-- never closed', '')) ?? '', /cannot be repaired by an edit/);
});
