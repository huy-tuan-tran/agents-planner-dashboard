// The Brainstorm workspace's size cap: nothing is cloned, run or served once the workspace holds more than its cap, and a clone that would not fit is refused before it starts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { requireRoom, Refusal, type World } from '../../src/brainstorm-workspace/world.ts';

const base = mkdtempSync(path.join(tmpdir(), 'brainstorm-room-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const workspace = path.join(base, 'temp');
mkdirSync(workspace, { recursive: true });
writeFileSync(path.join(workspace, 'big.bin'), Buffer.alloc(3 * 1024 * 1024));
const world: World = { projectId: 'p', base, root: base, workspace, runtime: path.join(base, 'runtime'), session: 's' };

test('room is counted from what the workspace holds, plus what a clone would add, against the cap', () => {
	assert.ok(requireRoom(world, 0, 10 * 1024 * 1024) >= 3 * 1024 * 1024);
	assert.throws(() => requireRoom(world, 0, 2 * 1024 * 1024), (error) => error instanceof Refusal && /over its 2 MB cap/.test(error.message));
	assert.throws(() => requireRoom(world, 8 * 1024 * 1024, 10 * 1024 * 1024), (error) => error instanceof Refusal && /needs about 8 MB more/.test(error.message));
});
