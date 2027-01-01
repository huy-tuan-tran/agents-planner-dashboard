// Both sidebars stay in view on wide screens: `.sidebar` is sticky inside the 1360px media query, and a later `.sidebar-right` rule
// with its own `position` has the same specificity, so it would win at every width and the chat would scroll away with the page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const stylesheet = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'style.css');

interface StyleRule {
	selectors: string[];
	body: string;
	media: string | null;
}

// Enough of a CSS reader for this file: plain rules at the top level or one @media level down.
function styleRules(css: string): StyleRule[] {
	const rules: StyleRule[] = [];
	const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
	const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
	const mediaRe = /@media([^{]+)\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/g;
	const collect = (text: string, media: string | null) => {
		for (const match of text.matchAll(ruleRe)) {
			rules.push({ selectors: (match[1] ?? '').split(',').map((selector) => selector.trim()), body: match[2] ?? '', media });
		}
	};
	for (const media of withoutComments.matchAll(mediaRe)) collect(media[2] ?? '', (media[1] ?? '').trim());
	collect(withoutComments.replace(mediaRe, ''), null);
	return rules;
}

const declares = (body: string, property: string) => new RegExp(`(^|;)\\s*${property}\\s*:`).test(body);

test('the sidebars are sticky from 1360px, and no .sidebar-right rule overrides that position', () => {
	const rules = styleRules(readFileSync(stylesheet, 'utf8'));
	const sticky = rules.find((rule) => rule.media?.includes('min-width: 1360px') && rule.selectors.includes('.sidebar') && /position:\s*sticky/.test(rule.body));
	assert.ok(sticky, '.sidebar is position: sticky inside the 1360px media query');
	const overriding = rules.filter((rule) => rule.selectors.includes('.sidebar-right') && declares(rule.body, 'position'));
	assert.deepEqual(
		overriding.map((rule) => `${rule.media ?? 'top level'}: ${rule.body.trim()}`),
		[],
		'a sticky element already anchors the absolutely placed resize handle, so .sidebar-right sets no position of its own',
	);
});
