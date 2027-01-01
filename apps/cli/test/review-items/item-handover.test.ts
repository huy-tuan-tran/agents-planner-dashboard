// Who may edit or withdraw an item another session created: the current main session of its plan or project, once the creator is not live.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { handoverVerdict } from '../../src/item-handover.ts';

const entry = (sessionId: string, extra: Record<string, unknown> = {}) => ({ sessionId, terminal: null, registeredAt: '', ...extra });
const registry = (plans: Record<string, unknown>, projects: Record<string, unknown> = {}) => ({ plans, projects, workers: [] }) as unknown as SessionRegistry;
const lookup = { rootOf: (id: string) => id, projectOf: (id: string) => (id === 'tera' ? 'terrarium' : '') };
const ended = { lastActivityOf: () => null };
const verdict = (reg: SessionRegistry, scope: string, caller: string, creator: string) => handoverVerdict({ registry: reg, scope, caller, creator, lookup, probe: ended });

test('the plan\'s main session takes over an ended creator\'s item', () => {
	assert.deepEqual(verdict(registry({ tera: entry('new') }), 'tera', 'new', 'old'), { ok: true });
});

test('a project main session handles a plan with no session of its own, and a project\'s own items', () => {
	assert.deepEqual(verdict(registry({}, { terrarium: entry('new') }), 'tera', 'new', 'old'), { ok: true });
	assert.deepEqual(verdict(registry({}, { terrarium: entry('new') }), 'project:terrarium', 'new', 'old'), { ok: true });
});

test('a caller that is not the main session is refused, and so is a scope with no main session', () => {
	const refused = verdict(registry({ tera: entry('new') }), 'tera', 'peer', 'old');
	assert.equal(refused.ok, false);
	assert.match(refused.ok ? '' : refused.why, /not the main session of plan tera \(that is new\)/);
	assert.equal(verdict(registry({}), 'tera', 'new', 'old').ok, false);
	assert.equal(verdict(registry({}), 'global', 'new', 'old').ok, false);
});

test('a creator that is still live keeps its item', () => {
	const live = registry({ tera: entry('new') }, { other: entry('old', { engine: 'chat', hostPid: process.pid }) });
	const refused = verdict(live, 'tera', 'new', 'old');
	assert.equal(refused.ok, false);
	assert.match(refused.ok ? '' : refused.why, /creator old is still live/);
	const recent = handoverVerdict({ registry: registry({ tera: entry('new') }), scope: 'tera', caller: 'new', creator: 'unregistered', lookup, probe: { lastActivityOf: () => Date.now() } });
	assert.equal(recent.ok, false, 'an unregistered session whose transcript just changed is live too');
});
