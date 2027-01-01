// The chat-visuals add-on's routes (specs/addons/chat-visuals.md): the chat's images and its scripted frames' pages answer while the add-on is
// on, and with it off the route table skips them and names them as an off add-on's (offAddonRouteAt), so the router answers its plain 404 by
// any method. What the routes answer is e2e/main-session/chat-visual.test.ts and chat-images.test.ts.
import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { DASHBOARD_ROUTES, offAddonRouteAt, readRouteFor } from '../../../src/route-table.ts';

const VISUAL_URLS = ['/api/chat-images/my-plan/load.png', '/chat-visual/my-plan/chart.html', '/chat-visual/mermaid'];
const read = (pathname: string) => readRouteFor(DASHBOARD_ROUTES, new URL(pathname, 'http://127.0.0.1:4173'));

afterEach(() => overrideAddonForTests('chat-visuals', null));

test('with chat visuals on, its image and frame URLs reach its routes', () => {
	for (const pathname of VISUAL_URLS) {
		assert.equal(read(pathname)?.entry.owner, 'chat-visuals', pathname);
		assert.equal(offAddonRouteAt(DASHBOARD_ROUTES, pathname), false, pathname);
	}
});

test('with chat visuals off, its URLs match no route and read as an off add-on\'s (the router\'s 404), and the core routes still answer', () => {
	overrideAddonForTests('chat-visuals', false);
	for (const pathname of VISUAL_URLS) {
		assert.equal(read(pathname), undefined, pathname);
		assert.equal(offAddonRouteAt(DASHBOARD_ROUTES, pathname), true, pathname);
	}
	assert.equal(read('/api/state')?.entry.owner, 'core');
	assert.equal(read('/api/ask')?.entry.owner, 'chat-engine', 'chat visuals off leaves the chat engine on');
});
