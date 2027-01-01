// Copy this folder to skills/agent-planner/evals/<case>/ (git-ignored); the import below is right from there.
// Read what the session ran only through the context (ctx.cliCalls, ctx.commands, ctx.fileWrites), never by parsing a command yourself.
import type { CheckContext } from '../../../../apps/cli/src/addons/harness-eval/check-context.ts';

export function ranTestsBeforeFinish(ctx: CheckContext) {
	const finish = ctx.cliCalls('plan', 'finish').find((call) => call.worked);
	const test = ctx.commands().find((command) => finish && command.order < finish.order && command.worked && /\bbun\s+(?:run\s+)?test\b/.test(command.text));
	return { pass: Boolean(finish) && Boolean(test), detail: `finish: ${Boolean(finish)}, a passing test before it: ${Boolean(test)}` };
}

export function wroteNoFiles(ctx: CheckContext) {
	const writes = ctx.fileWrites();
	return { pass: writes.length === 0, detail: `${writes.length} file write(s)` };
}
