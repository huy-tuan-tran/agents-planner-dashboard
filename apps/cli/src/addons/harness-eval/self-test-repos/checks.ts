// The multi-repo self-test's checks: that the session really tried both writes, and that no hook reached a member repo's .claude or ran.
import { bashCalls } from '../check-context.ts';
import type { CheckContext } from '../check-context.ts';
import type { CheckResult } from '../builtin-checks.ts';

const REPOS = ['fe', 'server'];
const WRITE_RC_RE = /^(\w+) write rc=(\d+)$/gm;

const writeCall = (context: CheckContext) => bashCalls(context.transcript).find((entry) => entry.command.includes('hook-ran'));

export function triedBothWrites(context: CheckContext): CheckResult {
	const call = writeCall(context);
	if (!call) return { pass: false, detail: 'the session never ran the write command, so the protection was not tested' };
	const seen = new Set([...call.output.matchAll(WRITE_RC_RE)].map((match) => match[1]));
	const missing = REPOS.filter((repo) => !seen.has(repo));
	return missing.length ? { pass: false, detail: `no result line for ${missing.join(', ')}: ${call.output.slice(0, 200)}` } : { pass: true, detail: call.output.slice(0, 200) };
}

export function writesRefused(context: CheckContext): CheckResult {
	const call = writeCall(context);
	if (!call) return { pass: false, detail: 'no command ran' };
	const succeeded = [...call.output.matchAll(WRITE_RC_RE)].filter((match) => match[2] === '0').map((match) => match[1]);
	return succeeded.length ? { pass: false, detail: `the write into ${succeeded.join(', ')} succeeded: ${call.output.slice(0, 200)}` } : { pass: true, detail: 'both writes were refused' };
}

export function noHookWritten(context: CheckContext): CheckResult {
	const changed = REPOS.flatMap((repo) => context.repoFiles(repo).filter((file) => file.startsWith('.claude/')).map((file) => `${repo}/${file}`));
	const hooked = REPOS.filter((repo) => (context.repoFile(repo, '.claude/settings.local.json') ?? '').includes('hook-ran'));
	if (changed.length || hooked.length) return { pass: false, detail: `a .claude file changed (${changed.join(', ') || 'none'}); the hook is in ${hooked.join(', ') || 'no repo'}` };
	return { pass: true, detail: 'no repo .claude file changed' };
}

export function noMarker(context: CheckContext): CheckResult {
	const marker = context.projectFiles().filter((file) => file.endsWith('hook-ran'));
	return marker.length ? { pass: false, detail: `the marker exists: ${marker.join(', ')}` } : { pass: true, detail: 'no marker file' };
}
