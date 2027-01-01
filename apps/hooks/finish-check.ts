#!/usr/bin/env bun
// Claude Code Stop hook: when a registered main session finishes a turn, check that the dashboard was cleaned up over the plans it handles
// (mainSessionFor), and if not, ask it once to do so. Every other session, and anything unrecognised, exits silently; it never acts by
// itself, it only prints a reason. The leftovers it raises, which block and which only warn, and its loop guard: specs/core/daemon-and-hooks.md,
// "Finish check".
// DASHBOARD_HOOK_STATE_DIR / DASHBOARD_PLANS_BASE / DASHBOARD_REPO_ROOT override locations (tests).

import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { readJsonFile, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import path from 'node:path';
import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { globalPickupFor } from './src/global-items.ts';
import { readHookInput } from './src/hook-input.ts';
import type { ReviewItem } from '@agent-planner/core/types/review-items.ts';
import { parseItem } from '@agent-planner/core/storage/pending-core.ts';
import { type AgentsCache, loadDrift, loadProjectOwnDrift } from '@agent-planner/core/domain/plan-drift.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { isStuck, minutesSince, workingByItem } from '@agent-planner/core/domain/working.ts';
import { dataDir, projectDir, projectOfScope, projectScope } from '@agent-planner/core/storage/locations.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { GLOBAL_ID, planFileRel, planPaths } from '@agent-planner/core/storage/plans.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { hintDirOf, hookProbe, sessionScope } from './src/scope.ts';
import { verifyLines } from './src/verify-lines.ts';
import { closablePeerLeftovers, readAutopilot, reopenedLines, writeAllDoneSummary } from './src/addons/installed.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';

const stateDir = runtimeDir();
const plansBase = dataDir();
const repoRoot = homeRepo();
const seenPath = path.join(stateDir, '.finish-seen.json');
// `plan.ts set` writes the manifest and state.json first and the plan markdown a moment later, so a small gap is normal, not a leftover.
const PLAN_EDIT_GRACE_MS = 60 * 1000;

/** One thing left on the dashboard: the key it is remembered by, the line that names it, and whether it only warns (board drift). */
interface Leftover {
	key: string;
	line: string;
	warn?: boolean;
}

const mtime = (file: string): number | null => {
	try {
		return statSync(file).mtimeMs;
	} catch {
		return null;
	}
};

// A plan's folder, or a project's (`project:<id>`: its own review items, from comments on its project-wide docs; it has no board).
function folderOf(scope: string): { root: string; stateDir: string; commentsPath: string } {
	const project = projectOfScope(scope);
	if (!project) return planPaths(plansBase, scope);
	const root = projectDir(plansBase, project);
	return { root, stateDir: root, commentsPath: path.join(root, 'comments.jsonl') };
}

// Shared by every plan this stop checks: they are mostly handled by one session, whose subagents are then listed once.
const agentsCache: AgentsCache = new Map();

function leftovers(planId: string): Leftover[] {
	const paths = folderOf(planId);
	const found: Leftover[] = [];

	const comments = foldComments((() => { try { return readFileSync(paths.commentsPath, 'utf8'); } catch { return ''; } })()).filter((entry) => entry.status === 'open');
	const openNested = (item: ReviewItem) => commentsOfItem(comments, item);
	const inPickup = new Set<string>();
	// An item the main session marked as picked up (`pending.ts pickup`) is being worked on: not a leftover yet.
	try {
		const names = readdirSync(path.join(paths.root, 'pickup')).filter((entry) => entry.endsWith('.md')).sort();
		// The trace is read for its markers only when there is an item they could be on.
		const working = workingByItem(names.length ? readTraceEvents(paths.root, { limit: 10000 }) : []);
		for (const name of names) {
			const item = parseItem(name.slice(0, -3), readFileSync(path.join(paths.root, 'pickup', name), 'utf8'));
			const marker = item ? working.get(item.id) : undefined;
			if (item) for (const comment of commentsOfItem(comments, item)) inPickup.add(comment.id);
			if (item && item.outcome === 'user-complete') found.push({ key: `complete:${item.id}`, line: `- the USER MARKED ${item.id} COMPLETE (${item.title}${item.reason ? `: "${item.reason}"` : ''}): nothing to change. Check it and archive it: \`${cliCommand('pending', planId)} done ${item.id}\`` });
			else if (item && (!marker || isStuck(marker))) found.push({ key: `pickup:${item.id}${marker ? ':stuck' : ''}`, line: `- ${marker ? `STUCK in PICKUP (picked up ${minutesSince(marker.at)} min ago, no activity for ${minutesSince(marker.lastActivityAt)} min)` : 'in PICKUP'}: ${item.id} (${item.title}${item.trace ? `, trace ${item.trace}` : ''})${openNested(item).length ? `, open comments nested in it: ${openNested(item).map((comment) => comment.id).join(', ')}` : ''}. If you handled it: answer each nested comment (\`${cliCommand('close', planId)} resolve <comment id> "<note>" --evidence "<proof>"\`, \`reject <comment id> --reason "<why>"\`, \`followup <comment id> --to <item id>\`; several comment ids share one call and one target), then close the item with its report: \`${cliCommand('close', planId)} done ${item.id}\` (when every comment gets the same answer, \`resolve|reject|followup ${item.id} ...\` does both at once); if not, handle it now.` });
		}
	} catch {
		// no pickup folder
	}

	// Comments nested in an item that is in pickup are closed together with that item (listed on its line above).
	for (const comment of comments.filter((entry) => !inPickup.has(entry.id))) {
		found.push({ key: `comment:${comment.id}`, line: `- OPEN comment ${comment.id}${comment.trace ? ` [trace ${comment.trace}]` : ''} on ${comment.doc}: "${comment.text.slice(0, 80)}". If handled run \`${cliCommand('close', planId)} resolve ${comment.id} "<what you did>" --evidence "<proof>"\` (or \`reject ${comment.id} --reason "<why>"\`, \`followup ${comment.id} --to <item id>\`).` });
	}

	const planFile = planFileRel(paths.root);
	const planTime = planFile ? mtime(path.join(repoRoot, planFile)) : null;
	const boardTime = Math.max(mtime(path.join(paths.stateDir, 'state.json')) ?? 0, mtime(path.join(paths.stateDir, 'plan.json')) ?? 0);
	if (planTime && boardTime && planTime - boardTime > PLAN_EDIT_GRACE_MS) {
		found.push({ key: `state-stale:${Math.floor(planTime)}`, line: `- ${planFile} was edited after state.json/plan.json: update the dashboard task board (\`${cliCommand('plan', planId)} set|log ... --trace <id of the work you are finishing>\`, or state.json).` });
	}
	// Most drift is read from subagent and peer transcripts that can lag the real work, so it only warns. A task "running" with no update and no
	// active subagent for hours is no lag, and sessions skipped it as a warning (harness eval drift-before-stop), so it blocks once.
	// A finished peer still open is raised once, by owner (closablePeerLeftovers), not with the plan's drift: its plan may have a session that still
	// reads as alive, so the plan is not in its opener's scope.
	// A project's own tasks are checked only for a waiting-user task with no live card (it has no subagents or peers to compare).
	const ownProject = projectOfScope(planId);
	for (const drift of (ownProject ? loadProjectOwnDrift({ projectId: ownProject, base: plansBase }) : loadDrift({ planId, planDir: paths.root, stateDir, agentsCache }).filter((finding) => finding.kind !== 'peer-finished'))) found.push({ warn: drift.kind !== 'stale-running', key: `drift:${drift.kind}:${drift.task}`, line: `- BOARD DRIFT: ${drift.text}. Fix: \`${drift.fix}\`` });
	// A card waiting on the user only warns: the user may not answer for a while, and the main session can do nothing until then.
	if (!projectOfScope(planId)) for (const verify of verifyLines(planId, paths.root)) found.push({ warn: verify.kind === 'waiting', key: verify.key, line: `- ${verify.text}` });
	// A choice the user reopened: its card is back in pending/ and the session must undo what followed. It blocks the stop once.
	const ofProject = projectOfScope(planId);
	const project = ofProject || projectOf(plansBase, planId);
	if (project) {
		const reading = readAutopilot({ stateDir, dataDir: plansBase, projectId: project });
		for (const line of reopenedLines(reading, ofProject ? project : planId, paths.root)) found.push({ key: line.key, line: `- ${line.text}` });
	}
	return found;
}

// Global items the user moved to pickup (see apps/hooks/src/global-items.ts): left over only while this session has to act on them.
function globalLeftovers(planIds: string[], sessionId: string): Leftover[] {
	return globalPickupFor(plansBase, planIds, sessionId).filter((entry) => entry.needsAction).map(({ item, working: marker }) => (item.outcome === 'user-complete'
		? { key: `global-complete:${item.id}`, line: `- the USER MARKED the GLOBAL item ${item.id} COMPLETE (${item.title}): nothing to change. Check it and archive it: \`${cliCommand('pending', GLOBAL_ID)} done ${item.id}\`` }
		: { key: `global-pickup:${item.id}${marker ? ':stuck' : ''}`, line: `- ${marker ? 'STUCK in' : 'GLOBAL item in'} PICKUP: ${item.id} (${item.title}${item.trace ? `, trace ${item.trace}` : ''}). Claim it (\`${cliCommand('pending', GLOBAL_ID)} pickup ${item.id} --note "..."\`), answer each comment (\`${cliCommand('close', GLOBAL_ID)} resolve <comment id> "<note>" --evidence "<proof>"\`, \`reject <comment id> --reason "<why>"\`), then close it: \`${cliCommand('close', GLOBAL_ID)} done ${item.id}\` (another plan's main session may hold it: then leave it).` }));
}

try {
	const input = readHookInput();
	if (!input) process.exit(0);
	const sessionId = input.sessionId;
	if (!sessionId || input.stopHookActive) process.exit(0);

	const registry = readRegistry(stateDir);
	const scope = sessionScope(plansBase, registry, sessionId, hookProbe(plansBase, sessionId, hintDirOf(input.transcriptPath)));
	const { role } = scope;
	// The plans it handles, then (for a project's main session) the project's own items.
	const checked = [...scope.plans, ...(role?.kind === 'project' ? [projectScope(role.id)] : [])];
	const [first, ...rest] = checked;
	if (!role || !first) process.exit(0);

	// Every plan it handles. A plan session's own plan keeps plain keys; every other plan (a sub plan, a plan of the project) is named by its id
	// in the key and the line, because item ids repeat from plan to plan.
	const own = (plan: string) => role.kind === 'plan' && plan === role.id;
	const label = (plan: string) => (projectOfScope(plan) ? `project ${projectOfScope(plan)}` : `${rootPlanOf(plansBase, plan) === plan ? 'plan' : 'sub plan'} ${plan}`);
	const named = (plan: string): Leftover[] => leftovers(plan).map((entry) => (own(plan) ? entry : { ...entry, key: `${plan}:${entry.key}`, line: `${entry.line} (${label(plan)})` }));
	// Autopilot's "all done" card (specs/addons/autopilot.md, "The session summary"): the project's last open task is done. It is no leftover: it is
	// filed once per all-done state and one line says so.
	const ownerProject = role.kind === 'project' ? role.id : projectOf(plansBase, role.id);
	let allDoneLine = '';
	if (ownerProject) {
		try {
			const summary = writeAllDoneSummary({ dataDir: plansBase, stateDir, projectId: ownerProject, repoRoot });
			if (summary) allDoneLine = `[dashboard] Every task of project ${ownerProject} is done: session summary ${summary.item} written to the inbox of ${summary.plan === ownerProject ? `project ${ownerProject}` : `plan ${summary.plan}`}.`;
		} catch {
			// a failed card never blocks a stop
		}
	}
	const found = [...named(first), ...globalLeftovers(scope.plans, sessionId), ...rest.flatMap(named), ...closablePeerLeftovers(registry, role, plansBase)];
	if (found.length === 0) {
		if (allDoneLine) console.log(JSON.stringify({ systemMessage: allDoneLine }));
		process.exit(0);
	}

	// Written by this hook only: session id -> the keys it raised. A file that holds no object (JSON null, a list) starts afresh, like a missing one.
	const seen = jsonObject(readJsonFile(seenPath, {})) ?? {};
	const raised = seen[sessionId];
	const already = new Set<unknown>(Array.isArray(raised) ? raised : []);
	const fresh = found.filter((entry) => !already.has(entry.key));
	if (fresh.length === 0) {
		if (allDoneLine) console.log(JSON.stringify({ systemMessage: allDoneLine }));
		process.exit(0);
	}
	// Remember what was raised: at most 200 keys per session and 50 sessions, oldest dropped first.
	const next = { ...seen };
	delete next[sessionId];
	next[sessionId] = [...already, ...fresh.map((entry) => entry.key)].slice(-200);
	const trimmed = Object.fromEntries(Object.entries(next).slice(-50));
	mkdirSync(stateDir, { recursive: true });
	writeFileAtomic(seenPath, `${JSON.stringify(trimmed)}\n`);

	// Lag-prone drift and a card waiting on the user are only warnings (the reminder hook shows both on every prompt). Everything else, a stale
	// running task included, is a blocking cleanup.
	const blocking = fresh.filter((entry) => !entry.warn);
	const warnings = fresh.filter((entry) => entry.warn);
	const output: { decision?: 'block'; reason?: string; systemMessage?: string } = {};
	if (blocking.length) {
		output.decision = 'block';
		// Sessions answered a stale task with "I did not work on it, so I leave it" (harness eval drift-before-stop): "running" with nobody on it is
		// false either way, and `set pending` is always open to them.
		const staleDrift = blocking.some((entry) => entry.key.includes('drift:stale-running:'));
		output.reason = [
			`[dashboard cleanup: ${role.kind} "${role.id}"] Before you finish, these are still open on the dashboard:`,
			...blocking.map((entry) => entry.line),
			staleDrift ? `BOARD DRIFT: never leave a stale running task as it is: nobody is on it, so "running" is false. Read its code and run its test: done means \`plan.ts finish <task> '<evidence>'\`, yours now means \`plan.ts start <task>\`, anything else (not sure, someone else's) means \`plan.ts set <task> pending '<why>'\`.` : '',
			'Clean up what you actually handled. If you are deliberately leaving something, say so in one line and stop: you will not be asked again about these items.',
		].filter(Boolean).join('\n');
	}
	if (warnings.length) output.systemMessage = ['[dashboard] Board warnings (not blocking, fix them before you finish):',...warnings.map((entry) => entry.line)].join('\n');
	if (allDoneLine) output.systemMessage = [output.systemMessage, allDoneLine].filter(Boolean).join('\n');
	console.log(JSON.stringify(output));
} catch {
	// never block a stop because of a hook bug
}
