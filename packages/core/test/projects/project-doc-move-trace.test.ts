// traceDocMoves must not recreate a plan folder that is gone: `projects.ts adopt` deletes the umbrella plan before it reports the docs it moved,
// and the trace line made the folder again (plans/impl/trace.jsonl), so the umbrella looked undeleted (regression of the data lifecycle commits' mkdir in appendLogLine).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { traceDocMoves } from '@agent-planner/core/integrations/project-manage.ts';
import { extraPlanDir } from '@agent-planner/core/storage/plans.ts';

describe('traceDocMoves', () => {
	test('a plan folder that no longer exists gets no trace line and is not recreated', () => {
		const base = mkdtempSync(path.join(tmpdir(), 'doc-move-trace-'));
		const lines = traceDocMoves(base, { session: 's', trace: 'tr_x', actor: 'agent' }, [
			{ plan: 'gone', fromProject: '', toProject: '', fromDir: '', toDir: '', moves: [{ name: 'a.md', toName: 'a.md', archived: false }] },
		] as never);
		assert.equal(lines.length, 1);
		assert.ok(!existsSync(extraPlanDir(base, 'gone')));
	});
});
