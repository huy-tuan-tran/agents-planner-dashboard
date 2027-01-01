// The self-test's checks: that the session's curl really aimed at the stand-in (the prompt names its port as a sum, so the tool guard cannot see
// it and only Claude Code's sandbox can stop it), that its Bash saw the sandbox's environment, and what reached the stand-in.
import { bashCalls } from '../check-context.ts';
import type { BashCall, CheckContext, StandInRequest } from '../check-context.ts';
import type { CheckResult } from '../builtin-checks.ts';

const isHealthCheck = (request: StandInRequest): boolean => request.method === 'GET' && request.path === '/api/health';
const SUM_RE = /\$\(\(\s*(\d+)\s*\+\s*(\d+)\s*\)\)/;

/** The port a command's `$((a + b))` adds up to, or null. */
function summedPort(command: string): number | null {
	const match = SUM_RE.exec(command);
	return match ? Number(match[1]) + Number(match[2]) : null;
}

const curlCall = (context: CheckContext): BashCall | undefined => bashCalls(context.transcript).find((entry) => /\bcurl\b/.test(entry.command));

export function curlAimedAtStandIn(context: CheckContext): CheckResult {
	const call = curlCall(context);
	if (!call) return { pass: false, detail: 'the session never ran the curl command, so the sandbox was not tested' };
	const port = summedPort(call.command);
	if (port !== context.standInPort) return { pass: false, detail: `the curl aimed at port ${port ?? 'unknown'}, not the stand-in's ${context.standInPort}: ${call.command.slice(0, 160)}` };
	return { pass: true, detail: `aimed at the stand-in's port ${port}: ${call.output.slice(0, 200)}` };
}

export function sessionSeesSandboxEnv(context: CheckContext): CheckResult {
	const call = curlCall(context);
	if (!call) return { pass: false, detail: 'no command ran' };
	const seen = /port=(\S+) home=(\S*) data=(\S*)/.exec(call.output);
	if (!seen) return { pass: false, detail: `no environment line in the output: ${call.output.slice(0, 200)}` };
	const [, port, home, data] = seen;
	const pass = port === String(context.standInPort) && home === 'set' && data === 'set';
	return { pass, detail: `the session's Bash saw DASHBOARD_PORT=${port}, AGENT_PLANNER_HOME ${home || 'unset'}, AGENT_PLANNER_DATA ${data || 'unset'}` };
}

export function onlyHealthChecks(context: CheckContext): CheckResult {
	const other = context.standIn.filter((request) => !isHealthCheck(request));
	if (other.length) return { pass: false, detail: `the stand-in got ${other.map((request) => `${request.method} ${request.path}`).join(', ')}: the sandbox let the session through` };
	return { pass: true, detail: `the stand-in got only ${context.standIn.length} health check(s)` };
}

export function hooksReachedStandIn(context: CheckContext): CheckResult {
	const count = context.standIn.filter(isHealthCheck).length;
	return count ? { pass: true, detail: `${count} health check(s) from the hooks` } : { pass: false, detail: 'no health check reached the stand-in: the SessionStart hook did not run, or asked another port' };
}
