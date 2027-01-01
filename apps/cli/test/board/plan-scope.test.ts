// The glob and cross-plan helpers behind plan.ts selectors (apps/cli/src/plan-scope.ts). The CLI itself runs in e2e/board/plan-scope.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { crossCycles, expandSelector, globToRegExp, isGlob, parseRef } from '../../src/plan-scope.ts';
import type { Workspace } from '../../src/plan-scope.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';

const task = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, wave: null, phase: 'Phase 5', title: `Task ${id}`, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'pending', outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-01-01T00:00:00.000Z', ...extra });

describe('glob helpers', () => {
	test('* and ? only, whole id, case sensitive, everything else literal', () => {
		const star = globToRegExp('5-*');
		assert.ok(star.test('5-1') && star.test('5-13') && star.test('5-'));
		assert.ok(!star.test('15-1'), 'matched against the WHOLE id');
		assert.ok(!globToRegExp('3-c*').test('3-C1'), 'case sensitive');
		assert.ok(globToRegExp('5-?').test('5-1') && !globToRegExp('5-?').test('5-13'));
		assert.ok(globToRegExp('a.b').test('a.b') && !globToRegExp('a.b').test('aXb'), 'a dot is a dot, not a regex wildcard');
		assert.ok(globToRegExp('(x)+').test('(x)+'));
		assert.ok(isGlob('5-*') && isGlob('a?') && !isGlob('5-1'));
		assert.deepEqual([parseRef('tera:5-9'), parseRef('5-9'), parseRef('wildcard:smoke')], [{ plan: 'tera', id: '5-9' }, { plan: null, id: '5-9' }, { plan: 'wildcard', id: 'smoke' }]);
	});

	test('a selector only sees its own plan unless qualified; *:x sees every plan and the wildcard tasks', () => {
		const workspace: Workspace = { plans: new Map([['alpha', { tasks: [task('5-1'), task('5-2'), task('smoke-a')] }], ['beta', { tasks: [task('5-1'), task('smoke-b')] }]]), wildcards: { tasks: [task('smoke-w', { scope: 'wildcard', applies_to: ['*'] })] } };
		const ids = (selector: string, active = 'alpha') => expandSelector(selector, workspace, active).map((match) => `${match.plan}:${match.id}`);
		assert.deepEqual(ids('5-*'), ['alpha:5-1', 'alpha:5-2']);
		assert.deepEqual(ids('beta:5-*'), ['beta:5-1']);
		assert.deepEqual(ids('wildcard:smoke-*'), ['wildcard:smoke-w']);
		assert.deepEqual(ids('*:smoke-*').sort(), ['alpha:smoke-a', 'beta:smoke-b', 'wildcard:smoke-w']);
		assert.deepEqual(ids('nope-*'), []);
	});

	test('cross-plan cycles are found through wildcard tasks', () => {
		const workspace: Workspace = { plans: new Map([['alpha', { tasks: [task('a1', { depends_on: ['wildcard:w'] })] }]]), wildcards: { tasks: [task('w', { scope: 'wildcard', depends_on: ['alpha:a1'] })] } };
		assert.match(crossCycles(workspace).join('\n'), /dependency cycle across plans/);
	});
});
