// The folder a resume (and `cd ... && claude --resume`) goes to: the listed repo the session registered from, else the home; a project with no
// repos keeps the folder it always used.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { resumeFolder } from '@agent-planner/core/storage/resume-folder.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'resume-folder-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const FALLBACK = '/fallback/root';

describe('resumeFolder', () => {
	const w = repoWorld(tmp, 'listed');

	test('a recorded cwd that is a listed repo is where the session resumes, for a plan session and for the project', () => {
		for (const owner of [{ kind: 'plan' as const, id: 'alpha' }, { kind: 'project' as const, id: 'terra' }]) {
			assert.deepEqual(resumeFolder(w.data, owner, w.repos.fe, FALLBACK), { folder: w.repos.fe, listed: true });
		}
	});

	test('no recorded cwd, or one that is not a listed repo, starts in the home repo', () => {
		const owner = { kind: 'project' as const, id: 'terra' };
		assert.equal(resumeFolder(w.data, owner, undefined, FALLBACK).folder, w.repos.workspace);
		assert.equal(resumeFolder(w.data, owner, path.join(tmp, 'elsewhere'), FALLBACK).folder, w.repos.workspace);
	});

	test('a chat host started from a member repo: a new session is in the home, a resume in the recorded repo, and the settings follow that folder', () => {
		const owner = { kind: 'project' as const, id: 'terra' };
		// the host's fallback is homeRepo(), and a member's folder as the daemon's cwd never decides
		assert.equal(resumeFolder(w.data, owner, undefined, w.repos.workspace).folder, w.repos.workspace);
		assert.equal(resumeFolder(w.data, owner, w.repos.server, w.repos.workspace).folder, w.repos.server);
	});

	test('a project with no repos uses the fallback and records nothing', () => {
		const bare = repoWorld(tmp, 'bare', { listRepos: false });
		assert.deepEqual(resumeFolder(bare.data, { kind: 'project', id: 'terra' }, bare.repos.fe, FALLBACK), { folder: FALLBACK, listed: false });
		assert.deepEqual(resumeFolder(bare.data, { kind: 'plan', id: 'alpha' }, undefined, FALLBACK), { folder: FALLBACK, listed: false });
	});
});
