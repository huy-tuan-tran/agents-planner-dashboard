// The add-on switch of this dashboard (specs/addons/README.md, "The switch"): which add-ons are on, and turning one on or off on the user's own
// words. The only writer of <data>/addons.json; agents never flip an add-on on their own.
//
//   bun $AGENT_PLANNER_HOME/apps/cli/addons.ts list
//   bun $AGENT_PLANNER_HOME/apps/cli/addons.ts on|off <add-on> --user-msg <id> --trace <id|new> [--session <id>]
//
// `--user-msg` is the id of a message of the user's the dashboard recorded (a chat message, a comment or a terminal prompt: the hook prints `[your message id m_...]` with each
// of theirs; packages/core/src/storage/user-messages.ts). The message must name the add-on with the action next to it, and be one whole plain sentence (no question,
// hypothetical or reported speech) of a short prompt (at most 20 words) written after the add-on's last switch, or in the last hour when it has none, and not older than 30
// minutes (the same checks as before, packages/core/src/domain/user-said.ts, now on the recorded message, read back with its signature checked: a paste, an injected block,
// a negation or an agent's paraphrase refuses). One message switches one add-on once. `--user-said "<words>"` is the deprecated spelling: it resolves the words to such a
// recorded message. A refusal exits 2 with what is missing. Turning
// an add-on off never deletes its data. Each switch appends a proof line with the user's words to <data>/global/addons-trace.jsonl, which the
// reader checks the file against, mirrored as addon.set in the global trace.jsonl.

import { mkdirSync } from 'node:fs';
import { ADDON_IDS, isAddonId } from '@agent-planner/core/domain/addons.ts';
import { FIRST_SWITCH_WINDOW_MS, addonPromptProblem, addonStates, addonWordsProblem } from '@agent-planner/core/domain/addon-switch.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';
import { recordedWordsProblem, userWordsAllow } from '@agent-planner/core/domain/user-words.ts';
import { ADDON_SET_ACTION, addonsTraceDir, lastAddonSet, writeAddonEntry } from '@agent-planner/core/storage/addons-file.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { GLOBAL_ID } from '@agent-planner/core/storage/plans.ts';
import { requireCaller } from './src/cli-caller.ts';
import { citedMessageIds, ledgerRuntime } from './src/user-msg.ts';

const USAGE = 'usage: addons.ts list\n       addons.ts on|off <add-on> --user-msg <id> --trace <id|new> [--session <id>]';
const ASK_USER = "an add-on is switched only on the user's own recorded message: ask the user to type which add-on to turn on or off in the chat or this session, then pass the id of their message with --user-msg <id> (the hook prints it as [your message id m_...])";

function die(message: string, code: number): never {
	console.error(message);
	process.exit(code);
}

const [command, ...rawArgs] = process.argv.slice(2);
const base = dataDir();

if (command === 'list') {
	if (rawArgs.length) die(USAGE, 2);
	const { addons, problems } = addonStates(base);
	const width = Math.max(...addons.map((addon) => addon.name.length));
	for (const addon of addons) console.log(`${addon.name.padEnd(width)}  ${addon.on ? 'on ' : 'off'}  ${addon.source === 'file' ? 'set    ' : 'default'}  ${addon.title}`);
	for (const problem of problems) console.log(`warning: ${problem}`);
	process.exit(0);
}

if (command !== 'on' && command !== 'off') die(USAGE, 2);
const caller = parseCaller(rawArgs);
let msg: string | undefined;
let said: string | undefined;
const positional: string[] = [];
for (let index = 0; index < caller.args.length; index++) {
	const arg = caller.args[index] ?? '';
	if (arg === '--user-msg') msg = caller.args[++index];
	else if (arg === '--user-said') said = caller.args[++index];
	else if (arg.startsWith('--')) die(`unknown flag ${arg}\n${USAGE}`, 2);
	else positional.push(arg);
}
const [name] = positional;
if (positional.length !== 1 || !name) die(USAGE, 2);
if (!isAddonId(name)) die(`no add-on "${name}": one of ${ADDON_IDS.join(', ')} (addons.ts list)`, 2);
const on = command === 'on';
if (msg === undefined && said === undefined) die(`--user-msg is required: ${ASK_USER}\n${USAGE}`, 2);
const cited = citedMessageIds({ msg, said }, null);
if ('error' in cited) die(`${cited.error}\n${ASK_USER}`, 2);

const ids = requireCaller(caller);
let lastSet: string | null = null;
try {
	lastSet = lastAddonSet(base, name);
} catch (err) {
	die(`${name} was not switched: ${errorMessage(err)}`, 2);
}
// With no switch on record, only words written in the last hour count, never older ones.
const after = lastSet ?? new Date(Date.now() - FIRST_SWITCH_WINDOW_MS).toISOString();
const subject = lastSet ? `last switch of ${name}` : `last hour began (${name} has no earlier switch, so only newer words count)`;
let quoted = '';
let refusal = '';
for (const msgId of cited.ids) {
	const result = userWordsAllow({
		runtime: ledgerRuntime(),
		scope: null,
		action: 'addons',
		cardId: `addon:${name}`,
		msgId,
		after,
		accept: (message) => {
			const text = message.text.replace(/\s+/g, ' ').trim();
			return addonWordsProblem(text, name, on) ?? recordedWordsProblem(message, undefined, after, { subject, accept: (prompt) => addonPromptProblem(prompt, text) });
		},
	});
	if (result.ok) {
		quoted = result.message.text.replace(/\s+/g, ' ').trim().slice(0, 300);
		break;
	}
	refusal = result.reason;
}
if (!quoted) die(`${refusal}\n${ASK_USER}`, 2);

const traceDir = addonsTraceDir(base);
try {
	mkdirSync(traceDir, { recursive: true });
	// The proof line (with the user's words) is the one the reader checks; the trace event mirrors it for the Traces tab.
	writeAddonEntry(base, name, on, { session: ids.session, trace: ids.trace, said: quoted }, () => {
		appendTraceEvent(traceDir, { trace: ids.trace, plan: GLOBAL_ID, actor: 'agent', session: ids.session, action: ADDON_SET_ACTION, target: `addon:${name}`, detail: `${on ? 'on' : 'off'}, the user said: ${quoted}` });
	});
} catch (err) {
	die(`${name} was not switched: ${errorMessage(err)}`, 1);
}
console.log(`${name} is ${on ? 'on' : 'off'} for this dashboard (trace ${ids.trace}); its data is kept either way`);
