#!/usr/bin/env bun
// The archive (specs/core/archive.md): what moved to the archive, what would, and moving an item back. Everything in the latest active month of a project
// (the month that ends at its last activity) stays live; older finished tasks, done plans and archived cards go to the month of their own last change.
// Nothing is deleted. The server runs the card part at its start and once a day; the board part (plan.json is the agents' file) runs here and in `plan.ts archive`.
//   bun $AGENT_PLANNER_HOME/apps/cli/archive.ts status [--plan <id> | --project <id>]
//        (read only: per kind and month, what the next run would move, and each group's last activity and window)
//   bun $AGENT_PLANNER_HOME/apps/cli/archive.ts run [--dry-run] [--plan <id> | --project <id>] --trace <id|new>
//        (moves it; --dry-run is the same as status; a second run moves nothing; every group that moved something gets a trace line)
//   bun $AGENT_PLANNER_HOME/apps/cli/archive.ts list [--month YYYY-MM] [--plan <id> | --project <id>]
//        (read only: what the archive holds, oldest month first)
//   bun $AGENT_PLANNER_HOME/apps/cli/archive.ts restore <id> [--plan <id> | --project <id>] --trace <id|new>
//        (a task gets its full rows back on the board, a card goes back to Pending review; name the plan when the id is archived in more than one)
// This CLI makes no network request and starts no process.

import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';
import { type ArchiveReport, archiveAll, archiveGroup, archiveGroups, listArchived, restoreArchived } from '@agent-planner/core/storage/archive.ts';
import { isMonth } from '@agent-planner/core/storage/archive-index.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { requireCaller } from './src/cli-caller.ts';

const USAGE = 'usage: archive.ts status [--plan <id> | --project <id>] | run [--dry-run] [--plan <id> | --project <id>] --trace <id|new> | list [--month YYYY-MM] [--plan <id> | --project <id>] | restore <id> [--plan <id> | --project <id>] --trace <id|new>   (session: $CLAUDE_CODE_SESSION_ID or --session <id>)';

function fail(message: string, code = 1): never {
	console.error(message);
	process.exit(code);
}

const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const args = caller.args;
const only = flagValue(args, '--plan') ?? flagValue(args, '--project') ?? '';

/** `kind month: n` lines of a report, oldest month first. */
function summary(report: ArchiveReport): string[] {
	const counts = new Map<string, number>();
	for (const move of report.moves) counts.set(`${move.month}  ${move.kind}`, (counts.get(`${move.month}  ${move.kind}`) ?? 0) + 1);
	return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, count]) => `  ${key}: ${count}`);
}

function printGroup(group: string, report: ArchiveReport, verb: string): number {
	if (!report.lastActivity) {
		console.log(`${group}: no activity, nothing is archivable`);
		return 0;
	}
	console.log(`${group}: last activity ${report.lastActivity.slice(0, 10)}, everything from ${report.windowStart.slice(0, 10)} on stays live; ${report.moves.length ? `${verb} ${report.moves.length}` : 'nothing to move'}`);
	for (const line of summary(report)) console.log(line);
	for (const move of report.moves) console.log(`    ${move.kind} ${move.scope}/${move.id} -> ${move.month}${move.from ? ` (from ${move.from})` : ''}${move.title ? `  ${move.title}` : ''}`);
	if (report.conflicts.length) console.log(`  left in place (a different file has the same name there): ${report.conflicts.join(', ')}`);
	return report.moves.length;
}

try {
	const base = dataDir();
	if (command === 'status' || (command === 'run' && args.includes('--dry-run'))) {
		let total = 0;
		for (const { group, report } of archiveAll(base, { apply: false, only })) total += printGroup(group, report, 'would move');
		console.log(command === 'run' ? `dry run: nothing was moved (${total} would be)` : `${total} item(s) would move`);
	} else if (command === 'run') {
		const ids = requireCaller(caller);
		let total = 0;
		for (const group of archiveGroups(base)) {
			const report = archiveGroup(group, { only });
			const moved = printGroup(group.name, report, 'moved');
			total += moved;
			if (moved) {
				for (const scope of group.scopes) {
					const own = report.moves.filter((move) => move.scope === scope.id);
					if (own.length) appendTraceEvent(scope.folder, { trace: ids.trace, plan: scope.id, actor: 'agent', session: ids.session, action: 'archive.run', target: 'archive', detail: `moved ${own.length}: ${own.slice(0, 20).map((move) => `${move.kind} ${move.id} -> ${move.month}`).join(', ')}` });
				}
			}
		}
		console.log(`archived ${total} item(s)  (trace ${ids.trace})`);
	} else if (command === 'list') {
		const month = flagValue(args, '--month') ?? '';
		if (month && !isMonth(month)) fail(`--month takes YYYY-MM (got "${month}")`, 2);
		const rows = listArchived(base, month).filter((row) => !only || row.scope === only);
		for (const row of rows) console.log(`${row.month}  ${row.kind}  ${row.scope}  ${row.id}${row.title ? `  ${row.title}` : ''}`);
		console.log(`${rows.length} archived item(s)${month ? ` in ${month}` : ''}`);
	} else if (command === 'restore') {
		const id = args.find((arg, index) => !arg.startsWith('-') && !['--plan', '--project'].includes(args[index - 1] ?? ''));
		if (!id) fail(USAGE, 2);
		const ids = requireCaller(caller);
		const found = restoreArchived(base, id, only);
		if (!found.ok) fail(`refused: ${found.error}`);
		const group = archiveGroups(base).flatMap((entry) => entry.scopes).find((scope) => scope.id === found.scope);
		if (group) appendTraceEvent(group.folder, { trace: ids.trace, plan: found.scope, actor: 'agent', session: ids.session, action: 'archive.restore', target: 'archive', detail: `${found.kind} ${found.id} back live` });
		console.log(`restored ${found.kind} ${found.id} (${found.scope})  (trace ${ids.trace})${found.kind === 'task' ? '\nnote: the next run archives it again while its last change is older than the latest active month; a plan.ts change keeps it live' : ''}`);
	} else {
		fail(USAGE, 2);
	}
} catch (err) {
	fail(errorMessage(err));
}
