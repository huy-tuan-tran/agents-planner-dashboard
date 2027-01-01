// The body of chat-visual.ts add (the chat-visuals add-on, specs/addons/chat-visuals.md): the entry file's header says what it does.

import { activePlanDir, activePlanId, activeProjectId } from '../../plan-arg.ts';
import { requireCaller } from '../../cli-caller.ts';
import { CHAT_VISUALS_FOLDER, addChatVisuals, chatVisualsDir } from '@agent-planner/core/storage/chat-visuals.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { GLOBAL_ID, planPaths } from '@agent-planner/core/storage/plans.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';

const USAGE = 'usage: chat-visual.ts add <file>... --trace <id|new> [--plan <id> | --project <id>]';

function die(message: string, code: number): never {
	console.error(message);
	process.exit(code);
}

// chat-visual.ts already checked the subcommand: it is `add`.
const rawArgs = process.argv.slice(3);
const caller = parseCaller(rawArgs);
if (activePlanId === GLOBAL_ID) die('chat visuals belong to a plan\'s or a project\'s chat: use --plan <id> or --project <id>, not --global', 2);
const files = caller.args.filter((arg) => !arg.startsWith('--'));
if (caller.args.some((arg) => arg.startsWith('--'))) die(USAGE, 2);
const { session, trace } = requireCaller(caller);

const base = dataDir();
// A project's folder is the one plan-arg chose for --project; a plan's is its root plan's (a sub plan shares its root plan's chat).
const rootPlan = activeProjectId ? '' : rootPlanOf(base, activePlanId);
// The active plan's folder is the one plan-arg chose (it may be overridden for the configured default plan); a sub plan's root is under plans/.
const ownerDir = activeProjectId || rootPlan === activePlanId ? activePlanDir : planPaths(base, rootPlan).root;
const ownerLabel = activeProjectId ? `project ${activeProjectId}` : `plan ${rootPlan}`;
const dir = chatVisualsDir(ownerDir);
const added = addChatVisuals(dir, files);
if (!added.ok) die(added.error, 1);

appendTraceEvent(activePlanDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'visual.add', target: activeProjectId ? activePlanId : `plan:${rootPlan}`, detail: added.names.join(', ').slice(0, 190) });
console.log(`added to ${CHAT_VISUALS_FOLDER}/ of ${ownerLabel}: ${added.names.join(', ')}  (trace ${trace})`);
for (const name of added.names) console.log(`show it in a reply with a line of its own: ::visual{file="${name}" title="<what it shows>"}`);
