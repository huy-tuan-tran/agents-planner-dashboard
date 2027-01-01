// What the plan header says when the server does not know the plan (apps/web/ui/header/header-view.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { HEADER_BEFORE_SNAPSHOT, missingPlanView } from '../../ui/header/header-view.ts';

test('an unknown plan names itself and points back to the list of plans', () => {
	assert.deepEqual(missingPlanView('no-such-plan'), { phase: 'no-such-plan', headline: 'This plan does not exist', sub: 'Pick one from the list of plans.' });
	assert.notEqual(missingPlanView('x').headline, HEADER_BEFORE_SNAPSHOT.headline, 'it replaces the "connecting" text');
});
