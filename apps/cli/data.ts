#!/usr/bin/env bun
// The data folder's lifecycle (specs/core/data-lifecycle.md): search the Archived cards, rebuild the archive index, and prune history on the user's word.
//   bun $AGENT_PLANNER_HOME/apps/cli/data.ts archive (--plan <id> | --project <id>) [--search "<text>"] [--limit <n>] [--json]
//        (read only: the archived cards newest first, 20 by default, narrowed by a text over the index: id, title, kind, task, trace, outcome; the
//        total is printed; open one with pending.ts show-less tools: its file is done/<YYYY-MM>/<id>.md, or the dashboard's Archived list)
//   bun $AGENT_PLANNER_HOME/apps/cli/data.ts archive (--plan <id> | --project <id>) --rebuild-index --trace new
//        (writes done/index.jsonl again from the cards: the index is only a cache of them, nothing else changes)
//   bun $AGENT_PLANNER_HOME/apps/cli/data.ts prune --project <id> --older-than <N>m [--pictures-only] [--dry-run]
//        (--dry-run prints what would be removed, count and size, and is always allowed; a real prune needs the user's own words in the dashboard's
//        chat or session, exactly `prune <project> older than <N> months`, cited by the id of their message (--user-msg <id>), at most 30 minutes old and used once, or the user's click on the project
//        page's Prune control, which does not use this command; it also needs --trace <id|new> and a session id. --pictures-only removes only the
//        attachment folders of archived cards, their text stays)
//   bun $AGENT_PLANNER_HOME/apps/cli/data.ts repair-roll (--project <id> | --plan <id>) [--apply --trace new]
//        (one-off: rebuilds trace.jsonl and trace/<month>.jsonl by the end-month rule, a whole trace in the file of its last month, from every line they
//        hold, and puts history.jsonl's current-month lines back; a dry run by default that prints the per-file counts; --apply keeps a trace.bak-<time>
//        copy, checks the line count before and after, and writes with nothing else writing to the logs)
//   bun $AGENT_PLANNER_HOME/apps/cli/data.ts fold-resume (--plan <id> | --project <id>) [--dry-run] --trace new
//        (folds auto-saved resume docs older than 30 days in docs/archive/ into one doc per month, text kept; the PreCompact hook does it on its own)
// This CLI makes no network request and starts no process.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { claimPruneWords, pruneSentence } from '@agent-planner/core/domain/prune-gate.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';
import { pruneProject } from '@agent-planner/core/integrations/data-prune-project.ts';
import { rebuildArchiveIndex } from '@agent-planner/core/storage/archive-index.ts';
import { repairRolledLog } from '@agent-planner/core/storage/log-roll.ts';
import { rebalanceTraceLog } from '@agent-planner/core/storage/trace-roll.ts';
import { PRUNE_MONTHS_MAX } from '@agent-planner/core/storage/data-prune.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir, projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { foldResumeDocs } from '@agent-planner/core/storage/resume-fold.ts';
import { docsHomeOf, projectDocsDir } from '@agent-planner/core/storage/doc-store.ts';
import { PLAN_ID_RE, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { ledgerRuntimeFor } from '@agent-planner/core/storage/user-messages.ts';
import { requireCaller } from './src/cli-caller.ts';

const USAGE = 'usage: data.ts archive (--plan <id> | --project <id>) [--search "<text>"] [--limit <n>] [--json] | archive ... --rebuild-index --trace new | prune --project <id> --older-than <N>m [--pictures-only] [--dry-run] | repair-roll (--plan <id> | --project <id>) [--apply --trace new] | fold-resume (--plan <id> | --project <id>) [--dry-run] --trace new   (a real prune needs the user\'s own words or click: see the usage header; session: $CLAUDE_CODE_SESSION_ID or --session <id>)';

function fail(message: string, code = 1): never {
	console.error(message);
	process.exit(code);
}

const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const args = caller.args;

/** The folder of the plan or project the command names, and its id as the trace line names it. */
function scopeFolder(base: string): { folder: string; scope: string } {
	const project = flagValue(args, '--project');
	const plan = flagValue(args, '--plan');
	if ((project === undefined) === (plan === undefined)) fail(USAGE, 2);
	if (project !== undefined) {
		try {
			return { folder: projectDir(base, project), scope: `project:${project}` };
		} catch (err) {
			return fail(errorMessage(err), 2);
		}
	}
	if (!plan || !PLAN_ID_RE.test(plan)) return fail(`"${plan ?? ''}" is not a plan id`, 2);
	return { folder: extraPlanDir(base, plan), scope: plan };
}

/** `--older-than 3m` -> 3 (months only: the unit is explicit so a number alone is never read as days). */
function monthsOf(text: string | undefined): number {
	const match = /^(\d{1,3})m$/.exec(text ?? '');
	const months = match ? Number(match[1]) : 0;
	if (!months || months > PRUNE_MONTHS_MAX) return fail(`--older-than takes a number of months with an m, from 1m to ${PRUNE_MONTHS_MAX}m (got "${text ?? ''}")`, 2);
	return months;
}

try {
	const base = dataDir();
	if (command === 'archive') {
		const { folder, scope } = scopeFolder(base);
		if (!existsSync(folder)) fail(`no folder for ${scope}`);
		if (args.includes('--rebuild-index')) {
			const ids = requireCaller(caller);
			const count = rebuildArchiveIndex(path.join(folder, 'done'), path.basename(folder));
			appendTraceEvent(folder, { trace: ids.trace, plan: scope.startsWith('project:') ? scope : scope, actor: 'agent', session: ids.session, action: 'data.index', target: 'data', detail: `rebuilt done/index.jsonl: ${count} cards` });
			console.log(`rebuilt done/index.jsonl from the cards: ${count} indexed  (trace ${ids.trace})`);
		} else {
			const limit = Math.min(200, Math.max(1, Number(flagValue(args, '--limit') ?? 20) || 20));
			const store = createPendingStore({ root: folder, useDb: false });
			const page = store.archivePage({ offset: 0, limit, query: flagValue(args, '--search') ?? '' });
			store.close();
			if (args.includes('--json')) console.log(JSON.stringify({ total: page.total, items: page.items.map(({ id, kind, title, archivedAt, trace, task, outcome }) => ({ id, kind, title, archivedAt, trace, task, outcome })) }, null, 2));
			else {
				for (const item of page.items) console.log(`${item.archivedAt?.slice(0, 10) ?? '          '}  ${item.id}  ${item.kind}  ${item.outcome || '-'}  ${item.title}${item.trace ? `  trace ${item.trace}` : ''}`);
				console.log(page.total > page.items.length ? `${page.items.length} of ${page.total} shown (--limit to see more, --search to narrow)` : `${page.total} archived card(s)`);
			}
		}
	} else if (command === 'prune') {
		const project = flagValue(args, '--project');
		if (project === undefined) fail(USAGE, 2);
		const months = monthsOf(flagValue(args, '--older-than'));
		const picturesOnly = args.includes('--pictures-only');
		const dryRun = args.includes('--dry-run');
		if (!dryRun) {
			// A real prune: the session and trace ids, then the user's words, read from the ledger of THIS data folder only (never DASHBOARD_HOOK_STATE_DIR: a forged
			// ledger there could approve a prune). Nothing else allows it here (the page's click has its own route).
			const ids = requireCaller(caller);
			const msgId = flagValue(args, '--user-msg');
			if (msgId === undefined) {
				fail(`refused: a prune deletes history, so only the user can start it. Run it with --dry-run to see what it would remove, then ask the user to type exactly "${pruneSentence(project, months)}" in the chat or this session (or to press Prune on the project page), and pass the id of their message with --user-msg <id>. Nothing was removed.`, 3);
			}
			const allowed = claimPruneWords({ runtime: ledgerRuntimeFor(base), project, months, msgId });
			if (!allowed.ok) fail(`refused: ${allowed.reason}. Nothing was removed.`, 3);
			const report = pruneProject({ dataDir: base, projectId: project, months, picturesOnly, dryRun: false, by: 'words' });
			for (const line of report.lines) console.log(line);
			console.log(`pruned by the user's words  (trace ${ids.trace})`);
		} else {
			const report = pruneProject({ dataDir: base, projectId: project, months, picturesOnly, dryRun: true, by: 'words' });
			for (const line of report.lines) console.log(line);
			console.log(`dry run: nothing was removed (${report.total.bytes} bytes would be)`);
		}
	} else if (command === 'repair-roll') {
		// One-off: rebuilds trace.jsonl and trace/<month>.jsonl by the end-month rule (a whole trace in the file of its last month) from every line they
		// hold now, and puts history.jsonl's current-month lines back. Dry run by default; --apply keeps a .bak copy and checks the line count.
		const { folder, scope } = scopeFolder(base);
		const apply = args.includes('--apply') && !args.includes('--dry-run');
		const ids = apply ? requireCaller(caller) : null;
		const traceFile = path.join(folder, 'trace.jsonl');
		const backupDir = apply ? path.join(folder, `trace.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`) : '';
		// The plan is made and checked by a dry run first, so a count that does not add up refuses before any file is written. The counts are the roll's own
		// (they include a set-aside .migrating file and merge the copies a stop left), not a recount of the files.
		const planned = rebalanceTraceLog(traceFile, new Date(), { apply: false });
		if (planned.after + planned.duplicates !== planned.before) fail(`refused: the line count would change (${planned.before} before, ${planned.after} after, ${planned.duplicates} copies merged). Nothing was written.`, 4);
		const trace = apply ? rebalanceTraceLog(traceFile, new Date(), { apply, backupDir }) : planned;
		const before = trace.before;
		const files = Object.entries(trace.perFile).map(([key, count]) => `${key === 'live' ? 'trace.jsonl' : `trace/${key}.jsonl`}: ${count}`).join(', ');
		console.log(`trace: ${before} line(s) now; ${trace.moved} ${apply ? 'moved' : 'would move'} (${trace.woken} back into trace.jsonl)${trace.duplicates ? `, ${trace.duplicates} copy(ies) merged` : ''}; ${apply ? 'now' : 'after'}: ${files || 'no lines'}`);
		const history = repairRolledLog(path.join(folder, 'history.jsonl'), new Date(), apply);
		console.log(`history.jsonl: ${history.found} line(s) of this month in a rolled file; ${history.restored} ${apply ? 'written back' : 'would be written back'}`);
		if (apply && ids) appendTraceEvent(folder, { trace: ids.trace, plan: scope, actor: 'agent', session: ids.session, action: 'data.repair-roll', target: 'logs', detail: `rebuilt the trace files by the end-month rule; copy in ${path.basename(backupDir)}` });
		console.log(apply ? `repaired; the original files are kept in ${backupDir} (remove it once you have checked the result)` : 'dry run: nothing was changed (add --apply, with nothing writing to the logs, to repair)');
	} else if (command === 'fold-resume') {
		const { folder, scope } = scopeFolder(base);
		const docs = scope.startsWith('project:') ? projectDocsDir(base, scope.slice('project:'.length)) : docsHomeOf(base, scope).dir;
		const dry = args.includes('--dry-run');
		const archive = path.join(docs, 'archive');
		if (dry) {
			console.log(`dry run: ${existsSync(archive) ? 'would fold the auto resume docs older than 30 days in ' : 'no archive folder: '}${archive}`);
		} else {
			const ids = requireCaller(caller);
			const report = foldResumeDocs(archive);
			appendTraceEvent(folder, { trace: ids.trace, plan: scope, actor: 'agent', session: ids.session, action: 'data.fold', target: 'docs', detail: `folded ${report.folded.length} resume docs into ${report.months.length} month docs` });
			console.log(`folded ${report.folded.length} resume doc(s) into ${report.months.map((month) => `resume-auto-${month}.md`).join(', ') || 'nothing'}  (trace ${ids.trace})`);
		}
	} else {
		fail(USAGE, 2);
	}
} catch (err) {
	fail(errorMessage(err));
}
