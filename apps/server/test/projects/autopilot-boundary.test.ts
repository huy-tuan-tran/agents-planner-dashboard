// Nothing but the server turns autopilot on: no CLI setter, no hook, no core helper writes the switch file. The only code outside apps/server that
// touches it is `recordTake` in packages/core/src/storage/autopilot-switch.ts, which appends to `takes` of a switch that is already on, and the
// summary writer (integrations/autopilot-summary-write.ts), which only marks takes `summarized` (specs/core/routes-and-security.md, "Security notes").
// A source scan, like test/core/workspace-boundaries.test.ts.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const SWITCH_FILE = 'packages/core/src/storage/autopilot-switch.ts';
const SUMMARY_WRITER = 'packages/core/src/integrations/autopilot-summary-write.ts';
const SOURCE_FOLDERS = ['apps/cli', 'apps/hooks', 'packages/core/src'];

function sourceFiles(dir: string): string[] {
	return readdirSync(path.join(repoRoot, dir), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && /\.(ts|mjs|js)$/.test(entry.name) && !entry.parentPath.includes('node_modules') && !entry.parentPath.includes(`${path.sep}test`))
		.map((entry) => path.relative(repoRoot, path.join(entry.parentPath, entry.name)));
}

test('no CLI, hook or core module but the switch file itself knows the switch file path', () => {
	for (const folder of SOURCE_FOLDERS) {
		for (const file of sourceFiles(folder)) {
			if (file === SWITCH_FILE) continue;
			const text = readFileSync(path.join(repoRoot, file), 'utf8');
			assert.ok(!text.includes('autopilotSwitchPath'), `${file} names the switch file's path: only the server writes it, through recordTake's file`);
		}
	}
});

test('the switch file writes in one place, recordTake, and exports no setter', () => {
	const text = readFileSync(path.join(repoRoot, SWITCH_FILE), 'utf8');
	assert.equal(text.match(/writeFileAtomic\(/g)?.length, 1, 'one write: the take append');
	assert.ok(text.indexOf('writeFileAtomic(') > text.indexOf('export function recordTake'), 'the write is inside recordTake');
	const exported = [...text.matchAll(/^export (?:function|const|async function) (\w+)/gm)].map((match) => match[1]);
	assert.deepEqual(
		exported.filter((name) => /^(set|turn|write|enable|switch|toggle)/i.test(name ?? '')),
		[],
		'no exported function that sets the switch',
	);
});

test('no CLI or hook turns it on or extends it: none names the server routes (/api/autopilot, /api/autopilot/extend) or the turn-on and extend trace events', () => {
	for (const folder of ['apps/cli', 'apps/hooks']) {
		for (const file of sourceFiles(folder)) {
			const text = readFileSync(path.join(repoRoot, file), 'utf8');
			assert.ok(!text.includes('/api/autopilot'), `${file} calls the autopilot route`);
			assert.ok(!text.includes("'autopilot.on'") && !text.includes('"autopilot.on"'), `${file} writes the turn-on event`);
			assert.ok(!text.includes("'autopilot.extend'") && !text.includes('"autopilot.extend"'), `${file} writes the extend event`);
		}
	}
});

test('the one other writer, the summary writer, rewrites only `takes`: it keeps the rest of the file as read and names no switch setter', () => {
	const text = readFileSync(path.join(repoRoot, SUMMARY_WRITER), 'utf8');
	assert.equal(text.match(/writeFileAtomic\(/g)?.length, 1, 'one write');
	assert.ok(text.includes('{ ...current.raw, takes }'), 'the write keeps every field of the file but takes');
	assert.ok(!/\b(on|since|nonce)\s*:/.test(text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), 'it assigns no on, since or nonce');
	assert.ok(text.includes('withAutopilotLock'), 'it writes under the project lock');
});

test('no other file writes into the autopilot state folder', () => {
	for (const folder of [...SOURCE_FOLDERS, 'apps/server/src']) {
		for (const file of sourceFiles(folder)) {
			if (file === SWITCH_FILE || file === SUMMARY_WRITER || file.startsWith('apps/server/')) continue;
			const text = readFileSync(path.join(repoRoot, file), 'utf8');
			assert.ok(!/'autopilot',\s*`?\$\{/.test(text) && !text.includes("'autopilot', `"), `${file} builds a path into autopilot/`);
		}
	}
});

test('the reader (the one core module that knows the extend event) only reads it: no function of the switch file writes an autopilot.extend', () => {
	const text = readFileSync(path.join(repoRoot, SWITCH_FILE), 'utf8');
	assert.ok(!text.includes('appendTraceEvent'), 'the switch file module writes no trace event');
	for (const folder of ['apps/cli', 'apps/hooks', 'packages/core/src']) {
		for (const file of sourceFiles(folder)) {
			if (file === SWITCH_FILE) continue;
			assert.ok(!/autopilot\.extend/.test(readFileSync(path.join(repoRoot, file), 'utf8').replace(/\/\/.*$/gm, '')), `${file} names the extend event: only the server writes it`);
		}
	}
});

test('the extend route is the guarded click: a json-body POST of the autopilot add-on, listed as a network write', () => {
	const table = readFileSync(path.join(repoRoot, 'apps/server/src/route-table.ts'), 'utf8');
	assert.match(table, /method: 'POST', match: 'exact', path: '\/api\/autopilot\/extend', guard: 'json-body', owner: 'autopilot'/);
	const gate = readFileSync(path.join(repoRoot, 'apps/server/src/addons/network-view/gate.ts'), 'utf8');
	assert.ok(gate.includes("write('/api/autopilot/extend')"));
});
