// One-time move to the unified documents (see docs.ts). Safe to run again: it only moves what is still in the old places.
//   bun $AGENT_PLANNER_HOME/apps/cli/migrate-docs.ts [--dry-run] --trace <id|new>
// What it does, per plan, into the docs home of its root plan (docsHomeOf): the root plan's own docs/, or, for a plan in a project, the
// project's projects/<id>/docs/, where a plan doc names its plan:
//   - plans/<id>/reports/*  ->  the docs home, as docs of kind `report` (with their images, history and archive); a report's task becomes the
//     doc's task target when the plan still has that task, else it follows the plan.
//   - a SUB plan's docs/ (decision docs and, as above, reports)  ->  its ROOT plan's docs home, following the task the sub plan hangs off
//     (`<root>:<parent task>`). A name already taken there gets the sub plan's id as a prefix.
//   - what has open comments is left where it is and listed: a comment lives in the plan it was written in, so resolve it first, then run again.
// Docs without metadata in a root plan stay as they are (they read as decision docs on the plan). Nothing is deleted.

import { existsSync, readFileSync, readdirSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { requireCaller } from './src/cli-caller.ts';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { DOC_NAME_RE, buildDoc, docFormat, docStem, headingTitle } from '@agent-planner/core/storage/docs-core.ts';
import { docFiles, docsHomeOf, moveDoc, planDir, taskIdsOf } from '@agent-planner/core/storage/doc-store.ts';
import { errorMessage, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import type { DocKind } from '@agent-planner/core/types/docs.ts';
import { splitFrontMatter, splitHtmlMeta } from '@agent-planner/core/storage/front-matter.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { listPlanIds, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';

const base = dataDir();
const caller = parseCaller(process.argv.slice(2));
const dryRun = caller.args.includes('--dry-run');
const { session, trace } = requireCaller(caller);

const REPORT_STEM_RE = /^[0-9]{8}-[0-9]{4}-[a-z0-9][a-z0-9-]{0,63}$/;
const openCommentTargets = (planId: string): Map<string, number> => {
	try {
		const comments = foldComments(readFileSync(path.join(planDir(base, planId), 'comments.jsonl'), 'utf8'));
		return comments.filter((comment) => comment.status === 'open').reduce((counts, comment) => counts.set(comment.doc, (counts.get(comment.doc) ?? 0) + 1), new Map<string, number>());
	} catch {
		return new Map();
	}
};

const moved: string[] = [];
const left: string[] = [];

function migrate({ planId, fromDir, kind, isReport, archived }: { planId: string; fromDir: string; kind: DocKind; isReport: boolean; archived: boolean }): void {
	const root = rootPlanOf(base, planId);
	const isSub = root !== planId;
	const home = docsHomeOf(base, root);
	const homeLabel = home.project ? `project ${home.project}` : root;
	const toDir = path.join(home.dir, archived ? 'archive' : '');
	const open = openCommentTargets(planId);
	const tasks = taskIdsOf(base, planId);
	for (const { name, file } of docFiles(fromDir)) {
		if (name === 'plan-status.md') continue;
		const stem = docStem(name);
		if (isReport && !REPORT_STEM_RE.test(stem)) continue;
		const comments = (open.get(name) ?? 0) + (isReport ? open.get(`report:${stem}`) ?? 0 : 0);
		if (isSub && comments) {
			left.push(`${planId}: ${name} has ${comments} open comment(s): resolve them, then run this again`);
			continue;
		}
		const raw = readFileSync(file, 'utf8');
		const format = docFormat(name);
		const parts = format === 'html' ? splitHtmlMeta(raw) : splitFrontMatter(raw);
		const fields = parts?.fields ?? {};
		const body = parts?.fields.title ? parts.body : raw.trim();
		if (!body) continue;
		// Only sub plan docs and reports change; a root plan's decision doc is already where it belongs.
		if (!isSub && !isReport) continue;
		const parentTask = isSub ? readPlanMeta(planDir(base, planId)).parentTask : '';
		const ownTask = fields.task && tasks.has(fields.task) ? `${planId}:${fields.task}` : '';
		const task = ownTask || (isSub && parentTask ? `${root}:${parentTask}` : '');
		let targetName = name;
		if (existsSync(path.join(toDir, name)) && path.resolve(toDir) !== path.resolve(fromDir)) targetName = `${planId}-${name}`;
		if (!DOC_NAME_RE.test(targetName) || existsSync(path.join(toDir, targetName))) {
			left.push(`${planId}: ${name} cannot move: ${targetName} is taken in ${homeLabel}'s docs`);
			continue;
		}
		moved.push(`${planId}: ${archived ? 'archive/' : ''}${name} -> ${homeLabel}${task ? ` (task ${task})` : home.project ? ` (plan ${root})` : ''}${targetName !== name ? ` as ${targetName}` : ''}`);
		if (dryRun) continue;
		let text: string;
		try {
			text = buildDoc({ title: fields.title || headingTitle(body) || stem, body, format, kind: isReport ? 'report' : kind, target: task ? 'task' : 'plan', task, plan: home.project && !task ? root : '', created: fields.created || new Date().toISOString(), edited: fields.edited || '', session: fields.session || '', trace: fields.trace || '' });
		} catch (error) {
			left.push(`${planId}: ${name}: ${errorMessage(error)}`);
			continue;
		}
		const result = moveDoc({ fromDir, toDir, name, toName: targetName });
		if (!result.ok) {
			left.push(`${planId}: ${name}: ${result.error}`);
			continue;
		}
		writeFileAtomic(path.join(toDir, targetName), text);
	}
}

for (const planId of listPlanIds(base)) {
	const dir = planDir(base, planId);
	const reportsDir = path.join(dir, 'reports');
	const isSub = rootPlanOf(base, planId) !== planId;
	migrate({ planId, fromDir: reportsDir, kind: 'report', isReport: true, archived: false });
	migrate({ planId, fromDir: path.join(reportsDir, 'archive'), kind: 'report', isReport: true, archived: true });
	if (isSub) {
		migrate({ planId, fromDir: path.join(dir, 'docs'), kind: 'decision', isReport: false, archived: false });
		migrate({ planId, fromDir: path.join(dir, 'docs', 'archive'), kind: 'decision', isReport: false, archived: true });
	}
	if (!dryRun) {
		for (const empty of [path.join(reportsDir, 'archive'), reportsDir]) {
			try {
				if (readdirSync(empty).length === 0) rmdirSync(empty);
			} catch {
				// not there, or not empty: leave it
			}
		}
	}
	if (!dryRun && moved.some((line) => line.startsWith(`${planId}:`))) {
		appendTraceEvent(dir, { trace, plan: planId, actor: 'agent', session, action: 'doc.migrate', target: `plan:${planId}`, detail: `${moved.filter((line) => line.startsWith(`${planId}:`)).length} doc(s) moved into the unified docs` });
	}
}

console.log(moved.length ? `${dryRun ? 'would move' : 'moved'} ${moved.length}:\n${moved.map((line) => `  ${line}`).join('\n')}` : 'nothing to move.');
if (left.length) console.log(`left in place ${left.length}:\n${left.map((line) => `  ${line}`).join('\n')}`);
