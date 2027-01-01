// The PreToolUse guard that asks before a session edits a file of another listed project (apps/hooks/src/other-project-guard.ts, other-project-guard.ts).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';
import { askedFile, otherProjectAsk, readAsked, recordAsked } from '../../src/other-project-guard.ts';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'other-project-guard-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const entry = (name: string): DashboardEntry => {
	const projectRoot = path.join(root, name);
	const dataDir = path.join(projectRoot, '.agents', 'dashboard');
	mkdirSync(path.join(projectRoot, 'src'), { recursive: true });
	mkdirSync(path.join(dataDir, 'plans'), { recursive: true });
	return { name, projectRoot, dataDir, port: 4173, addedAt: '2026-12-09T00:00:00.000Z' };
};
const listRepos = (owner: DashboardEntry, project: string, repos: string[] | string) => {
	const dir = path.join(owner.dataDir, 'projects', project);
	mkdirSync(dir, { recursive: true });
	const body = typeof repos === 'string' ? repos : JSON.stringify({ title: project, repos: repos.map((folder, index) => ({ name: path.basename(folder), path: folder, ...(index === 0 ? { home: true } : {}) })) });
	writeFileSync(path.join(dir, 'project.json'), body);
};
const alpha = entry('alpha');
const beta = entry('beta');
const entries = [alpha, beta];
const open = 'bun "/home/apps/cli/dashboards.ts" open';
const ask = (filePath: string, asked: string[] = [], list: DashboardEntry[] = entries) => otherProjectAsk({ filePath, entries: list, ownDataDir: alpha.dataDir, asked, openCommand: open });

test('a file of another listed project is asked about once, then allowed', () => {
	const file = path.join(beta.projectRoot, 'src', 'plots.ts');
	const first = ask(file);
	assert.ok(first);
	assert.equal(first.project, 'beta');
	assert.match(first.reason, /is in project beta, not this session's project/);
	assert.ok(first.reason.includes(`! ${open} beta --run`));
	assert.match(first.reason, /confirm a one-off edit here/);
	assert.equal(ask(file, ['beta']), null);
});

test('a new file in another project is caught too; the own project and other places are never asked about', () => {
	assert.equal(ask(path.join(beta.projectRoot, 'src', 'deep', 'new.ts'))?.project, 'beta');
	assert.equal(ask(path.join(alpha.projectRoot, 'src', 'a.ts')), null);
	assert.equal(ask(path.join(root, 'elsewhere', 'x.ts')), null);
});

test('an empty list, or a path that is not absolute, allows', () => {
	assert.equal(ask(path.join(beta.projectRoot, 'src', 'x.ts'), [], []), null);
	assert.equal(ask('src/x.ts'), null);
});

test('the asked state is kept per session in the runtime folder, and an unreadable one reads as none', () => {
	const runtime = path.join(root, 'runtime');
	assert.deepEqual(readAsked(runtime, 's1'), []);
	recordAsked(runtime, 's1', 'beta');
	recordAsked(runtime, 's1', 'beta');
	assert.deepEqual(readAsked(runtime, 's1'), ['beta']);
	assert.deepEqual(readAsked(runtime, 's2'), []);
	const file = askedFile(runtime, 's1');
	assert.ok(file);
	writeFileSync(file, 'not json');
	assert.deepEqual(readAsked(runtime, 's1'), []);
	assert.equal(askedFile(runtime, '../x'), null, 'an unsafe session id has no file');
});

test('every repo of a listed dashboard project is held once; own dashboard extra repos stay free; a malformed project.json fails open', () => {
	const betaExtra = path.join(root, 'beta-fe');
	const alphaExtra = path.join(root, 'alpha-fe');
	const brokenExtra = path.join(root, 'gamma-fe');
	const gamma = entry('gamma');
	mkdirSync(path.join(betaExtra, 'src'), { recursive: true });
	mkdirSync(path.join(alphaExtra, 'src'), { recursive: true });
	listRepos(beta, 'proj', [beta.projectRoot, betaExtra]);
	listRepos(alpha, 'proj', [alpha.projectRoot, alphaExtra]);
	listRepos(gamma, 'proj', '{not json');
	const list = [alpha, beta, gamma];
	const file = path.join(betaExtra, 'src', 'a.ts');
	assert.equal(ask(file, [], list)?.project, 'beta');
	assert.equal(ask(file, ['beta'], list), null, 'asked once');
	assert.equal(ask(path.join(betaExtra, '.claude', 'worktrees', 'w1', 'a.ts'), [], list)?.project, 'beta', 'a worktree of the repo counts as it');
	assert.equal(ask(path.join(alphaExtra, 'src', 'a.ts'), [], list), null, 'own project repo is free');
	assert.equal(ask(path.join(brokenExtra, 'a.ts'), [], list), null, 'malformed project.json fails open');
	assert.equal(ask(path.join(gamma.projectRoot, 'src', 'a.ts'), [], list)?.project, 'gamma', 'the home still holds');
	// a repo both dashboards list is the own dashboard's: free
	listRepos(beta, 'shared', [beta.projectRoot, alphaExtra]);
	assert.equal(ask(path.join(alphaExtra, 'src', 'a.ts'), [], list), null);
});
