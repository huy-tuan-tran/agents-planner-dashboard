// A harness-eval case that lays out several repos (schema 1.3): what loads and what is refused, the sandbox layout (repos copied and git-initialised,
// the scaffold's folder, the init.ts argv and the assertions after it), the changes list over several repos, the protected config of every repo, and
// the session's argv and environment. init.ts project mode is a fake script in a fake export folder: the real one is built apart (init-project.ts).
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { protectedFolders, setProtectedConfigWritable } from '../../../src/addons/harness-eval/attempt.ts';
import { CaseLoadError, fillPlaceholders, loadCase } from '../../../src/addons/harness-eval/case-format.ts';
import { createCheckContext } from '../../../src/addons/harness-eval/check-context.ts';
import { changesRoot, collectAttempt, removeSandbox, sandboxSnapshot, treeChanges } from '../../../src/addons/harness-eval/collect.ts';
import { SandboxError, buildSandbox, createSandbox, initProjectArgv, isSandboxWorkingFolder, repoFolders } from '../../../src/addons/harness-eval/sandbox.ts';
import { sessionArgv, sessionEnv, sessionSettings } from '../../../src/addons/harness-eval/session.ts';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'he-repos-')));
const sandboxes: string[] = [];
afterAll(() => {
	for (const root of sandboxes) {
		try {
			setProtectedConfigWritable(protectedFolders(createdSandbox.get(root) as ReturnType<typeof createSandbox>), true);
		} catch {
			// already writable
		}
		removeSandbox(root);
	}
	rmSync(scratch, { recursive: true, force: true });
});
const createdSandbox = new Map<string, ReturnType<typeof createSandbox>>();

function write(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

const YAML_REPOS = 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n    server: { files: files/server }\n  cwd: fe\n  init: project\n  project: shop\n';

function makeCase(name: string, yaml: string, schema = '1.3', extra: Record<string, string> = {}): string {
	const dir = path.join(scratch, 'cases', name);
	write(path.join(dir, 'case.yaml'), `schema_version: "${schema}"\nname: ${name}\nexpected_outcome: |\n  It works.\n${yaml}`);
	write(path.join(dir, 'prompt.md'), 'Work in {{repos_dir}}/fe\n');
	write(path.join(dir, 'files', 'fe', 'README.md'), '# fe\n');
	write(path.join(dir, 'files', 'fe', 'src', 'app.ts'), 'export {};\n');
	write(path.join(dir, 'files', 'server', 'README.md'), '# server\n');
	for (const [file, text] of Object.entries(extra)) write(path.join(dir, file), text);
	return dir;
}

describe('the 1.3 case schema', () => {
	test('a valid case loads with its repos, cwd, init and project', () => {
		const loaded = loadCase(makeCase('valid', YAML_REPOS));
		assert.deepEqual(loaded.layout, { repos: [{ name: 'fe', home: true, files: 'files/fe' }, { name: 'server', home: false, files: 'files/server' }], cwd: 'fe', init: 'project', project: 'shop' });
	});

	test('cwd defaults to the home repo and init to project; launcher and init: none load', () => {
		const defaults = loadCase(makeCase('defaults', 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n  project: shop\n'));
		assert.equal(defaults.layout?.cwd, 'fe');
		assert.equal(defaults.layout?.init, 'project');
		const none = loadCase(makeCase('launcher', 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n    server: { files: files/server }\n  cwd: launcher\n  init: none\n'));
		assert.deepEqual([none.layout?.cwd, none.layout?.init, none.layout?.project], ['launcher', 'none', null]);
	});

	test('a 1.2 case still loads, with no layout; a 1.3 case without repos has none either', () => {
		assert.equal(loadCase(makeCase('old', 'context:\n  env:\n    FAKE_X: y\n', '1.2', { 'prompt.md': 'Plain.\n' })).layout, null);
		assert.equal(loadCase(makeCase('plain13', '', '1.3', { 'prompt.md': 'Plain.\n' })).layout, null);
	});

	const refused: [string, string, RegExp][] = [
		['repos on a 1.2 case', 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n', /needs schema_version "1.3"/],
		['cwd without repos', 'context:\n  cwd: fe\n', /context.cwd needs context.repos/],
		['an empty repos map', 'context:\n  repos: {}\n', /at least one repo/],
		['a bad repo name', 'context:\n  repos:\n    Front End: { home: true, files: files/fe }\n  project: shop\n', /must match/],
		['the reserved name launcher', 'context:\n  repos:\n    launcher: { home: true, files: files/fe }\n  project: shop\n', /reserved/],
		['an unknown repo field', 'context:\n  repos:\n    fe: { home: true, files: files/fe, remote: x }\n  project: shop\n', /unknown field "remote"/],
		['a non-boolean home', 'context:\n  repos:\n    fe: { home: yes-please, files: files/fe }\n  project: shop\n', /home must be true or false/],
		['no files', 'context:\n  repos:\n    fe: { home: true }\n  project: shop\n', /files must be a folder/],
		['files leaving the case', 'context:\n  repos:\n    fe: { home: true, files: ../outside }\n  project: shop\n', /leaves the case folder/],
		['files that is no folder', 'context:\n  repos:\n    fe: { home: true, files: files/nope }\n  project: shop\n', /is not a folder/],
		['no home repo', 'context:\n  repos:\n    fe: { files: files/fe }\n  project: shop\n', /exactly one repo with home: true.*found 0/],
		['two home repos', 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n    server: { home: true, files: files/server }\n  project: shop\n', /found 2/],
		['an unknown cwd', 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n  cwd: server\n  project: shop\n', /context.cwd must be a repo name/],
		['an unknown init', 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n  init: maybe\n  project: shop\n', /context.init must be project or none/],
		['a bad project id', 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n  project: "Not An Id"\n', /context.project must be a project id/],
		['init: project without a project id', 'context:\n  repos:\n    fe: { home: true, files: files/fe }\n', /needs context.project/],
	];
	for (const [what, yaml, message] of refused) {
		test(`refuses ${what}`, () => {
			const schema = what === 'repos on a 1.2 case' ? '1.2' : '1.3';
			assert.throws(() => loadCase(makeCase(`bad-${what.replace(/\W+/g, '-')}`, yaml, schema)), (err: unknown) => err instanceof CaseLoadError && err.message.includes('case.yaml') && message.test(err.message), what);
		});
	}

	test('{{repos_dir}} needs repos: a prompt or a grader using it in a case without them is refused; fillPlaceholders fills it', () => {
		const dir = makeCase('placeholder', 'context:\n  env:\n    FAKE_X: y\n', '1.3');
		assert.throws(() => loadCase(dir), (err: unknown) => err instanceof CaseLoadError && err.message.includes('prompt.md') && err.message.includes('{{repos_dir}}'));
		assert.equal(fillPlaceholders('cd {{repos_dir}}/fe', { session_id: 'S', repos_dir: '/tmp/x/repos' }), 'cd /tmp/x/repos/fe');
		assert.equal(fillPlaceholders('cd {{repos_dir}}/fe', { session_id: 'S' }), 'cd {{repos_dir}}/fe');
		const grader = makeCase('placeholder-grader', 'context:\n  env:\n    FAKE_X: y\n', '1.3', { 'graders/01.md': '---\ntype: llm\nfocus: final\n---\nIt looked in {{repos_dir}}.\n' });
		write(path.join(grader, 'prompt.md'), 'Plain.\n');
		assert.throws(() => loadCase(grader), (err: unknown) => err instanceof CaseLoadError && err.message.includes('01.md'));
	});
});

// A fake export folder: init.ts records its argv and writes every repo's settings the way project mode does (or one wrong thing, per a flag file).
function fakeExport(): string {
	const exportDir = path.join(scratch, `export-${sandboxes.length}-${Math.random().toString(16).slice(2)}`);
	mkdirSync(exportDir, { recursive: true });
	write(
		path.join(exportDir, 'apps', 'cli', 'init.ts'),
		`import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
const argv = process.argv.slice(2);
const exportDir = path.resolve(import.meta.dir, '..', '..');
writeFileSync(path.join(exportDir, 'init-argv.json'), JSON.stringify(argv));
const pairs = (flag) => argv.flatMap((arg, i) => (arg === flag ? [argv[i + 1].split('=')] : []));
const repos = [...pairs('--home'), ...pairs('--repo')];
const home = pairs('--home')[0];
const port = argv[argv.indexOf('--port') + 1];
const mode = existsSync(path.join(exportDir, 'wrong-data')) ? 'wrong-data' : existsSync(path.join(exportDir, 'wrong-port')) ? 'wrong-port' : existsSync(path.join(exportDir, 'wrong-hook')) ? 'wrong-hook' : 'ok';
for (const [name, dir] of repos) {
	mkdirSync(path.join(dir, '.claude'), { recursive: true });
	const data = mode === 'wrong-data' && name !== home[0] ? path.join(dir, '.agents', 'dashboard') : path.join(home[1], '.agents', 'dashboard');
	const hookRoot = mode === 'wrong-hook' && name !== home[0] ? '/somewhere/else' : exportDir;
	writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify({
		env: { AGENT_PLANNER_HOME: exportDir, AGENT_PLANNER_DATA: data, AGENT_PLANNER_REGISTRY: process.env.AGENT_PLANNER_REGISTRY, DASHBOARD_PORT: mode === 'wrong-port' ? '1' : port },
		hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'bun ' + hookRoot + '/apps/hooks/session-start.ts' }] }] },
	}));
}
`,
	);
	return exportDir;
}

const basics = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? tmpdir() };

function build(caseYaml: string, name: string, exportDir = fakeExport(), variant: 'current' | 'without-skill' = 'current') {
	const caseDir = makeCase(name, caseYaml, '1.3', {
		'place.sh': 'set -eu\nmkdir -p "$FIXTURE_REPOS_DIR/fe/.agents/dashboard/plans/p"\nprintf "owner: 00000000-0000-4000-8000-0000000000a1\\n" > "$FIXTURE_REPOS_DIR/fe/.agents/dashboard/plans/p/owner.txt"\n',
	});
	const evalCase = loadCase(caseDir);
	const withScaffold = { ...evalCase, scaffoldScript: 'place.sh' };
	const sandbox = createSandbox(evalCase.layout);
	sandboxes.push(sandbox.root);
	createdSandbox.set(sandbox.root, sandbox);
	buildSandbox({ sandbox, evalCase: withScaffold, exportDir, sessionId: '11111111-1111-4111-8111-111111111111', variant, standInPort: 61234, source: basics });
	return { sandbox, exportDir, evalCase: withScaffold };
}

describe('the sandbox of a 1.3 case', () => {
	test('lays each repo out under repos/, git-initialised with one commit, and the session works in the cwd repo', () => {
		const { sandbox } = build(YAML_REPOS, 'layout');
		assert.deepEqual(Object.keys(sandbox.repos?.paths ?? {}), ['fe', 'server']);
		assert.equal(sandbox.project, path.join(sandbox.root, 'repos', 'fe'));
		assert.equal(sandbox.dataDir, path.join(sandbox.root, 'repos', 'fe', '.agents', 'dashboard'));
		for (const folder of repoFolders(sandbox)) {
			const log = readFileSync(path.join(folder, '.git', 'logs', 'HEAD'), 'utf8').trim().split('\n');
			assert.equal(log.length, 1, `${folder}: one commit`);
			assert.match(log[0] ?? '', /commit \(initial\): fixture$/);
			assert.equal(readFileSync(path.join(folder, '.git', 'HEAD'), 'utf8').trim(), 'ref: refs/heads/main');
		}
		assert.equal(readFileSync(path.join(sandbox.root, 'repos', 'fe', 'src', 'app.ts'), 'utf8'), 'export {};\n');
		assert.ok(isSandboxWorkingFolder(sandbox.project));
		assert.ok(!existsSync(path.join(sandbox.root, 'project')));
	});

	test('the scaffold runs with FIXTURE_REPOS_DIR and the fixture session id is replaced in the home data folder', () => {
		const { sandbox } = build(YAML_REPOS, 'scaffold');
		assert.equal(readFileSync(path.join(sandbox.dataDir, 'plans', 'p', 'owner.txt'), 'utf8'), 'owner: 11111111-1111-4111-8111-111111111111\n');
	});

	test('init: project runs init.ts project mode with the home, the other repos and the stand-in port', () => {
		const { sandbox, exportDir } = build(YAML_REPOS, 'init-argv');
		const argv = JSON.parse(readFileSync(path.join(exportDir, 'init-argv.json'), 'utf8')) as string[];
		const fe = path.join(sandbox.root, 'repos', 'fe');
		const server = path.join(sandbox.root, 'repos', 'server');
		assert.deepEqual(argv, ['--project', 'shop', '--home', `fe=${fe}`, '--repo', `server=${server}`, '--port', '61234']);
		assert.deepEqual(initProjectArgv({ sandbox, exportDir, project: 'shop', standInPort: 61234 }), [path.join(exportDir, 'apps', 'cli', 'init.ts'), ...argv]);
		for (const folder of [fe, server]) assert.ok(readFileSync(path.join(folder, '.claude', 'settings.local.json'), 'utf8').includes(`cd '${exportDir}' && bun`), 'hooks run from the export');
	});

	test('init: none runs no init.ts and leaves the repos uninitialised; the launcher is an empty folder outside the repos', () => {
		const { sandbox, exportDir } = build('context:\n  repos:\n    fe: { home: true, files: files/fe }\n    server: { files: files/server }\n  cwd: launcher\n  init: none\n', 'uninitialised');
		assert.ok(!existsSync(path.join(exportDir, 'init-argv.json')));
		assert.equal(sandbox.project, path.join(sandbox.root, 'launcher'));
		assert.deepEqual(sandbox.repos?.initialised, false);
		for (const folder of repoFolders(sandbox)) assert.ok(!existsSync(path.join(folder, '.claude')), folder);
		assert.ok(isSandboxWorkingFolder(sandbox.project));
	});

	test('a repo whose settings name another data folder fails the build, naming the repo', () => {
		const exportDir = fakeExport();
		write(path.join(exportDir, 'wrong-data'), '');
		assert.throws(() => build(YAML_REPOS, 'wrong-data', exportDir), (err: unknown) => err instanceof SandboxError && err.message.includes('repo server') && err.message.includes('AGENT_PLANNER_DATA') && err.message.includes("home repo's data folder"));
	});

	test("a repo whose settings name another port, or a hook outside the export, fails the build", () => {
		const wrongPort = fakeExport();
		write(path.join(wrongPort, 'wrong-port'), '');
		assert.throws(() => build(YAML_REPOS, 'wrong-port', wrongPort), (err: unknown) => err instanceof SandboxError && err.message.includes('DASHBOARD_PORT') && err.message.includes('61234'));
		const wrongHook = fakeExport();
		write(path.join(wrongHook, 'wrong-hook'), '');
		assert.throws(() => build(YAML_REPOS, 'wrong-hook', wrongHook), (err: unknown) => err instanceof SandboxError && err.message.includes('repo server') && err.message.includes('outside the harness export'));
	});

	test('a failed init.ts fails the build with its message', () => {
		const exportDir = fakeExport();
		write(path.join(exportDir, 'apps', 'cli', 'init.ts'), 'console.error("boom"); process.exit(2);\n');
		assert.throws(() => build(YAML_REPOS, 'init-fails', exportDir), (err: unknown) => err instanceof SandboxError && err.message.includes('init.ts project mode failed') && err.message.includes('boom'));
	});
});

describe('changes over several repos', () => {
	test('the snapshot skips every nested .git and the home data folder, and paths start at repos/<name>', () => {
		const { sandbox } = build(YAML_REPOS, 'changes');
		const before = sandboxSnapshot(sandbox);
		assert.ok(!before.has('repos/fe/.agents/dashboard/plans/p/owner.txt'), 'the home data folder is listed apart');
		assert.ok([...before.keys()].every((file) => !file.split('/').includes('.git')), 'no .git file');
		assert.ok(before.has('repos/fe/src/app.ts') && before.has('repos/server/README.md'));
		assert.ok(![...before.keys()].some((file) => file.startsWith('fakes/') || file === 'dashboards.json'));
		write(path.join(sandbox.root, 'repos', 'server', 'src', 'api.ts'), 'export {};\n');
		write(path.join(sandbox.root, 'repos', 'server', '.git', 'COMMIT_EDITMSG'), 'x');
		write(path.join(sandbox.root, 'repos', 'fe', 'vendor', '.git', 'HEAD'), 'ref');
		write(path.join(sandbox.dataDir, 'plans', 'p', 'plan.json'), '{}');
		write(path.join(sandbox.root, 'launcher-note.txt'), 'n');
		assert.deepEqual(treeChanges(before, sandboxSnapshot(sandbox)), { added: ['launcher-note.txt', 'repos/server/src/api.ts'], modified: [], removed: [] });
		assert.equal(changesRoot(sandbox), sandbox.root);
	});

	test('collectAttempt saves repos/<name>/ paths, and the check context reads them per repo', () => {
		const { sandbox } = build(YAML_REPOS, 'collect');
		const attemptDir = path.join(scratch, 'attempt-collect');
		const projectBefore = sandboxSnapshot(sandbox);
		write(path.join(sandbox.root, 'repos', 'server', 'src', 'api.ts'), 'export const api = 1;\n');
		write(path.join(sandbox.root, 'repos', 'fe', 'src', 'app.ts'), 'export const changed = 1;\n');
		const changes = collectAttempt({ sandbox, attemptDir, projectBefore, standIn: [] });
		assert.deepEqual(changes.project.added, ['repos/server/src/api.ts']);
		assert.deepEqual(changes.project.modified, ['repos/fe/src/app.ts']);
		const context = createCheckContext({ dataDir: path.join(attemptDir, 'data'), transcript: { toolCalls: [], hookEvents: [], finalMessage: '', sessionId: '' }, projectDir: path.join(attemptDir, 'project'), projectChanged: [...changes.project.added, ...changes.project.modified], repos: sandbox.repos?.paths, reposDir: sandbox.repos?.dir });
		assert.deepEqual(context.repoFiles('server'), ['src/api.ts']);
		assert.deepEqual(context.repoFiles('fe'), ['src/app.ts']);
		assert.equal(context.repoFile('server', 'src/api.ts'), 'export const api = 1;\n');
		assert.equal(context.repoFile('fe', '../server/src/api.ts'), null, 'a read cannot leave the repo folder into another one by name only');
		assert.deepEqual(context.repos, sandbox.repos?.paths);
		assert.equal(context.reposDir, path.join(sandbox.root, 'repos'));
	});
});

describe('the protected config of every repo', () => {
	test('with init: project every repo locks .claude, .git/config and .git/hooks; a write into a member repo is refused, and unlocking restores it', () => {
		const { sandbox } = build(YAML_REPOS, 'protected');
		const folders = protectedFolders(sandbox);
		assert.deepEqual(folders.map((entry) => [path.basename(entry.folder), entry.claude]), [['fe', true], ['server', true]]);
		setProtectedConfigWritable(folders, false);
		const server = path.join(sandbox.root, 'repos', 'server');
		assert.throws(() => writeFileSync(path.join(server, '.claude', 'settings.local.json'), '{"hooks":{}}'), /EACCES|EPERM/);
		assert.throws(() => writeFileSync(path.join(server, '.claude', 'new-hook.json'), '{}'), /EACCES|EPERM/);
		assert.throws(() => writeFileSync(path.join(server, '.git', 'config'), '[core]\nfsmonitor = x\n'), /EACCES|EPERM/);
		assert.throws(() => writeFileSync(path.join(server, '.git', 'hooks', 'pre-commit'), 'x'), /EACCES|EPERM/);
		writeFileSync(path.join(server, 'README.md'), 'ordinary files stay writable\n');
		setProtectedConfigWritable(folders, true);
		writeFileSync(path.join(server, '.claude', 'settings.local.json'), '{}');
	});

	test('with init: none only the working folder keeps .claude protected; every repo keeps its .git config and hooks protected', () => {
		const { sandbox } = build('context:\n  repos:\n    fe: { home: true, files: files/fe }\n    server: { files: files/server }\n  cwd: launcher\n  init: none\n', 'protected-none');
		const folders = protectedFolders(sandbox);
		assert.deepEqual(folders.map((entry) => [path.basename(entry.folder), entry.claude]), [['fe', false], ['server', false], ['launcher', true]]);
		mkdirSync(path.join(sandbox.project, '.claude'), { recursive: true });
		setProtectedConfigWritable(folders, false);
		const fe = path.join(sandbox.root, 'repos', 'fe');
		write(path.join(fe, '.claude', 'settings.local.json'), '{}');
		assert.throws(() => writeFileSync(path.join(fe, '.git', 'config'), 'x'), /EACCES|EPERM/);
		assert.throws(() => writeFileSync(path.join(sandbox.project, '.claude', 'settings.local.json'), '{}'), /EACCES|EPERM/);
		setProtectedConfigWritable(folders, true);
	});
});

describe('the session of a 1.3 case', () => {
	test('--add-dir names the other repos; the settings allow writes under repos/; a 1.2 argv and settings are unchanged', () => {
		const { sandbox, exportDir } = build(YAML_REPOS, 'session');
		// No network view to guard here (session.test.ts covers it), so the filesystem block is only the case's own.
		const network = { ports: [], addresses: [], files: [] };
		const settings = sessionSettings({ bun: 'bun', exportDir, standInPort: 1, denyPaths: [], denyWrites: ['/x/.claude'], allowWrites: [sandbox.repos?.dir ?? ''], network });
		assert.deepEqual(settings.sandbox.filesystem, { denyRead: [], denyWrite: ['/x/.claude'], allowWrite: [path.join(sandbox.root, 'repos')] });
		const plain = sessionSettings({ bun: 'bun', exportDir, standInPort: 1, denyPaths: [], denyWrites: ['/x/.claude'], network });
		assert.deepEqual(plain.sandbox.filesystem, { denyRead: [], denyWrite: ['/x/.claude'] });
		const base = { prompt: 'go', model: 'm', maxTurns: 3, sessionId: 'S', tools: ['Bash'], settings: plain };
		const argv = sessionArgv({ ...base, addDirs: [path.join(sandbox.root, 'repos', 'server')] });
		assert.equal(argv[argv.indexOf('--add-dir') + 1], path.join(sandbox.root, 'repos', 'server'));
		assert.equal(argv[argv.indexOf('--add-dir') + 2], '--setting-sources');
		assert.ok(!sessionArgv(base).includes('--add-dir'));
		assert.deepEqual(sessionArgv({ ...base, addDirs: [] }), sessionArgv(base));
	});

	test('the environment forces the home data folder with init: project, and leaves it unset with init: none', () => {
		const initialised = build(YAML_REPOS, 'env-init').sandbox;
		const env = sessionEnv({ source: { PATH: '/usr/bin' }, sandbox: initialised, exportDir: scratch, standInPort: 61234 });
		assert.equal(env.AGENT_PLANNER_DATA, path.join(initialised.root, 'repos', 'fe', '.agents', 'dashboard'));
		assert.equal(env.DASHBOARD_PORT, '61234');
		const bare = build('context:\n  repos:\n    fe: { home: true, files: files/fe }\n  cwd: launcher\n  init: none\n', 'env-none').sandbox;
		const bareEnv = sessionEnv({ source: { PATH: '/usr/bin' }, sandbox: bare, exportDir: scratch, standInPort: 61234 });
		assert.equal(bareEnv.AGENT_PLANNER_DATA, undefined);
		assert.equal(bareEnv.AGENT_PLANNER_REGISTRY, bare.registry);
	});
});

chmodSync(scratch, 0o755);

// The post-init script: runs after init.ts (so a project file it writes does not make init refuse), and may not change what init.ts wrote.
describe('context.post_init_script', () => {
	// A fake init.ts for one project folder: refuses a dir a project file already lists, as the real one does, and writes the settings.
	function fakeSingleExport(): string {
		const exportDir = path.join(scratch, `single-export-${Math.random().toString(16).slice(2)}`);
		write(
			path.join(exportDir, 'apps', 'cli', 'init.ts'),
			`import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const exportDir = path.resolve(import.meta.dir, '..', '..');
if (existsSync(path.join(dir, '.agents', 'dashboard', 'projects', 'shop', 'project.json'))) { console.error('already listed by a project'); process.exit(1); }
mkdirSync(path.join(dir, '.claude'), { recursive: true });
writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify({
	env: { AGENT_PLANNER_HOME: exportDir, AGENT_PLANNER_DATA: path.join(dir, '.agents', 'dashboard'), AGENT_PLANNER_REGISTRY: process.env.AGENT_PLANNER_REGISTRY, DASHBOARD_PORT: process.argv[process.argv.indexOf('--port') + 1] },
	hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'bun ' + exportDir + '/apps/hooks/session-start.ts' }] }] },
}));
`,
		);
		return exportDir;
	}

	const PROJECT_FILE = 'mkdir -p .agents/dashboard/projects/shop\nprintf "{}" > .agents/dashboard/projects/shop/project.json\n';

	function buildSingle(name: string, scaffold: string, postInit: string | null) {
		const dir = makeCase(name, '', '1.2', { 'scaffold.sh': scaffold, 'post-init.sh': postInit ?? '', 'prompt.md': 'Plain.\n' });
		const evalCase = { ...loadCase(dir), scaffoldScript: 'scaffold.sh', postInitScript: postInit === null ? null : 'post-init.sh' };
		const sandbox = createSandbox(null);
		sandboxes.push(sandbox.root);
		createdSandbox.set(sandbox.root, sandbox);
		buildSandbox({ sandbox, evalCase, exportDir: fakeSingleExport(), sessionId: '11111111-1111-4111-8111-111111111111', variant: 'current', standInPort: 61234, source: basics });
		return sandbox;
	}

	test('a project file written by the scaffold makes init refuse, written by the post-init script it does not', () => {
		assert.throws(() => buildSingle('post-init-before', PROJECT_FILE, null), (err: unknown) => err instanceof SandboxError && err.message.includes('init.ts failed') && err.message.includes('already listed'));
		const sandbox = buildSingle('post-init-after', 'true\n', PROJECT_FILE);
		assert.ok(existsSync(path.join(sandbox.project, '.agents', 'dashboard', 'projects', 'shop', 'project.json')));
	});

	test('a post-init script that rewrites .claude/settings.local.json fails the build', () => {
		assert.throws(() => buildSingle('post-init-settings', 'true\n', 'printf "{}" > .claude/settings.local.json\n'), (err: unknown) => err instanceof SandboxError && err.message.includes('post-init.sh') && err.message.includes('settings.local.json'));
	});

	test('a post-init script that changes or removes .claude/settings.local.json fails the build, naming the file', () => {
		const expectRefusal = (name: string, script: string) =>
			assert.throws(() => buildSingle(name, 'true\n', script), (err: unknown) => err instanceof SandboxError && err.message.includes('post-init.sh') && err.message.includes('changed') && err.message.includes('settings.local.json'));
		expectRefusal('post-init-settings-changed', 'printf " " >> .claude/settings.local.json\n');
		expectRefusal('post-init-settings-removed', 'rm .claude/settings.local.json\n');
	});

	test('a failing post-init script fails the build', () => {
		assert.throws(() => buildSingle('post-init-fails', 'true\n', 'exit 3\n'), (err: unknown) => err instanceof SandboxError && err.message.includes('the post-init script post-init.sh failed'));
	});
});
