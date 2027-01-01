// The library's documentation keeps up with the code: every switch and command the code has is in its spec page, the toolbox and the
// skill, and the entry points link the page. A switch or command added without its docs fails here.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...parts: string[]): string => readFileSync(path.join(repoRoot, ...parts), 'utf8');

const spec = read('specs', 'addons', 'library.md');
const toolbox = read('skills', 'agent-planner', 'references', 'toolbox.md');
const skill = read('skills', 'agent-planner', 'SKILL.md');

const LIBRARY_SOURCES = ['apps/cli/src/addons/library/context-cli.ts', 'apps/cli/src/addons/library/library-worker.ts', 'apps/cli/src/addons/library/library-eval.ts', 'packages/core/src/integrations/embedder.ts', 'packages/core/src/integrations/library-search-run.ts', 'apps/server/src/addons/library/routes.ts'];

// The switches the tests alone use are not user switches.
const TEST_ONLY_SWITCHES = new Set(['DASHBOARD_HOOK_STATE_DIR']);

test('every library switch in the code is in the spec page', () => {
	const switches = new Set(LIBRARY_SOURCES.flatMap((file) => read(...file.split('/')).match(/DASHBOARD_(?:EMBEDDER|LIBRARY_[A-Z_]+|CLAUDE_BIN)\b/g) ?? []));
	assert.ok(switches.size >= 4, `found only ${[...switches].join(', ')}`);
	for (const name of switches) {
		if (TEST_ONLY_SWITCHES.has(name)) continue;
		assert.ok(spec.includes(`\`${name}\``), `${name} is not in specs/addons/library.md`);
	}
});

test('every context.ts command is in the toolbox, and the skill points at the spec page', () => {
	const commands = [...read('apps', 'cli', 'src', 'addons', 'library', 'context-cli.ts').matchAll(/^\tcase '([a-z]+)'/gm)].map((match) => match[1]);
	assert.ok(commands.includes('search') && commands.includes('eval'), `found only ${commands.join(', ')}`);
	for (const command of new Set(commands)) assert.ok(new RegExp(`\`${command}[ \`]`).test(toolbox), `context.ts ${command} is not in the toolbox`);
	assert.ok(skill.includes('## Context library'));
	for (const flag of ['--update', '--supersedes', '--new']) assert.ok(skill.includes(flag), `the skill does not explain ${flag}`);
});

test('the spec page is linked from the README and every library trace action is listed', () => {
	assert.ok(read('README.md').includes('specs/addons/library.md'));
	const traceDoc = read('specs', 'core', 'plans-and-sessions.md');
	const actions = new Set(
		['apps/cli/src/addons/library/context-cli.ts', 'apps/cli/src/addons/library/library-worker.ts'].flatMap((file) => [...read(...file.split('/')).matchAll(/\btrace\(ids, '([a-z]+)'|action: '(library\.[a-z]+)'|action: `library\.\$\{action\}`/g)].flatMap((match) => [match[1] ? `library.${match[1]}` : (match[2] ?? '')])),
	);
	actions.delete('');
	for (const action of actions) assert.ok(traceDoc.includes(`\`${action}\``), `${action} is not in specs/core/plans-and-sessions.md`);
	assert.ok(readdirSync(path.join(repoRoot, 'specs', 'addons')).includes('library.md'));
});
