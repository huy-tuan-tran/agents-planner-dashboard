// The hooks' gateway for the "all done" card: it writes nothing while the autopilot add-on is off, and the card once it is on.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { autopilotSwitchPath } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { AutopilotSwitchFile } from '@agent-planner/core/storage/autopilot-switch.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { writeAllDoneSummary } from '../../src/addons/installed.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-hook-all-done-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => overrideAddonForTests('autopilot', null));

test('the autopilot add-on off writes nothing; on, the all-done card is written', () => {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const stateDir = mkdtempSync(path.join(tmp, 'state-'));
	const caller = { session: 's', trace: 'tr_testtrace01' };
	createProject(base, { id: 'proj', title: 'Proj', ...caller });
	const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
	addPlans(base, 'proj', ['alpha'], caller);
	writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'plan.json'), JSON.stringify({ tasks: [{ id: '1', title: 'One', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }] }));
	assert.ok(dir);
	const file = autopilotSwitchPath(stateDir, 'proj');
	mkdirSync(path.dirname(file), { recursive: true });
	const content: AutopilotSwitchFile = { v: 1, on: true, since: '2026-12-01T09:00:00.000Z', nonce: 'a'.repeat(32), plan: 'alpha', takes: [] };
	writeFileSync(file, JSON.stringify(content));
	const options = { dataDir: base, stateDir, projectId: 'proj', repoRoot: tmp };
	overrideAddonForTests('autopilot', false);
	assert.equal(writeAllDoneSummary(options), null);
	overrideAddonForTests('autopilot', true);
	assert.equal(writeAllDoneSummary(options)?.title, 'Session summary: alpha (all done)');
});
