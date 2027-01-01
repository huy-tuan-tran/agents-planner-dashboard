// The only links the Markdown reader makes: the dashboard's own hash routes a session summary card holds (`#review/<id>`, `#commit/<sha>[@<repo>][/<path>]`) and
// the in-card anchor `#code-...`. Anything else, hostile link text and targets included, stays the text it was written as (security-relevant: untrusted
// text is rendered as text; see specs/core/routes-and-security.md, "Security notes").
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { codeAnchor, commitHref, internalHref, parseInternalHref } from '@agent-planner/core/domain/summary-links.ts';
import { parseInline, parseMarkdown } from '../../ui/lib/markdown.ts';
import { anchorOf } from '../../ui/docs/anchor-link.ts';

const SHA = 'a'.repeat(40);
const hrefs = (text: string): (string | undefined)[] => parseInline(text).map((part) => part.href);
const joined = (text: string): string => parseInline(text).map((part) => part.value).join('');

describe('links the page follows', () => {
	test('a commit, a file of a commit (percent-encoded), a repo and an item are links, with the href rebuilt from the parts', () => {
		assert.deepEqual(parseInline(`[\`abc12345\`](#commit/${SHA})`), [{ type: 'code', value: 'abc12345', href: `#commit/${SHA}` }]);
		assert.deepEqual(parseInline(`[see](#review/20261207-review-x-y)`), [{ type: 'text', value: 'see', href: '#review/20261207-review-x-y' }]);
		const file = 'apps/web/ui/My (file) [x].ts';
		const href = commitHref(SHA, 'frontend', file);
		assert.match(href, /^#commit\/a{40}@frontend\/apps\/web\/ui\/My%20%28file%29%20%5Bx%5D\.ts$/);
		assert.deepEqual(parseInline(`[\`p\`](${href})`), [{ type: 'code', value: 'p', href }]);
		assert.deepEqual(parseInternalHref(href), { kind: 'commit', sha: SHA, repo: 'frontend', file });
		assert.equal(internalHref(href), href);
	});

	test('a link in a table cell, a list item and a heading is a link; text around it stays separate text', () => {
		const blocks = parseMarkdown(`| a | b |\n| --- | --- |\n| [x](#review/abc-def) | y |\n\n- [z](#review/abc-def) after`);
		assert.equal(blocks[0]?.type, 'table');
		if (blocks[0]?.type === 'table') assert.equal(blocks[0].rows[0]?.[0]?.[0]?.href, '#review/abc-def');
		if (blocks[1]?.type === 'list') assert.deepEqual(blocks[1].items[0], [{ type: 'text', value: 'z', href: '#review/abc-def' }, { type: 'text', value: ' after' }]);
	});

	test('the in-card anchor: a `{#code-...}` heading marker sets its anchor, an invalid one stays text', () => {
		const [good, bad] = parseMarkdown('#### t1 Title {#code-apd-t1}\n#### t2 Title {#evil"onload}');
		assert.equal(good?.type === 'heading' ? good.anchor : 'no', 'code-apd-t1');
		assert.equal(good?.type === 'heading' ? good.inline.map((part) => part.value).join('') : '', 't1 Title');
		assert.equal(bad?.type === 'heading' ? bad.anchor : 'no', undefined);
		assert.equal(bad?.type === 'heading' ? bad.inline.map((part) => part.value).join('') : '', 't2 Title {#evil"onload}');
	});

	test('the anchor id is sanitized to lower case letters, digits and single dashes', () => {
		assert.equal(codeAnchor('q-addons', 'Q_netview'), 'code-q-addons-q-netview');
		assert.equal(codeAnchor('a b', '<script>"x"'), 'code-a-b-script-x');
		assert.match(codeAnchor('p', 'x'.repeat(300)), /^code-p-x+$/);
		assert.ok(codeAnchor('p', 'x'.repeat(300)).length <= 100);
		assert.equal(anchorOf('#code-apd-t1'), 'code-apd-t1');
	});
});

describe('escaped text', () => {
	test('a backslash before a character the writer escapes shows the character as text, and a link whose bracket is escaped is no link', () => {
		assert.equal(parseInline('a \\<b\\> \\| \\`c\\` \\*d\\* \\_e \\\\ f').map((part) => part.value).join(''), 'a <b> | `c` *d* _e \\ f');
		const parts = parseInline('\\[click\\](#review/abc-def)');
		assert.deepEqual(parts.map((part) => part.href).filter(Boolean), []);
		assert.equal(parts.map((part) => part.value).join(''), '[click](#review/abc-def)');
		assert.deepEqual(parseInline('`a\\b`'), [{ type: 'code', value: 'a\\b' }], 'inside code a backslash stays');
	});
});

describe('hostile links stay text', () => {
	const hostile = [
		'[click](javascript:alert(1))',
		'[click](https://evil.example/x)',
		'[click](//evil.example)',
		'[click](data:text/html,<script>alert(1)</script>)',
		'[click](#)',
		'[click](#docs/secret)',
		'[click](#tasks/x)',
		'[click](#main)',
		'[click](#review/UPPER)',
		'[click](#review/a)',
		'[click](#review/abc-def/extra)',
		`[click](#commit/xyz)`,
		`[click](#commit/${SHA}/../../etc/passwd)`,
		`[click](#commit/${SHA}/a/%2e%2e/b)`,
		`[click](#commit/${SHA}/a%2Fb)`,
		`[click](#commit/${SHA}/a%5Cb)`,
		`[click](#commit/${SHA}/%00)`,
		`[click](#commit/${SHA}/.git/config)`,
		`[click](#commit/${SHA}@bad%20repo/x)`,
		`[click](#commit/${SHA}@a@b/x)`,
		`[click](#commit/${SHA}//x)`,
		'[click](#code-)',
		'[click](#code-UPPER)',
		'[click](#code-a--b)',
		'[click](#code-a/b)',
		'[click](#code-"onclick=alert(1))',
		'[click](#evil)',
	];
	for (const text of hostile) {
		test(text, () => {
			assert.deepEqual(hrefs(text).filter(Boolean), [], 'no link');
			assert.equal(joined(text), text, 'the whole token is still shown, as written');
		});
	}

	test('link text cannot hold markup, and a label with brackets or a newline is no link', () => {
		assert.deepEqual(parseInline('[<img src=x onerror=alert(1)>](#review/abc-def)'), [{ type: 'text', value: '<img src=x onerror=alert(1)>', href: '#review/abc-def' }]);
		assert.deepEqual(hrefs('[a[b](#review/abc-def)').filter(Boolean), ['#review/abc-def']);
		assert.deepEqual(hrefs('[a\nb](#review/abc-def)').filter(Boolean), []);
		assert.deepEqual(hrefs('`[x](#review/abc-def)`'), [undefined], 'a link inside a code span is code');
	});

	test('a link with a title or angle brackets is not a link, and an image form never loads a file (the `!` stays text)', () => {
		assert.deepEqual(parseInline('![x](#review/abc-def)').map((part) => part.value), ['!', 'x']);
		assert.deepEqual(hrefs('[x](#review/abc-def "title")').filter(Boolean), []);
		assert.deepEqual(hrefs('[x](<#review/abc-def>)').filter(Boolean), []);
	});
});
