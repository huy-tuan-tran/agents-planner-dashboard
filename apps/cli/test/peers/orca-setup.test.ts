// The orca.yaml edit init.ts --orca-setup --write makes (apps/cli/src/orca-setup.ts): the block goes in only where its place is certain, once,
// and never into a setup script someone already wrote.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { ORCA_SETUP_BLOCK, ORCA_SETUP_LINE, addOrcaSetup } from '../../src/orca-setup.ts';

test('the block holds no absolute path and skips with one line without AGENT_PLANNER_HOME', () => {
	assert.ok(ORCA_SETUP_BLOCK.startsWith('scripts:\n  setup: |\n    if [ -n "$AGENT_PLANNER_HOME" ]'));
	assert.match(ORCA_SETUP_LINE, /bun "\$AGENT_PLANNER_HOME\/apps\/cli\/worktree-setup\.ts"; else echo "agent-planner: AGENT_PLANNER_HOME not set, links skipped"; fi$/);
	assert.doesNotMatch(ORCA_SETUP_BLOCK, /\/Users\/|\/home\//);
});

test('a missing or empty file gets the block; a file without scripts gets it appended', () => {
	assert.deepEqual(addOrcaSetup(null), { outcome: 'added', text: ORCA_SETUP_BLOCK });
	assert.deepEqual(addOrcaSetup('\n'), { outcome: 'added', text: ORCA_SETUP_BLOCK });
	assert.deepEqual(addOrcaSetup('name: app\nagents:\n  default: claude'), { outcome: 'added', text: `name: app\nagents:\n  default: claude\n${ORCA_SETUP_BLOCK}` });
});

test('a scripts mapping without setup gets setup first, at its children\'s indent', () => {
	assert.deepEqual(addOrcaSetup('scripts:\n    archive: echo bye\nother: 1\n'), { outcome: 'added', text: `scripts:\n    setup: |\n        ${ORCA_SETUP_LINE}\n    archive: echo bye\nother: 1\n` });
});

test('it runs the setup already: unchanged; another setup script or an odd scripts value: refused', () => {
	assert.deepEqual(addOrcaSetup(ORCA_SETUP_BLOCK), { outcome: 'unchanged' });
	assert.equal(addOrcaSetup('scripts:\n  setup: |\n    make dev\n').outcome, 'refused');
	assert.equal(addOrcaSetup('scripts: ./setup.sh\n').outcome, 'refused');
});
