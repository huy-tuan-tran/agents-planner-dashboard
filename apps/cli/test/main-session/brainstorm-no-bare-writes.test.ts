// The rule of the Brainstorm workspace command: no unsandboxed write ever touches a path inside the workspace. The wrapper runs outside every sandbox, and the session can plant a
// symlink in the workspace between a check and a write, so each write the wrapper makes in the workspace (a folder, a copy, a removal, the clone) is a process run under the write
// profile (`sandboxedFs`, `runSandboxed`). The only direct writes left are in the wrapper's own runtime folder (a parameter file, a server record, a log, the profile files), which the
// session cannot write. This reads the sources: a new direct write must name one of those paths or this test fails.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';

const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'brainstorm-workspace');
const WRITES = /\b(mkdirSync|writeFileSync|appendFileSync|rmSync|unlinkSync|symlinkSync|renameSync|cpSync|copyFileSync|chmodSync|openSync|writeServerRecord)\(|spawnSync\('\/usr\/bin\/git', \['(clone|init|config|remote|checkout|commit|worktree)'|spawnSync\('\/bin\/(cp|rm|mkdir|mv)'/;
/** A direct write is fine only when it names a path of the wrapper's runtime folder. */
const RUNTIME_PATH = /world\.runtime|\bparams\b|paramsFile|\bprofile\b|logFile|logFd|serverRecordFile|serversFolder|\bfile\b/;

test('every direct write in the wrapper names its runtime folder; everything in the workspace goes through the sandbox profile', () => {
	for (const name of ['commands.ts', 'sandboxed.ts', 'world.ts']) {
		const lines = readFileSync(path.join(folder, name), 'utf8').split('\n');
		lines.forEach((line, at) => {
			if (line.trim().startsWith('//') || line.trim().startsWith('*') || line.includes('import ')) return;
			if (WRITES.test(line)) assert.match(line, RUNTIME_PATH, `${name}:${at + 1} writes directly: ${line.trim().slice(0, 140)}`);
		});
	}
	const commands = readFileSync(path.join(folder, 'commands.ts'), 'utf8');
	assert.doesNotMatch(commands, /spawnSync\('\/usr\/bin\/git', \['clone'/, 'the clone runs under the profile');
	assert.match(commands, /argv: \['\/usr\/bin\/env', 'git', 'clone'/);
	assert.match(commands, /sandboxedFs\(world, '\/bin\/rm', \['-rf', \.\.\.entries\]\)/);
});
