// Reading dashboard comments (docs, task rows, findings, review items, the plan).
//   bun $AGENT_PLANNER_HOME/apps/cli/comments.ts list [--all] [--item <inbox item id>]
//   bun $AGENT_PLANNER_HOME/apps/cli/comments.ts reply <comment id> "<answer>" [--session <id>] [--trace <id>]
//        answers a comment as a reply threaded right under it (a direct note's answer; it never closes the comment)
//   (list) --dashboard <name>: read another dashboard on the machine's list instead (src/dashboard-flag.ts; refused on a command that changes something)
// Closing them (resolve / reject / followup, with evidence, a reason or a linked item) moved to apps/cli/close.ts; the old subcommands here only print
// where they went. Name the plan with `--plan <id>`. DASHBOARD_COMMENTS_PATH overrides the file (used by the tests).

import './src/dashboard-flag.ts';
import { activeCommentsPath, activePlanDir, activePlanId, activeRepoRoot } from './src/plan-arg.ts';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { appendFileSync } from 'node:fs';
import { REPLY_TEXT_MAX, describeTarget, outcomeOf, replyRecord } from '@agent-planner/core/storage/comments-core.ts';
import { CliError, isCloseKind, itemScope, loadComments } from './src/comment-close.ts';
import { requireCaller } from './src/cli-caller.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { planFileRel } from '@agent-planner/core/storage/plans.ts';
import { listField, objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { parseCaller } from '@agent-planner/core/domain/trace.ts';

const planDir = activePlanDir;
const commentsPath = activeCommentsPath;

/** The parts of state.json a comment target is described from. */
type TargetState = Parameters<typeof describeTarget>[1];

function loadState(): TargetState {
	let state: Record<string, unknown> | null;
	try {
		state = objectFields(JSON.parse(readFileSync(path.join(planDir, 'state.json'), 'utf8')));
	} catch {
		return {};
	}
	// A file that holds no object (JSON null) or no lists describes no task and no finding, like a missing one. The entries are trusted:
	// state.json is written by plan.ts and the main session (specs/core/data-and-inbox.md).
	return { tasks: listField(state?.tasks) as TargetState['tasks'], findings: listField(state?.findings) as TargetState['findings'] };
}

function loadPlanLines(): string[] | null {
	try {
		const rel = planFileRel(planDir);
		const repoRoot = activeRepoRoot;
		return rel ? readFileSync(path.join(repoRoot, rel), 'utf8').split('\n') : null;
	} catch {
		return null;
	}
}

const [command, ...rawArgs] = process.argv.slice(2);
const args = parseCaller(rawArgs).args;

// Forwarding stub (one release): the closing commands live in close.ts.
if (isCloseKind(command)) {
	console.error(`comments.ts ${command} moved to close.ts: ${cliCommand('close', activePlanId)} ${command} ${rawArgs.join(' ')}`.trim());
	process.exit(2);
}

try {
	if (command === 'reply') {
		const [id, text] = args;
		if (!id || !text?.trim()) throw new CliError('usage: comments.ts reply <comment id> "<your answer>" [--plan <id>] [--session <id>] [--trace <id>]', 2);
		if (text.length > REPLY_TEXT_MAX) throw new CliError(`the answer is ${text.length} characters: at most ${REPLY_TEXT_MAX} (put the detail in a doc and link it)`, 2);
		const comment = loadComments(commentsPath).find((entry) => entry.id === id);
		if (!comment) throw new CliError(`unknown comment id: ${id} (comments.ts list --all)`);
		const { session, trace } = requireCaller(parseCaller(rawArgs), comment.trace || undefined, comment.id);
		appendFileSync(commentsPath, `${JSON.stringify(replyRecord({ comment: id, text, by: session, at: new Date().toISOString(), trace }))}\n`);
		appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'comment.reply', target: comment.doc, detail: text.replace(/\s+/g, ' ').slice(0, 190) });
		console.log(`replied under comment ${id}  (trace ${trace})`);
		process.exit(0);
	}
	if (command !== 'list') throw new CliError('usage: comments.ts list [--all] [--item <inbox item id>] | reply <comment id> "<answer>"   (to close comments: close.ts resolve|reject|followup)', 2);
	const { rest, belongs } = itemScope(args, { planDir, comments: loadComments(commentsPath) });
	const showAll = rest.includes('--all');
	const state = loadState();
	const planLines = loadPlanLines();
	const comments = loadComments(commentsPath).filter((comment) => belongs(comment) && (showAll || comment.status === 'open'));
	if (comments.length === 0) console.log(showAll ? 'No comments.' : 'No open comments.');
	for (const comment of comments) {
		const isState = comment.doc.startsWith('state:') || comment.doc.startsWith('plan:');
		console.log(`[${outcomeOf(comment)}] ${comment.id}  ${comment.doc}${isState || comment.whole ? '' : `  block ${comment.block}${Number.isInteger(comment.row) ? ` row ${comment.row}` : ''}`}  ${comment.at}${comment.trace ? `  trace ${comment.trace}` : ''}`);
		if (comment.whole) console.log('  on: the whole document');
		else if (isState) console.log(`  on: ${describeTarget(comment.doc, state, planLines)}`);
		else if (comment.quote) console.log(`  on: "${comment.quote}"`);
		if (comment.text) console.log(`  ${comment.text.replace(/\n/g, '\n  ')}`);
		// Screenshots the user attached: real files (view them with the Read tool).
		for (const name of comment.images ?? []) console.log(`  screenshot: ${path.join(path.dirname(commentsPath), 'comment-images', comment.id, name)}`);
		for (const line of comment.evidence ?? []) console.log(`  evidence: ${line}`);
		if (comment.followItem) console.log(`  follow-up item: ${comment.followItem}`);
		if (comment.resolution) console.log(`  -> ${comment.resolution}`);
		for (const reply of comment.replies ?? []) console.log(`  reply (${reply.by || 'agent'}): ${reply.text.replace(/\n/g, '\n    ')}`);
	}
} catch (err) {
	if (!(err instanceof CliError)) throw err;
	console.error(err.message);
	process.exit(err.code);
}
