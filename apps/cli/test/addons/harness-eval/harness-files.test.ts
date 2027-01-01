// Which exported files are harness sources (the ones `compare` names when they change), and which paths are case folders.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { HARNESS_MODULES, isEvalsPath, isHarnessFile } from '../../../src/addons/harness-eval/harness.ts';

const repoRoot = path.resolve(import.meta.dir, '../../../../..');

test('the skills, the hooks, the top-level CLIs and specs/core/workflow.md are harness sources; the rest is not', () => {
	for (const file of ['skills/agent-planner/SKILL.md', 'skills/verify-cards/SKILL.md', 'apps/hooks/remind.ts', 'apps/hooks/src/skill-hint.ts', 'apps/cli/pending.ts', 'specs/core/workflow.md']) assert.ok(isHarnessFile(file), file);
	for (const file of ['apps/cli/src/session-label.ts', 'specs/core/overview.md', 'skills/harness-eval/SKILL.md', 'README.md', 'e2e/board/plan.test.ts']) assert.ok(!isHarnessFile(file), file);
});

test('a module that prints a CLI message counts as a harness source', () => {
	for (const file of ['packages/core/src/domain/trace.ts', 'apps/cli/src/task-link.ts', 'packages/core/src/storage/pending-store.ts']) assert.ok(isHarnessFile(file), file);
});

test('apps/cli/harness-eval.ts is not a harness source: sessions are denied it', () => {
	assert.ok(!isHarnessFile('apps/cli/harness-eval.ts'));
});

test('the module list is sorted and has no duplicates', () => {
	assert.deepEqual([...HARNESS_MODULES], [...new Set(HARNESS_MODULES)].sort());
});

// Embedder protocol errors and the library worker's prompt: no session reads them as a CLI message.
const NOT_CLI_TEXT = new Set(['apps/cli/src/addons/network-view/network-cli.ts', 'apps/cli/src/addons/library/library-worker.ts', 'packages/core/src/integrations/embedder.ts', 'packages/core/src/integrations/library-search-run.ts']);
// Every CLI and hook by its file name, read from the folders so a new one is never left out (a hand list missed merge.ts).
const CLI_NAMES = ['apps/cli', 'apps/hooks'].flatMap((folder) => readdirSync(path.join(repoRoot, folder)).filter((file) => file.endsWith('.ts')).map((file) => file.slice(0, -'.ts'.length))).join('|');
const COMMAND_STRING_RE = new RegExp(`\\b(?:${CLI_NAMES})\\.ts (?:add|set|start|finish|done|withdraw|pickup|review|edit|list|status|task|resolve|reject|followup|propose|approve)\\b|\\bcliCommand\\(`);
const THROWN_TEXT_RE = /throw new (?:CliError|PlanEditError|Error)\(\s*[`'"]/;
// A literal printed with console.error, or a returned string that names a dashboard CLI file: both reach an agent as CLI output.
const PRINTED_TEXT_RE = /console\.error\(\s*[`'"]/;
const CLI_NAMING_RETURN_RE = new RegExp(`\\b(?:return\\s+|error: )[\`'"][^\\n]*\\b(?:${CLI_NAMES})\\.ts\\b`);
// A sentence in a literal that names a CLI, however it gets out (a constant, a property, a thrown class of its own); a bare path or import is not one.
const CLI_SENTENCE_RE = new RegExp(`[\`'"](?:${CLI_NAMES})\\.ts\\s|[\`'"][^\`'"\\n]*\\s(?:${CLI_NAMES})\\.ts\\b`);

test('a module that builds a dashboard command, throws or prints a message, or returns text naming a dashboard CLI is listed (so its change changes the harness)', () => {
	const unlisted: string[] = [];
	for (const pattern of ['apps/cli/src/**/*.ts', 'packages/core/src/**/*.ts']) {
		for (const file of new Bun.Glob(pattern).scanSync(repoRoot)) {
			if (file.startsWith('apps/cli/src/addons/harness-eval/') || NOT_CLI_TEXT.has(file) || HARNESS_MODULES.includes(file)) continue;
			// Comments name commands all the time; only code that builds one counts.
			const code = readFileSync(path.join(repoRoot, file), 'utf8').split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join('\n');
			if (COMMAND_STRING_RE.test(code) || THROWN_TEXT_RE.test(code) || PRINTED_TEXT_RE.test(code) || CLI_NAMING_RETURN_RE.test(code) || CLI_SENTENCE_RE.test(code)) unlisted.push(file);
		}
	}
	assert.deepEqual(unlisted, [], 'add each to HARNESS_MODULES in harness.ts (or to NOT_CLI_TEXT here when no session reads its text)');
});

test('isEvalsPath: a case folder is any skill\'s evals/', () => {
	for (const file of ['skills/agent-planner/evals/case-1/case.yaml', 'skills/x/evals', 'skills/x/evals/_runs/r/run.json']) assert.ok(isEvalsPath(file), file);
	for (const file of ['skills/agent-planner/SKILL.md', 'apps/cli/src/addons/harness-eval/self-test/case.yaml', 'evals/x']) assert.ok(!isEvalsPath(file), file);
});
