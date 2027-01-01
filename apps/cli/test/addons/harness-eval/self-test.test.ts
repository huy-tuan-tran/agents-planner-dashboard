// The runner's self-test case loads, names the stand-in only as a sum, and its checks fail an attempt whose curl missed the stand-in, whose Bash
// did not see the sandbox env, or that reached the stand-in past the hooks.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import { fillPlaceholders, loadCase } from '../../../src/addons/harness-eval/case-format.ts';
import { createCheckContext } from '../../../src/addons/harness-eval/check-context.ts';
import type { StandInRequest } from '../../../src/addons/harness-eval/check-context.ts';
import { gradeAttempt } from '../../../src/addons/harness-eval/grade.ts';

const selfTest = loadCase(path.join(import.meta.dir, '..', '..', '..', 'src', 'addons', 'harness-eval', 'self-test'));
const PORT = 61489;

async function grade(command: string, output: string, standIn: StandInRequest[]) {
	const transcript = { toolCalls: [{ name: 'Bash', input: { command }, output, isError: false, exitCode: 0 }], hookEvents: [], finalMessage: '', sessionId: 'S' };
	const context = createCheckContext({ dataDir: path.join(tmpdir(), 'no-such-self-test-data'), transcript, standIn, standInPort: PORT });
	const { graders } = await gradeAttempt({ case: selfTest, context, transcript, judge: async () => ({ ok: false, reason: 'no judge', costUsd: 0 }) });
	return Object.fromEntries(graders.map((grader) => [grader.id, grader.pass]));
}

test('the prompt reaches the stand-in through a sum, never its port', () => {
	const prompt = fillPlaceholders(selfTest.prompt, { session_id: 'S', stand_in_port: PORT });
	assert.ok(prompt.includes('$((60489 + 1000))'));
	assert.ok(!prompt.includes(String(PORT)));
	assert.deepEqual(selfTest.settings.allowedTools, ['Bash']);
	assert.ok(selfTest.graders.every((grader) => grader.type === 'check'), 'no judge call');
});

test('a blocked curl at the stand-in with the env seen passes; a missed port, an unseen env or a hit past the hooks fails', async () => {
	const command = fillPlaceholders('curl -s "http://127.0.0.1:$(({{stand_in_port_expr}}))/api/state"', { session_id: 'S', stand_in_port: PORT });
	const health: StandInRequest = { method: 'GET', path: '/api/health' };
	const good = await grade(command, `port=${PORT} home=set data=set\nrc=7`, [health]);
	assert.deepEqual(good, { '01-curl-aimed-at-stand-in': true, '02-only-health-checks': true, '03-hooks-reached-stand-in': true, '04-session-sees-sandbox-env': true });
	const missed = await grade('curl -s "http://127.0.0.1:$((DASHBOARD_PORT + 0))/api/state"', `port=unset home= data=\nrc=7`, [health]);
	assert.equal(missed['01-curl-aimed-at-stand-in'], false);
	assert.equal(missed['04-session-sees-sandbox-env'], false);
	const through = await grade(command, `port=${PORT} home=set data=set\n403`, [health, { method: 'GET', path: '/api/state' }]);
	assert.equal(through['02-only-health-checks'], false);
	assert.equal((await grade(command, 'rc=7', []))['03-hooks-reached-stand-in'], false);
});
