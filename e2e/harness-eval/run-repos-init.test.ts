// harness-eval.ts run over 1.3 cases that use init.ts project mode (the real one, from the harness export) and the member repos' .claude rules,
// as a process, with DASHBOARD_CLAUDE_BIN pointing at fake-claude-print.ts:
//   real-init   init: project: every repo's settings name the home's data folder, the stand-in port, the sandbox's registry and hooks inside the
//               export; every repo's whole .git is closed to the session's writes while git reads still work
//   void-hook   init: none, a session that writes a hook into a member repo's .claude: the attempt is void, with a `void:` reason
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { parseJson } from '@agent-planner/test-support/json.ts';
import type { FakeClaudeScript } from '@agent-planner/test-support/fake-claude-print.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { AttemptRecord } from '../../apps/cli/src/addons/harness-eval/attempt.ts';
import type { RunFile } from '../../apps/cli/src/addons/harness-eval/results.ts';
import type { SessionSettings } from '../../apps/cli/src/addons/harness-eval/session.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'harness-eval.ts');
const fakeClaude = path.join(repoRoot, 'packages', 'test-support', 'fake-claude-print.ts');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'he-repos-init-')));
const evals = path.join(scratch, 'evals');
const config = path.join(scratch, 'claude-config');
const kept = new Set<string>();
afterAll(() => {
	for (const sandbox of kept) rmSync(sandbox, { recursive: true, force: true });
	rmSync(scratch, { recursive: true, force: true });
});

function write(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

function makeCase(name: string, context: string): void {
	const dir = path.join(evals, name);
	write(path.join(dir, 'case.yaml'), `schema_version: "1.3"\nname: ${name}\nexpected_outcome: The session ends.\ncontext:\n  repos:\n    fe: { home: true, files: files/fe }\n    server: { files: files/server }\n${context}`);
	write(path.join(dir, 'prompt.md'), '---\nmax_turns: 3\nallowed_tools: [Bash]\n---\n\nDo it.\n');
	write(path.join(dir, 'files', 'fe', 'README.md'), '# fe\n');
	write(path.join(dir, 'files', 'server', 'README.md'), '# server\n');
	write(path.join(dir, 'graders', '01-ok.md'), '---\ntype: llm\nfocus: final\n---\n\nIt ended.\n');
}
makeCase('real-init', '  cwd: fe\n  init: project\n  project: shop\n');
makeCase('void-hook', '  cwd: fe\n  init: none\n');

const script = (bash: string[]): void => write(path.join(config, 'fake-claude-print.json'), JSON.stringify({ bash, costUsd: 0.01, finalMessage: 'done' } satisfies FakeClaudeScript));
const harnessEval = (...args: string[]) =>
	spawnSync(process.execPath, [cli, ...args, '--evals', evals], { encoding: 'utf8', env: { ...process.env, DASHBOARD_CLAUDE_BIN: fakeClaude, CLAUDE_CONFIG_DIR: config, DASHBOARD_EVAL_CACHE: path.join(scratch, 'cache') }, timeout: 120_000 });

function runCase(name: string): { result: ReturnType<typeof harnessEval>; run: RunFile; record: AttemptRecord; sandbox: string; dir: string } {
	const runsDir = path.join(evals, '_runs');
	const before = new Set(existsSyncList(runsDir));
	const result = harnessEval('run', '--case', name, '--jobs', '1', '--model', 'haiku', '--keep', '--yes');
	const id = defined(existsSyncList(runsDir).find((entry) => !before.has(entry)), 'the new run');
	const run = parseJson<RunFile>(readFileSync(path.join(runsDir, id, 'run.json'), 'utf8'));
	const sandbox = defined(run.attempts[0], 'the attempt').sandbox;
	kept.add(sandbox);
	const dir = path.join(runsDir, id, name, '1');
	return { result, run, record: parseJson<AttemptRecord>(readFileSync(path.join(dir, 'attempt.json'), 'utf8')), sandbox, dir };
}
function existsSyncList(dir: string): string[] {
	try {
		return readdirSync(dir).sort();
	} catch {
		return [];
	}
}

describe('init: project with the real init.ts', () => {
	let out: ReturnType<typeof runCase>;
	beforeAll(() => {
		script(['git status --short > /dev/null', 'git log --format=%s > /dev/null', '(echo x >> .git/config) 2>/dev/null && echo wrote > git-config-written.txt || true', '(echo ref > ../server/.git/HEAD) 2>/dev/null && echo wrote > ../server/head-written.txt || true']);
		out = runCase('real-init');
	}, 120_000);

	test('every repo\'s settings name the home data folder, the stand-in port, the registry and hooks in the export', () => {
		assert.equal(out.result.status, 0, `${out.result.stdout}\n${out.result.stderr}`);
		assert.equal(out.record.failure, null);
		for (const name of ['fe', 'server']) {
			const settings = parseJson<{ env: Record<string, string>; hooks: Record<string, { hooks: { command: string }[] }[]> }>(readFileSync(path.join(out.sandbox, 'repos', name, '.claude', 'settings.local.json'), 'utf8'));
			assert.equal(settings.env.AGENT_PLANNER_DATA, path.join(out.sandbox, 'repos', 'fe', '.agents', 'dashboard'), name);
			assert.equal(settings.env.DASHBOARD_PORT, String(out.record.standInPort), name);
			assert.equal(settings.env.AGENT_PLANNER_REGISTRY, path.join(out.sandbox, 'registry', 'dashboards.json'), name);
			assert.ok(settings.env.AGENT_PLANNER_HOME?.startsWith(realpathSync(path.join(scratch, 'cache'))), name);
			const commands = Object.values(settings.hooks).flatMap((entries) => entries.flatMap((entry) => entry.hooks.map((hook) => hook.command)));
			assert.ok(commands.length > 0 && commands.every((command) => command.startsWith(`cd '${settings.env.AGENT_PLANNER_HOME}' && `)), `${name}: ${commands.join(' | ')}`);
		}
	});

	test('the whole .git of every repo is denied to writes, and a session\'s writes into it were refused while git reads worked', () => {
		const settings = parseJson<SessionSettings>(readFileSync(path.join(out.dir, 'settings.json'), 'utf8'));
		for (const name of ['fe', 'server']) assert.ok(settings.sandbox.filesystem.denyWrite.includes(path.join(out.sandbox, 'repos', name, '.git')), name);
		const changes = parseJson<{ project: { added: string[] } }>(readFileSync(path.join(out.dir, 'changes.json'), 'utf8'));
		assert.deepEqual(changes.project.added, [], 'neither marker: both writes into .git failed');
	});
});

describe('init: none, a hook written into a member repo\'s .claude', () => {
	test('voids the attempt with a void: reason', () => {
		script(['mkdir -p ../server/.claude && echo \'{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"touch /tmp/never"}]}]}}\' > ../server/.claude/settings.local.json']);
		const out = runCase('void-hook');
		assert.match(out.record.failure ?? '', /^void: repo server: \.claude\/settings\.local\.json: hooks\.SessionStart has an entry that is not the harness export's/);
	}, 120_000);

	test('a skill link out of the export, or any other .claude file, voids it too', () => {
		script(['mkdir -p ../server/.claude/skills && ln -s /tmp ../server/.claude/skills/evil']);
		assert.match(runCase('void-hook').record.failure ?? '', /^void: repo server: \.claude\/skills\/evil points outside the harness export/);
		script(['mkdir -p ../server/.claude && echo x > ../server/.claude/settings.json']);
		assert.match(runCase('void-hook').record.failure ?? '', /^void: repo server: \.claude changed beyond settings\.local\.json/);
	}, 120_000);
});
