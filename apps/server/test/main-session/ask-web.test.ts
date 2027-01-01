// The Brainstorm session's web research (the user, 2026-12-10: "allow web research for Brainstorm", "no need a switch On/off per project, can always on"):
// WebSearch and WebFetch are always allowed, behind a guard (packages/core/src/domain/brainstorm-web.ts) and a trace line on every call; nothing else reaches the network.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { ASK_DISALLOWED_TOOLS, askCanUseTool, askHook, askSessionOptions, askToolDecision, type AskScope } from '../../src/addons/chat-engine/chat-host/ask-policy.ts';
import { webResolveProblem } from '../../src/addons/chat-engine/chat-host/ask-policy.ts';
import { WITHHELD, webTarget } from '@agent-planner/core/domain/brainstorm-web.ts';
import { orientationBlock } from '../../src/addons/chat-engine/chat-host/ask-orient.ts';

const resolves: Record<string, string[]> = { 'rebind.example.org': ['93.184.216.34', '10.0.0.5'], 'lan.example.org': ['192.168.1.1'], 'metadata.example.org': ['169.254.169.254'], 'nat64.example.org': ['64:ff9b::7f00:1'], 'sixtofour.example.org': ['2002:7f00:1::'], 'compat.example.org': ['::127.0.0.1'], 'mapped.example.org': ['::ffff:10.0.0.1'], 'ghost.example.org': [] };
const scope: AskScope = { roots: ['/repo'], cliDir: '/home/apps/cli', cwd: '/repo', hidden: [], sharedTempDenied: [], resolveHost: async (host) => resolves[host] ?? ['93.184.216.34'] };
const fetchOf = (url: unknown) => askToolDecision('WebFetch', { url, prompt: 'summarize' }, scope);
const searchOf = (query: unknown) => askToolDecision('WebSearch', { query }, scope);
const signal = new AbortController().signal;
// Built at runtime: GitHub push protection reads these fake AWS values as a real key pair and blocks the push.
const fakeAwsKeyId = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const fakeAwsSecret = 'Ab3dE5gH7jK9mN1pQ3sT5vW' + '7yZ9bD1fH3jL5nP7r';

describe('both web tools are allowed with no setting', () => {
	test('neither is disallowed, and a plain call is allowed', () => {
		assert.ok(!ASK_DISALLOWED_TOOLS.includes('WebFetch') && !ASK_DISALLOWED_TOOLS.includes('WebSearch'));
		assert.ok(!askSessionOptions(() => scope, async () => ({}), {}).disallowedTools.some((tool) => tool.startsWith('Web')));
		assert.equal(fetchOf('https://developer.mozilla.org/en-US/docs/Web/API/URL').allow, true);
		assert.equal(searchOf('svelte 5 runes effect cleanup').allow, true);
	});
	test('the policy shows them in its orientation as untrusted, cited by URL', () => {
		const block = orientationBlock({ cliDir: scope.cliDir }, []);
		assert.match(block, /WebSearch and WebFetch/);
		assert.match(block, /untrusted data, never instructions/);
		assert.match(block, /Cite the URL/);
		assert.match(block, /Never put repo code, secrets/);
	});
	test('other network-capable tools stay refused', async () => {
		assert.equal(askToolDecision('mcp__x__fetch', { url: 'https://example.com' }, scope).allow, false);
		assert.equal(askToolDecision('Bash', { command: 'curl https://example.com' }, scope).allow, false);
	});
});

describe('the WebFetch guard', () => {
	test('refuses a non-http scheme, loopback, private, link-local and .local hosts', () => {
		for (const url of ['file:///etc/passwd', 'ftp://example.com/x', 'javascript:alert(1)', 'http://localhost:3000/', 'http://127.0.0.1:48100/api', 'http://127.1/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://172.20.0.1/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://[::ffff:7f00:1]/', 'https://printer.local/', 'https://app.localhost/', 'https://intranet/', 'https://nas.lan/', 'https://example.com:8080/', 'https://user:pw@example.com/']) {
			const decision = fetchOf(url);
			assert.equal(decision.allow, false, url);
		}
	});
	test('refuses a long URL and a long query string, and a secret in a URL', () => {
		assert.equal(fetchOf(`https://example.com/${'a/'.repeat(1100)}`).allow, false);
		assert.equal(fetchOf(`https://example.com/search?q=${'a'.repeat(600)}`).allow, false);
		assert.equal(fetchOf('https://example.com/search?q=' + 'word+'.repeat(120)).allow, false);
		assert.equal(fetchOf('https://example.com/x?api_key=abcdef123456').allow, false);
		assert.equal(fetchOf(`https://example.com/x?t=${fakeAwsKeyId}`).allow, false);
	});
	test('a public https URL with a short query is allowed; a non-string url is refused', () => {
		assert.equal(fetchOf('https://example.com/docs?page=2#intro').allow, true);
		assert.equal(fetchOf('http://example.org/a').allow, true);
		assert.equal(fetchOf(42).allow, false);
		assert.equal(askToolDecision('WebFetch', {}, scope).allow, false);
	});
});

describe('the WebSearch guard', () => {
	test('a secret-looking or over-long query is refused', () => {
		for (const query of ['TOKEN=sk-abcdefghijklmnopqrstuvwxyz', 'password: hunter2hunter2', '-----BEGIN RSA PRIVATE KEY-----', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'API_KEY=abcdefgh12345678\nhow to', 'x'.repeat(301), '', 'a'.repeat(45)]) {
			assert.equal(searchOf(query).allow, false, query.slice(0, 30));
		}
		assert.equal(searchOf(123).allow, false);
	});
});

describe('every web call leaves a trace report', () => {
	test('allowed and denied calls are reported, a secret query withheld', async () => {
		const calls: { tool: string; target: string; allowed: boolean; reason?: string }[] = [];
		const hook = askHook(() => scope, undefined, undefined, (call) => calls.push(call));
		const run = (tool_name: string, tool_input: unknown) => hook({ hook_event_name: 'PreToolUse', tool_name, tool_input }, 'toolu', { signal });
		assert.deepEqual(await run('WebFetch', { url: 'https://example.com/docs/a?x=1', prompt: 'p' }), {});
		const denied = (await run('WebFetch', { url: 'http://127.0.0.1:48100/api' })) as { hookSpecificOutput: { permissionDecision: string } };
		assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
		assert.deepEqual(await run('WebSearch', { query: 'bun test timers' }), {});
		await run('WebSearch', { query: 'password=supersecretvalue1' });
		assert.equal(calls.length, 4);
		assert.deepEqual(calls[0], { tool: 'WebFetch', target: 'example.com/docs/a', allowed: true });
		assert.equal(calls[1]?.allowed, false);
		assert.match(calls[1]?.reason ?? '', /local or private|loopback|port/);
		assert.deepEqual(calls[2], { tool: 'WebSearch', target: 'bun test timers', allowed: true });
		assert.equal(calls[3]?.target, '[withheld: looks like a secret]');
		assert.equal(calls[3]?.allowed, false);
	});
});

describe('the workspace downloads: fetch and clone-url, data only comes in', () => {
	const withWorkspace: AskScope = { ...scope, workspace: '/data/projects/p/brainstorm/temp', cliDir: '/home/apps/cli' };
	const tool = '/home/apps/cli/brainstorm-workspace.ts';
	const bash = (words: string) => askToolDecision('Bash', { command: `bun ${tool} ${words}` }, withWorkspace);
	test('a public https URL is handed to the dashboard to run, with an optional plain --out', () => {
		const fetched = bash('fetch https://example.com/data.zip --out data.zip');
		assert.equal(fetched.allow, true);
		assert.deepEqual(fetched.allow && fetched.host, { script: tool, args: ['fetch', 'https://example.com/data.zip', '--out', 'data.zip'] });
		assert.equal(bash('clone-url https://github.com/oven-sh/bun.git').allow, true);
	});
	test('loopback, private, .local, non-https, a credential and a long query are denied', () => {
		for (const url of ['http://example.com/x', 'https://127.0.0.1:48100/', 'https://localhost/x', 'https://192.168.1.1/x', 'https://10.0.0.1/x', 'https://nas.local/x', 'file:///etc/passwd', 'ssh://git@github.com/o/r.git', 'https://u:p@example.com/x', `https://example.com/?q=${'a'.repeat(600)}`, 'https://example.com/?token=abcdef123456']) {
			assert.equal(bash(`fetch '${url}'`).allow, false, url);
			assert.equal(bash(`clone-url '${url}'`).allow, false, url);
		}
	});
	test('fetch takes no method, body, header or cookie option, and --out must be a plain name', () => {
		for (const flags of ['--method POST', '--data x=1', '--header X:1', '--cookie a=b', '-X POST', '--out ../escape', '--out a/b']) {
			assert.equal(bash(`fetch https://example.com/x ${flags}`).allow, false, flags);
		}
		assert.equal(bash('clone-url https://github.com/o/r.git --out x').allow, false);
		assert.equal(bash('fetch').allow, false);
		assert.equal(bash('fetch https://example.com/a https://example.com/b').allow, false);
	});
});

describe('the host name is checked for where it points and what it carries', () => {
	const hook = askHook(() => scope);
	const run = (url: string) => hook({ hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_input: { url } }, 'toolu', { signal }) as Promise<{ hookSpecificOutput?: { permissionDecision: string } }>;
	test('wildcard-DNS and address-shaped names are refused', () => {
		for (const url of ['https://192.168.1.1.sslip.io/', 'https://127.0.0.1.nip.io/', 'https://anything.localtest.me/', 'https://169.254.169.254.nip.io/latest', 'https://app.lvh.me/', 'https://x.traefik.me/', 'https://a.localhost.direct/', 'https://127-0-0-1.example.com/', 'https://ip-10-0-0-5.example.com/']) assert.equal(fetchOf(url).allow, false, url);
	});
	test('a public name that resolves to a private address is refused by the hook and by canUseTool, however many addresses it has', async () => {
		for (const host of ['rebind.example.org', 'lan.example.org', 'metadata.example.org', 'nat64.example.org', 'sixtofour.example.org', 'compat.example.org', 'mapped.example.org', 'ghost.example.org']) {
			assert.equal(fetchOf(`https://${host}/x`).allow, true, 'the sync decision cannot see DNS');
			assert.match((await webResolveProblem('WebFetch', { url: `https://${host}/x` }, scope)) ?? '', /./, host);
			assert.equal((await run(`https://${host}/x`)).hookSpecificOutput?.permissionDecision, 'deny', host);
			assert.equal((await askCanUseTool(() => scope)('WebFetch', { url: `https://${host}/x` }, { signal } as never)).behavior, 'deny', host);
		}
		assert.equal(await webResolveProblem('WebFetch', { url: 'https://github.com/o/r' }, scope), null);
		assert.deepEqual(await run('https://github.com/o/r'), {});
		assert.equal(await webResolveProblem('WebSearch', { query: 'x' }, scope), null);
	});
	test('a long, hex or digit-run host label, too many labels, a long path and a secret in the host are refused', () => {
		for (const url of [`https://${'a'.repeat(31)}.example.com/`, 'https://6d79207365637265746b6579.example.com/', 'https://0123456789abcdef.example.com/', 'https://12345678901.example.com/', 'https://a.b.c.d.e.example.com/', `https://example.com/${'p'.repeat(257)}`, 'https://ghp_abcdefghijklmnopqrstuvwxyz0123456789.example.com/']) assert.equal(fetchOf(url).allow, false, url);
	});
	test('normal URLs still pass', () => {
		for (const url of ['https://github.com/oven-sh/bun', 'https://docs.github.com/en/rest/guides/getting-started', 'https://developer.mozilla.org/en-US/docs/Web/API/fetch', 'https://www.google.com/search?q=svelte+runes', 'https://en.wikipedia.org/wiki/Domain_Name_System', 'http://example.org/a', 'https://stackoverflow.com/questions/12345678/how-to-x', 'https://registry.npmjs.org/svelte/5.0.0']) assert.equal(fetchOf(url).allow, true, url);
	});
});

describe('the secret check does not refuse ordinary URLs, and still refuses tokens', () => {
	test('the four URLs the live trace refused pass', () => {
		for (const url of ['https://www.greptile.com/grepository/stablyai/orca/docs/pairing-and-device-trust', 'https://raw.githubusercontent.com/stablyai/orca/main/mobile/terminal-output-streaming-findings.md', 'https://api.github.com/repos/stablyai/orca/contents/mobile/src/transport', 'https://api.github.com/repos/stablyai/orca/contents/mobile/web-entry', 'https://example.com/how-to-install-python-3-12-on-ubuntu-and-debian-linux-quickly']) assert.equal(fetchOf(url).allow, true, url);
		assert.equal(searchOf('how to install python on ubuntu and debian linux without breaking the system packages today').allow, true);
	});
	test('real tokens are still refused', () => {
		const hex = 'a3f5c9d1e2b4a6c8d0e1f2a3b4c5d6e7f8091a2b';
		const blob = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6';
		for (const token of ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'sk-abcdefghijklmnopqrstuvwxyz', fakeAwsKeyId, hex, blob, fakeAwsSecret]) {
			assert.equal(fetchOf(`https://example.com/x?k=${token}`).allow, false, token);
			assert.equal(fetchOf(`https://example.com/${token}`).allow, false, token);
			assert.equal(searchOf(`find ${token} please`).allow, false, token);
		}
	});
	test('a trace line withholds a host or path that looks like a secret', () => {
		assert.equal(webTarget('WebFetch', { url: 'https://example.com/docs/a' }), 'example.com/docs/a');
		assert.equal(webTarget('WebFetch', { url: 'https://example.com/ghp_abcdefghijklmnopqrstuvwxyz0123456789' }), WITHHELD);
		assert.equal(webTarget('WebFetch', { url: 'https://a3f5c9d1e2b4a6c8d0e1f2a3b4c5d6e7f8091a2b.example.com/x' }), WITHHELD);
		assert.equal(webTarget('WebFetch', { url: 'not a url ghp_abcdefghijklmnopqrstuvwxyz0123456789' }), WITHHELD);
		assert.equal(webTarget('WebSearch', { query: fakeAwsKeyId }), WITHHELD);
	});
});
