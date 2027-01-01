// The right sidebar's width (apps/web/ui/pages/sidebar-width.ts): its limits, the remembered choice and the value moved from the old key, the
// drag and the handle's keys.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { SIDEBAR_WIDTH_DEFAULT_PX, SIDEBAR_WIDTH_MIN_PX, clampSidebarWidth, draggedSidebarWidth, migratedSidebarWidth, sidebarWidthMax, steppedSidebarWidth, storedSidebarWidth } from '../../ui/pages/sidebar-width.ts';

test('the sidebar is 260px to min(720px, 45vw) wide, 380px until chosen', () => {
	assert.equal(SIDEBAR_WIDTH_DEFAULT_PX, 380);
	assert.equal(sidebarWidthMax(1440), 648);
	assert.equal(sidebarWidthMax(2560), 720, 'never past 720px');
	assert.equal(sidebarWidthMax(400), SIDEBAR_WIDTH_MIN_PX, 'a window too narrow for 45vw still allows the minimum');
	assert.equal(clampSidebarWidth(100, 1440), 260);
	assert.equal(clampSidebarWidth(900, 1440), 648);
	assert.equal(clampSidebarWidth(400.6, 1440), 401);
	assert.equal(storedSidebarWidth(null, 1440), SIDEBAR_WIDTH_DEFAULT_PX);
	assert.equal(storedSidebarWidth('not a number', 1440), SIDEBAR_WIDTH_DEFAULT_PX);
	assert.equal(storedSidebarWidth('500', 1440), 500);
	assert.equal(storedSidebarWidth('500', 1000), 450, 'a remembered width is held inside a smaller window');
	assert.equal(storedSidebarWidth('9999', 3000), 720);
});

test('a width remembered under the old chat key is kept; one under the new key wins', () => {
	assert.equal(migratedSidebarWidth(null, '420'), '420');
	assert.equal(migratedSidebarWidth('500', '420'), '500');
	assert.equal(migratedSidebarWidth(null, null), null);
});

test("dragging the sidebar's left handle left widens it, and the width stays inside its limits", () => {
	assert.equal(draggedSidebarWidth(340, 1000, 900, 1440), 440);
	assert.equal(draggedSidebarWidth(340, 1000, 1100, 1440), 260);
	assert.equal(draggedSidebarWidth(340, 1000, 0, 1440), 648);
});

test("the handle's keys: left widens, right narrows by 16px, Home and End jump to the limits, other keys do nothing", () => {
	assert.equal(steppedSidebarWidth(340, 'ArrowLeft', 1440), 356);
	assert.equal(steppedSidebarWidth(340, 'ArrowRight', 1440), 324);
	assert.equal(steppedSidebarWidth(262, 'ArrowRight', 1440), 260);
	assert.equal(steppedSidebarWidth(340, 'Home', 1440), 260);
	assert.equal(steppedSidebarWidth(340, 'End', 1440), 648);
	assert.equal(steppedSidebarWidth(340, 'Enter', 1440), null);
});
