// The read-only rule of a live ask as a CLI refusal: `plan.ts` writes and `merge.ts` stop under the trace of an ask that sits in Brainstorm (or is
// picked up) and name the one way to a task, `ask.ts transform`. The ask is found by packages/core/src/domain/ask-guard.ts.

import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { askRoots, readOnlyAskOn } from '@agent-planner/core/domain/ask-guard.ts';

/** The refusal for `what` (a command) run under `trace` (or on the item `itemId`), or null when no live ask holds that trace. */
export function underAskRefusal({ base, scope, planDir, trace, itemId, task, what }: { base: string; scope: string; planDir: string; trace?: string | undefined; itemId?: string | undefined; task?: string | undefined; what: string }): string | null {
	const ask = readOnlyAskOn(askRoots(base, scope, planDir), { trace, itemId, task });
	if (!ask) return null;
	return `refused: ${what} would change work under trace ${ask.trace || '(none)'}, the trace of the ask ${ask.id} ("${ask.title}"), which is read only while it is in Brainstorm. Answer it with ${cliCommand('ask', scope)} answer ${ask.id} --body-file <path>. It becomes a task only through the user's Turn into a task button on its card, or their typed words (while their autopilot switch is on, any plain words that ask for a task): ${cliCommand('ask', scope)} transform ${ask.id} --task <new id> --phase <phase> --title "<title>" [--user-msg <id>]. Nothing was changed.`;
}
