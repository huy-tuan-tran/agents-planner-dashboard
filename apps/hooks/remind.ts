#!/usr/bin/env bun
// Claude Code UserPromptSubmit hook: after each user message, remind the main session of every plan it handles (mainSessionFor) to keep
// the dashboard in sync; stdout becomes extra context. Silent on any error, so it never blocks a prompt. Who sees what (the role block, the
// takeover hint, dispatched workers, peer links) and the files it writes: specs/core/daemon-and-hooks.md, "Sync reminder hook", and specs/core/workflow.md,
// step 1.
//   bun $AGENT_PLANNER_HOME/apps/hooks/remind.ts --summarize "<why>" [--session <id>]   (writes the Session summary card, or updates the open one, while autopilot is on; no pause, no resume note)
//
//   bun $AGENT_PLANNER_HOME/apps/hooks/remind.ts --register-main [--plan <id> | --project <id>] [--force] [<session-id>]
//   bun $AGENT_PLANNER_HOME/apps/hooks/remind.ts --status
//   bun $AGENT_PLANNER_HOME/apps/hooks/remind.ts --note "<open promises, the next step>" [--session <id>]   (the main session's own line for its
//                                                       next resume doc, src/resume-doc.ts; "" clears it)
//   bun $AGENT_PLANNER_HOME/apps/hooks/remind.ts --pause "<why>" [--session <id>]   (the user asked to pause: keeps the resume note and, while autopilot
//                                                       is on, files the Session summary card; specs/addons/autopilot.md, "The session summary")
//   bun $AGENT_PLANNER_HOME/apps/hooks/remind.ts --resummarize <item> [--session <id>]   (renders a Session summary card again, in place, in today's layout, and folds in the other unread
//                                                       summary cards of its autopilot session (each archived as merged): only while it is still in Pending review and of kind summary;
//                                                       it keeps the id and trace; the main session's project is the one it reads)
//   bun $AGENT_PLANNER_HOME/apps/hooks/remind.ts --complete-summary <item> --result-file <path>   (closes a Session summary card the user pressed Complete session on,
//                                                       with the wrap-up result as its Results; refused without the user's click, and while a wrap-up task or card is still open)
//   bun $AGENT_PLANNER_HOME/apps/hooks/remind.ts --lessons --since <iso> [--session <id>]   (prints the lessons logged in the window as JSON, duplicates grouped,
//                                                       the ones a merge is recorded as fixing marked; reads only: the Complete session wrap-up's lessons step)
//
// Session id defaults to $CLAUDE_CODE_SESSION_ID. DASHBOARD_HOOK_STATE_DIR overrides the state folder, CLAUDE_PROJECTS_DIR the transcript
// location (tests).

import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { cliCommand, hookCommand } from '@agent-planner/core/domain/commands.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { flagValue } from '@agent-planner/core/domain/cli-args.ts';
import { lessonResultLine } from '@agent-planner/core/domain/lesson-window.ts';
import { completeSummaryCard, windowLessons } from '@agent-planner/core/integrations/session-summary-write.ts';
import { globalPickupFor } from './src/global-items.ts';
import { isHeadlessSession, readHookInput, type HookInput } from './src/hook-input.ts';
import { parseItem } from '@agent-planner/core/storage/pending-core.ts';
import { type AgentsCache, driftLines, loadDrift, loadProjectOwnDrift } from '@agent-planner/core/domain/plan-drift.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { isStuck, minutesSince, workingByItem } from '@agent-planner/core/domain/working.ts';
import { isAddonOnIn } from '@agent-planner/core/domain/addon-switch.ts';
import { dataDir, defaultPlanId, projectDir, projectOfScope, projectRoot, projectScope } from '@agent-planner/core/storage/locations.ts';
import { plansOwnedBy, rootPlanOf, subplanMainRefusal } from '@agent-planner/core/storage/subplans.ts';
import { GLOBAL_ID, PLAN_ID_RE, listPlanIds, planFileRel, planPaths } from '@agent-planner/core/storage/plans.ts';
import { sessionRepo } from '@agent-planner/core/storage/project-repos.ts';
import { PROJECT_ID_RE, listProjectIds, projectExists, projectOf, readProject } from '@agent-planner/core/storage/projects.ts';
import { recordMainTranscript, SESSION_ID_RE, isWorkerPrompt, mainSessionFor, mainSessionLiveness, planRegistration, projectRegistration, readRegistry, rolesOf, transcriptMtime, updateRegistry } from '@agent-planner/core/storage/sessions.ts';
import { readJsonFile, writeFileAtomic, errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import { improvementsLine, planSessionLines, projectDocLines, projectLeadLine, type HookView, countMd } from './src/project-lines.ts';
import { verifyLines } from './src/verify-lines.ts';
import { autopilotExpiredLine, autopilotOnLine, closeLines, peerReminderLine, readAutopilot, reopenedLines, resumeLine, resummarizeSessionSummary, writeSessionSummary } from './src/addons/installed.ts';
import { peerCounts as peerStillCounts, unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { findPeerOfSession, linkPeerSession, markPeerTasksRunning, parkEarlyLink, promptClues, sessionFacts, tracePeerLink, type LinkResult } from '@agent-planner/core/integrations/peer-link.ts';
import { hintDirOf, hookProbe, sessionScope } from './src/scope.ts';
import { clearStaleChatHosts, legacyChatHostRefusal } from '@agent-planner/core/integrations/daemon.ts';
import type { LivenessProbe, MainSessionOwner, OwnerLookup, PeerEntry, RegistrationResult, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { placeOfThisProcess } from './src/terminal-switch.ts';
import { writeResumeNote } from '@agent-planner/core/storage/resume-note.ts';
import { recordPrompt } from './src/user-message.ts';

const plansBase = dataDir();
const stateDir = runtimeDir();
const lastSeenPath = path.join(stateDir, '.last-seen.json');
const MAX_WORKER_MARKERS = 200;

const planIds = () => listPlanIds(plansBase);
const rolesSeenPath = path.join(stateDir, '.remind-roles.json');
const takeoverSeenPath = path.join(stateDir, '.remind-takeover.json');
const autopilotExpiredSeenPath = path.join(stateDir, '.remind-autopilot-expired.json');
// A reminder is about a plan, or (its compact part only) about a project's own review items: `project:<id>`.
const planDir = (id: string): string => (projectOfScope(id) ? projectDir(plansBase, projectOfScope(id)) : planPaths(plansBase, id).root);
const planFlag = (id: string): string => (projectOfScope(id) ? ` --project ${projectOfScope(id)}` : ` --plan ${id}`);
// Shared by every plan one reminder covers: they are mostly handled by one session, whose subagents are then listed once.
const agentsCache: AgentsCache = new Map();

const lastActivityOf = (sessionId: string, hintDir?: string): number | null => transcriptMtime(sessionId, { hintDir });

/** The session's repo folder when it is one of the repos of the project the registration is for (the plan's project, or the project itself). */
function listedRepoFolderOf(project: string): string | null {
	const repos = project ? readProject(plansBase, project)?.repos : undefined;
	return repos ? (sessionRepo(repos)?.path ?? null) : null;
}

async function registerMain(args: string[]): Promise<void> {
	// A dashboard chat session is registered by its chat host (with the host's pid); registering it from inside would drop that pid.
	if (isHeadlessSession()) {
		console.error('this is a dashboard chat session: its chat host registers it as the main session; nothing to do here');
		process.exit(1);
	}
	// A main session acts on the user's approvals, so a delegated one never becomes it, whatever `--force` says.
	const delegated = delegateRefusal('registers as a main session', { runtime: stateDir });
	if (delegated) {
		console.error(delegated);
		process.exit(1);
	}
	const projectId = flagValue(args, '--project');
	if (projectId !== undefined && flagValue(args, '--plan') !== undefined) {
		console.error('name one owner: --register-main --plan <id> (a plan session) or --project <id> (a project\'s main session)');
		process.exit(2);
	}
	const planId = projectId === undefined ? (flagValue(args, '--plan') ?? defaultPlanId()) : null;
	if (projectId === undefined && !planId) {
		console.error(`name the plan or the project: --register-main --plan <id> | --project <id> (plans: ${planIds().join(', ') || 'none yet: an agent session creates one with plans.ts create'}; projects: ${listProjectIds(plansBase).join(', ') || 'none'})`);
		process.exit(2);
	}
	const positional = args.filter((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--plan' && args[index - 1] !== '--project');
	const sessionId = positional[0] || process.env.CLAUDE_CODE_SESSION_ID;
	let owner: MainSessionOwner;
	if (projectId !== undefined) {
		if (!PROJECT_ID_RE.test(projectId) || !projectExists(plansBase, projectId)) {
			console.error(`unknown project "${projectId}" (known: ${listProjectIds(plansBase).join(', ') || 'none: create one with projects.ts create'})`);
			process.exit(2);
		}
		owner = { kind: 'project', id: projectId };
	} else {
		if (!planId || !PLAN_ID_RE.test(planId) || !planIds().includes(planId)) {
			console.error(`unknown plan "${planId}" (known: ${planIds().join(', ')})`);
			process.exit(2);
		}
		const refusal = subplanMainRefusal(plansBase, planId);
		if (refusal) {
			console.error(refusal);
			process.exit(1);
		}
		owner = { kind: 'plan', id: planId };
	}
	// A session registers itself only: naming another session id would let an agent make a session it types into the project's main session, whose prompts the ledger records as the user's.
	// Fails closed: a named session id is accepted only from inside that very session (CLAUDE_CODE_SESSION_ID set and equal).
	if (positional[0] && positional[0] !== process.env.CLAUDE_CODE_SESSION_ID) {
		console.error('a session registers itself: run this from the session that is to be the main session, without another session id (or with its own, $CLAUDE_CODE_SESSION_ID)');
		process.exit(1);
	}
	if (!sessionId || !SESSION_ID_RE.test(sessionId)) {
		console.error('no valid session id: run this from the Claude session (CLAUDE_CODE_SESSION_ID) or pass the id');
		process.exit(1);
	}
	// A chat host that died leaves its pid registered; a socket that refuses clears it, so a reused pid cannot block the takeover.
	await clearStaleChatHosts(stateDir);
	// A chat host from before projects would drop this entry with its next registry write.
	const legacyHost = owner.kind === 'project' ? await legacyChatHostRefusal(stateDir) : null;
	if (legacyHost) {
		console.error(legacyHost);
		process.exit(1);
	}
	const planProject = owner.kind === 'plan' ? projectOf(plansBase, owner.id) : '';
	let result: RegistrationResult | undefined;
	// Under the registry lock, so two sessions registering two plans at once both stick.
	updateRegistry(stateDir, (registry) => {
		const request = {
			registry,
			sessionId,
			...placeOfThisProcess(),
			cwd: listedRepoFolderOf(owner.kind === 'project' ? owner.id : planProject),
			force: args.includes('--force'),
			lastActivityOf: (id: string) => lastActivityOf(id),
			// A --force move may not leave an owner whose peers still have work left in plan.json.
			peerCounts: (peer: PeerEntry) => peerStillCounts(peer, unfinishedTasksOnDisk(plansBase)),
		};
		result = owner.kind === 'project' ? projectRegistration({ ...request, projectId: owner.id }) : planRegistration({ ...request, planId: owner.id, project: planProject || null });
		return result.ok ? result.registry : null;
	});
	// updateRegistry runs the callback once under the registry lock (or throws), so the result is there.
	if (!result) {
		console.error('the session registry was not read');
		process.exit(1);
	}
	if (!result.ok) {
		console.error(result.error);
		process.exit(1);
	}
	// A successful registration holds this owner's entry.
	const entry = (owner.kind === 'plan' ? result.registry.plans : result.registry.projects)[owner.id];
	const reach = [entry?.pane || entry?.terminal ? 'Orca terminal' : '', entry?.tmux ? `tmux pane ${entry.tmux.target}` : '', entry?.herdr ? `herdr pane ${entry.herdr.pane}` : ''].filter(Boolean).join(' + ');
	console.log(`registered ${sessionId} as the ${owner.kind === 'plan' ? 'main session of plan' : 'main session of project'} "${owner.id}"${result.takeover ? ' (took over from a stale session)' : ''}; dashboard can type into it via: ${reach || 'nothing (not in Orca, tmux or herdr; start it with session.ts start to chat from the dashboard)'}`);
	// A session that just took a project (or a plan in one) over reads the project's decisions now, not at its next prompt.
	for (const line of projectDocLines(plansBase, owner.kind === 'project' ? owner.id : planProject ?? '')) console.log(line);
	if (planProject) {
		const lead = result.registry.projects[planProject];
		console.log(`plan "${owner.id}" is in project "${planProject}": this is its plan session, directed by ${lead?.sessionId ? `the project's main session ${lead.sessionId.slice(0, 8)}` : 'the project\'s main session (none registered yet)'}. Report to it with SendMessage; when this session ends, the plan goes back to it.`);
	}
}

function status(): void {
	const registry = readRegistry(stateDir);
	const withState = (entry: SessionRegistry['plans'][string] | undefined) => (entry ? { ...entry, state: mainSessionLiveness(entry, { lastActivityOf: (sessionId) => lastActivityOf(sessionId) }) } : null);
	const plans = Object.fromEntries(planIds().map((id) => [id, withState(registry.plans[id])]));
	const projects = Object.fromEntries(listProjectIds(plansBase).map((id) => [id, withState(registry.projects[id])]));
	let lastSeen: unknown = null;
	try {
		lastSeen = JSON.parse(readFileSync(lastSeenPath, 'utf8'));
	} catch {
		// none yet
	}
	console.log(JSON.stringify({ plans, projects, workers: registry.workers.length, lastSeen }, null, 2));
}

// `compact` is the part of every other plan this session handles (a sub plan of its root plan, another plan of its project): only what needs an
// action (drift, items in pickup) and its counts when there are any; the general instructions are printed once, for the first plan.
function reminder(planId: string, sessionId = '', { compact = false } = {}): string {
	const dir = planDir(planId);
	const folder = (name: string) => countMd(path.join(dir, name));
	let open = 0;
	let openPlan = 0;
	try {
		const openComments = foldComments(readFileSync(path.join(dir, 'comments.jsonl'), 'utf8')).filter((comment) => comment.status === 'open');
		open = openComments.length;
		openPlan = openComments.filter((comment) => comment.doc.startsWith('plan:')).length;
	} catch {
		// no comments yet
	}
	const planFile = planFileRel(dir);
	// Brainstorm asks waiting in Pending review: answered read only, never counted as a review or a nudge. `askCount` is every ask (taken out of the
	// review count), `askOpen` those with no answer yet that are still open (not marked ready to task): the one the main session is told about (an ask the Brainstorm session already answered, or the user marked ready, needs nothing from it).
	let askCount = 0;
	let askOpen = 0;
	try {
		for (const name of readdirSync(path.join(dir, 'pending')).filter((entry) => entry.endsWith('.md'))) {
			const item = parseItem(name.slice(0, -3), readFileSync(path.join(dir, 'pending', name), 'utf8'));
			if (item?.kind !== 'ask') continue;
			askCount += 1;
			if (!item.answers && item.askStatus !== 'ready' && item.askStatus !== 'delete-requested') askOpen += 1;
		}
	} catch {
		// no pending folder yet
	}
	// What the user already moved to pickup: the main session must act on these, not just count them.
	const pickupItems: string[] = [];
	// Items the main session already said it is working on (`pending.ts pickup <id>`) are not waiting: no nagging.
	let workingCount = 0;
	try {
		const names = readdirSync(path.join(dir, 'pickup')).filter((entry) => entry.endsWith('.md')).sort().slice(0, 10);
		// The trace is read for its markers only when there is an item they could be on.
		const working = workingByItem(names.length ? readTraceEvents(dir, { limit: 10000 }) : []);
		for (const name of names) {
			const item = parseItem(name.slice(0, -3), readFileSync(path.join(dir, 'pickup', name), 'utf8'));
			// An item the user marked complete is always listed, even when you already picked it up: only checking and archiving is left.
			const marker = item ? working.get(item.id) : undefined;
			if (item && item.outcome !== 'user-complete' && !item.askTransformRequested && marker && !isStuck(marker)) workingCount += 1;
			else if (item) pickupItems.push(`  - ${item.id}${item.trace ? ` [trace ${item.trace}]` : ''}: ${item.title}${item.outcome === 'user-complete' ? `  (THE USER MARKED THIS COMPLETE${item.reason ? `: "${item.reason}"` : ''}: nothing to change, its comments are already resolved. Check it and archive it: \`${cliCommand('pending', planId)} done ${item.id}\`)` : ''}${item.askTransformRequested ? `  (THE USER PRESSED "Turn into a task" ON THIS ASK: turn it into a task now, with no other question to the user: \`${cliCommand('ask', planId)} transform ${item.id} --task <new id> --phase <phase> --title "<title>"\`, then start the task on the ask's trace; it needs no --user-msg)` : ''}${marker && item.outcome !== 'user-complete' && !item.askTransformRequested ? `  (STUCK: picked up ${minutesSince(marker.at)} min ago, no activity for ${minutesSince(marker.lastActivityAt)} min: finish it with done, move it back with review, or keep working on it)` : ''}`);
		}
	} catch {
		// no pickup folder yet
	}
	// Global items (comments on a global doc, shared by several plans): the root plan's main session handles them for itself and its sub plans.
	const globalItems = compact ? [] : globalPickupFor(plansBase, plansOwnedBy(plansBase, planId), sessionId).filter((entry) => entry.needsAction);
	const globalLines = globalItems.map(({ item, working: marker }) => `  - ${item.id}${item.trace ? ` [trace ${item.trace}]` : ''}: ${item.title}${item.outcome === 'user-complete' ? `  (THE USER MARKED THIS COMPLETE${item.reason ? `: "${item.reason}"` : ''}: nothing to change. Check it and archive it: \`${cliCommand('pending', GLOBAL_ID)} done ${item.id}\`)` : ''}${marker && item.outcome !== 'user-complete' ? `  (STUCK: picked up ${minutesSince(marker.at)} min ago, no activity for ${minutesSince(marker.lastActivityAt)} min: finish it, or keep working on it)` : ''}`);
	const paths = { root: dir };
	// A member repo's session reads a data folder outside its own repo: a path relative to the session's repo would climb out of it, so it is absolute.
	const relativeToSession = (folder: string): string => {
		const rel = path.relative(projectRoot(), folder);
		return rel.startsWith('..') || path.isAbsolute(rel) ? folder : rel;
	};
	const where = relativeToSession(paths.root);
	const project = projectOfScope(planId);
	// The task board against the real work: subagents running, items waiting on the user, tasks running too long, tasks waiting on the user with no live card.
	// A finished peer still open comes once, from the role block's close lines (addons/peers/lines.ts), not again with each plan's drift.
	// A project's own tasks have no subagents to compare, but a task of its that waits on the user with no live card is drift (waiting-cards.ts).
	const drift = driftLines(project ? loadProjectOwnDrift({ projectId: project, base: plansBase }) : loadDrift({ planId, planDir: dir, agentsCache }).filter((finding) => finding.kind !== 'peer-finished'));
	const sync = project ? `[dashboard sync: project "${project}", its own review items]` : `[dashboard sync: plan "${planId}"${compact ? (rootPlanOf(plansBase, planId) === planId ? ', another plan you handle' : ', a sub plan of yours') : ''}]`;
	const idle = open === 0 && folder('pending') === 0 && pickupItems.length === 0 && workingCount === 0;
	const lines = [
		drift.length ? `>>> BOARD DRIFT (${drift.length / 2}): the task board does not match the real work. Run each fix now, then go on; it is due even when the user's request is about something else, and not knowing whether a running task is done is no reason to skip it: read its code, then finish or start it:\n${drift.join('\n')}` : '',
		pickupItems.length
			? `>>> ${pickupItems.length} item(s) the user moved to PICKUP are waiting for you. Act on each now, before any other work, even work this prompt asks for: it is the user's earlier answer (read it with \`${cliCommand('pending', planId)} list\` and the file in ${where}/pickup/, plus any comments on it), then CLEAN UP: answer each comment inside it (\`${cliCommand('close', planId)} resolve <comment id> "<what you did>" --evidence "<proof>"\`, \`reject <comment id> --reason "<why>"\`, or \`followup <comment id> --to <new review id>\`; several comment ids can share one call, and one new review can serve many comments), then close the item with its report: \`${cliCommand('close', planId)} done <item id>\` (it refuses while a comment is open). If the work will take a while, first run \`${cliCommand('pending', planId)} pickup <id> --note "<what you are doing>"\` so the dashboard shows it as picked up and stops reminding you:\n${pickupItems.join('\n')}`
			: '',
		askOpen ? `>>> ${askOpen} ask-only question(s) waiting in Brainstorm with no answer: pick each up (\`${cliCommand('pending', planId)} pickup <id>\`) and answer it read only with \`ask.ts answer <id> --body-file <path>\`; start no work (to update its content: \`pending.ts edit <id> --body-file <path> --note "<what changed>"\`). An ask that already has an answer or is marked ready to task (the dashboard's Brainstorm session answers asks itself, and its Save as card makes an answered ask from a discussion; it can also edit and fold asks on the user's word, and delete one only after the user's click or their recorded message \`delete <id>\`) needs nothing from you. It becomes a task only through \`ask.ts transform\`, after the user's Turn into a task button (it then shows under PICKUP above) or their recorded message with \`--user-msg <id>\` (the id the dashboard printed with their message, \`[your message id m_...]\`, or their chat message's or comment's id: the message must say \`turn <ask id> into a task\`; while the user's autopilot switch is on, any plain message of theirs that asks for a task: autopilot records it as a take the user can undo) (the agent-planner skill, rule 2).` : '',
		`${sync} open comments: ${open} (on the plan: ${openPlan}) | to review: ${folder('pending') - askCount} | ready for pickup: ${pickupItems.length}${workingCount ? ` | picked up, in progress: ${workingCount}` : ''} (to-review items also show as an attention banner above the dashboard tabs).`,
		globalItems.length
			? `>>> ${globalItems.length} GLOBAL item(s) the user moved to PICKUP wait for a main session (they are shared by several plans: whichever main session picks one up handles it, the others skip it). Take each now: first claim it with \`${cliCommand('pending', GLOBAL_ID)} pickup <id> --note "<what you are doing>"\`, read it with \`${cliCommand('pending', GLOBAL_ID)} list\`, then answer each comment (\`${cliCommand('close', GLOBAL_ID)} resolve <comment id> "<what you did>" --evidence "<proof>"\`, \`reject <comment id> --reason "<why>"\`, or \`followup <comment id> --to <new review id>\`) and close the item: \`${cliCommand('close', GLOBAL_ID)} done <item id>\`:\n${globalLines.join('\n')}`
			: '',
		'If you are this plan\'s main/coordinator session, think briefly: does the user message above (or work you just finished) change what the dashboard shows? If yes, update it now, in the same turn:',
		`- the task board: a task's status, note and evidence with \`${cliCommand('plan', planId)} start|finish|set <task> ...\`, a decision with \`plan.ts log\`; never edit ${where}/plan.json or state.json's tasks by hand, even when the user asks (plan.ts makes the same change in one call and records history: use it and say so). By hand only state.json's findings and meta.headline / nextAction / updatedAt (the attention banner is derived from pending items, do not edit it)`,
		planFile
			? `- THE PLAN (${planFile}, shown in the dashboard as "Plan document"): if the user's message changes scope, order, a decision, a risk or a task's status, edit the plan file now (the task table row plus a Progress Log entry, as the plan's own rules say) and keep plan.json/state.json in step with \`${cliCommand('plan', planId)} set|log\`. To restructure tasks never hand-edit plan.json or state.json: use \`${cliCommand('plan', planId)} task add|edit|split|remove|rename|move\` or \`apply <file.json>\` (all take --dry-run and --trace; globs like '5-*' are accepted, wildcard tasks are wildcard:<id>). The user comments on the plan in the dashboard: list them with comments.ts (targets plan:file or plan:L<line>[-<line>]), apply what they ask, then resolve each.`
			: '',
		`- a [pickup] item is handled -> answer each comment in it with \`close.ts${planFlag(planId)} resolve|reject|followup <comment id> ...\`, then \`close.ts${planFlag(planId)} done <item id>\` (same answer for all its comments: \`close.ts resolve|reject|followup <item id> ...\` does both)`,
		`- (while still working on a pickup item: \`pending.ts${planFlag(planId)} pickup <id> --note "..."\`)`,
		`- a promise to the user or the next step, said only in chat -> keep it with \`${hookCommand('remind')} --note "<open promises, the next step>"\` (it replaces your last note; the resume doc saved before a compaction carries it)`,
		`- something needs the user's later review -> \`${cliCommand('pending', planId)} add question|review "<title>" --body-file <path>\` instead of asking in chat. NEW CONTENT FOR AN EARLIER ITEM: in Pending review -> \`pending.ts edit <id> --body-file <path>\` (no follow-up); in Picked up -> finish and answer every comment on it first, then \`add ... --follows <id>\` (refused while a comment is open); archived -> \`add ... --trace new\`; check with \`pending.ts list\` (table: specs/core/data-and-inbox.md). (a finished result to STORE for the user to read, not to review: \`${cliCommand('docs', planId)} add --title "<title>" --body-file <path> --kind report [--task <id>] --trace new\`; a doc about no single plan: add --global [--related a,b])`,
		`TRACING: every dashboard command needs your session id (${sessionId ? `this session: ${sessionId}; ` : ''}the CLIs read $CLAUDE_CODE_SESSION_ID themselves, or pass --session <id>) and a trace id. RULES: (1) a review you create from nothing = a NEW trace: \`pending.ts add ... --trace new\`. While items sit in pickup (picked up or not) it is refused unless you choose: a review that FOLLOWS UP that work CONTINUES ITS TRACE and is linked to it: \`pending.ts add ... --follows <pickup item id>\` (or \`--trace <its trace>\`, no link); a separate trace needs \`--trace new --from <trace>\` (linked to it) or \`--trace new --root\` (unrelated). (2) follow-up work on a PICKUP item = REUSE that item's trace: pass \`--trace <its trace>\` on every \`plan.ts set|log\` you run for that work (\`pending.ts pickup|review|withdraw|done\` and \`close.ts\` inherit it by themselves: pass no --trace there); while pickup items wait, \`--trace new\` on plan.ts is refused unless the work is unrelated (\`--unrelated\`). An old item or comment that shows no trace needs \`--trace new\` once.`,
		'If nothing changed, do nothing and do not mention this reminder. Dispatched workers: ignore (the coordinator owns the dashboard).',
	];
	// Verify lines come after every other line and after the compact cut, so neither shifts the lines compact mode keeps by position.
	const verify = project ? [] : verifyLines(planId, dir).map((line) => (line.kind === 'failed' ? `>>> ${line.text}` : line.text));
	// drift, pickup and the counts line; nothing at all for a sub plan with nothing to do
	// The counts line is the fourth entry (after drift, pickup and the ask-only line), so it is picked by position, not cut off by a slice.
	const COUNTS_AT = 3;
	return [...(compact ? (idle ? lines.slice(0, 2) : [lines[0], lines[1], lines[COUNTS_AT]]) : lines), ...verify].filter(Boolean).join('\n');
}

// The autopilot lines of a main session: each choice the user reopened (on a plan it handles, or in the project's own items), then the switch of
// its project while it is on. A reopened choice shows even when the switch is off: the user's undo still has to be carried out.
function autopilotLines(role: MainSessionOwner, plans: string[], sessionId: string): string {
	const project = role.kind === 'project' ? role.id : projectOf(plansBase, role.id);
	if (!project) return '';
	const reading = readAutopilot({ stateDir, dataDir: plansBase, projectId: project });
	const scopes = [...plans.map((plan) => ({ plan, dir: planDir(plan) })), ...(role.kind === 'project' ? [{ plan: project, dir: planDir(projectScope(project)) }] : [])];
	// The expiry is said once per session (and again for a later expiry): the switch stays expired until the user turns it on again.
	const expiredLine = autopilotExpiredLine(reading, process.env, plansBase);
	const expired = expiredLine ? showOnce(autopilotExpiredSeenPath, sessionId, expiredLine) : '';
	return [...scopes.flatMap(({ plan, dir }) => reopenedLines(reading, plan, dir).map((line) => `>>> ${line.text}`)), autopilotOnLine(project, reading, process.env, plansBase), expired].filter(Boolean).join('\n');
}

// The role block: for a project's main session one line per plan of the project, for a plan session in a project the line naming the
// project's main session. '' when it is the same as the last one this session saw (written by this hook only: session id -> the block,
// 50 sessions at most), so an unchanged block costs no reminder space.
function roleBlock(view: HookView, role: MainSessionOwner, sessionId: string): string {
	const lines = role.kind === 'project' ? planSessionLines(view, role.id) : [projectLeadLine(view, role.id)].filter(Boolean);
	const project = role.kind === 'project' ? role.id : projectOf(plansBase, role.id);
	const docLines = project ? projectDocLines(plansBase, project) : [];
	const roleLines = role.kind === 'project' && lines.length ? [`[dashboard sync: project "${role.id}"] Its plans and their plan sessions (each reports to you with SendMessage; direct them through tasks, specs and review items):`, ...lines].join('\n') : lines.join('\n');
	const improvements = role.kind === 'project' ? improvementsLine(plansBase, role.id) : '';
	const block = [roleLines, improvements, docLines.join('\n'), resumeLine(plansBase, view.registry, role), closeLines(plansBase, view.registry, role)].filter(Boolean).join('\n');
	return showOnce(rolesSeenPath, sessionId, block);
}

// A block this session already saw unchanged costs no reminder space: '' then. The record (session id -> the last block shown, 50 sessions
// at most) is written by this hook only; a session with no id sees the block every time.
function showOnce(seenPath: string, sessionId: string, block: string): string {
	if (!sessionId) return block;
	const seen = jsonObject(readJsonFile(seenPath, {})) ?? {};
	if (seen[sessionId] === block) return '';
	const next = { ...seen };
	delete next[sessionId];
	next[sessionId] = block;
	try {
		mkdirSync(stateDir, { recursive: true });
		writeFileAtomic(seenPath, `${JSON.stringify(Object.fromEntries(Object.entries(next).slice(-50)))}\n`);
	} catch {
		// shown again next time: better than not at all
	}
	return block;
}

// Plans that nobody alive handles: a plan in no project needs a plan session, a project needs its main session (it handles every plan of it
// that has no live plan session). A sub plan follows its root plan, so it is never listed.
function takeoverHint(registry: SessionRegistry, probe: OwnerLookup & LivenessProbe): string {
	const alive = (entry: SessionRegistry['plans'][string] | undefined) => entry !== undefined && mainSessionLiveness(entry, probe) === 'alive';
	const loose = planIds().filter((id) => rootPlanOf(plansBase, id) === id && !projectOf(plansBase, id) && !alive(mainSessionFor(registry, id, probe)?.entry));
	const projects = listProjectIds(plansBase).filter((id) => !alive(registry.projects[id]));
	if (loose.length === 0 && projects.length === 0) return '';
	const lines = [
		...projects.flatMap((id) => [
			`  ${hookCommand('remind')} --register-main --project ${id}   # ${registry.projects[id] ? 'previous main session of this project is gone/stale' : 'project without a main session yet'}`,
			...projectDocLines(plansBase, id),
		]),
		...loose.map((id) => `  ${hookCommand('remind')} --register-main --plan ${id}   # ${registry.plans[id] ? 'previous main session is gone/stale' : 'no main session yet'}`),
	];
	return `[dashboard sync] Plans without a live main session. If the user asks you to do or track work in one of these plans or projects, you are its coordinator: run the matching command once, then do the work (a restarted session after a crash does the same). A session that only answers questions does not register:\n${lines.join('\n')}`;
}

/**
 * Links this session to the peer it runs, if it runs one (see peer-link.ts for the order of the clues), and says what to print: a task peer's
 * line (then the hook stops), or, for a plan session peer that holds its plan, nothing more than the plan session's own reminder. A worker prompt
 * that names no peer yet is parked on its coordinator's owner for the receipt to join. Null for any other session.
 */
function linkPeer(input: HookInput, seen: SessionRegistry): { line: string; continueAsMain: boolean } | null {
	const { sessionId } = input;
	// The peers add-on off: no session is linked to a peer and none gets a peer line (its records stay in the registry).
	if (!isAddonOnIn(plansBase, 'peers') || !SESSION_ID_RE.test(sessionId)) return null;
	const facts = sessionFacts(sessionId, process.env, input.transcriptPath);
	const clues = promptClues(input.prompt);
	const found = findPeerOfSession(seen, facts, clues);
	if (!found) {
		if (isWorkerPrompt(input.prompt)) updateRegistry(stateDir, (registry) => (findPeerOfSession(registry, facts, clues) ? null : parkEarlyLink(registry, facts, clues)));
		return null;
	}
	const probe = { lastActivityOf: (id: string) => lastActivityOf(id) };
	let result: LinkResult = linkPeerSession(seen, found.peer, facts, probe);
	let clue = found.clue;
	// Only a change takes the registry lock: a linked peer's later prompts usually change nothing.
	if (result.registry || result.registrationRefused) {
		updateRegistry(stateDir, (registry) => {
			const again = findPeerOfSession(registry, facts, clues);
			if (!again) return null;
			clue = again.clue;
			result = linkPeerSession(registry, again.peer, facts, probe);
			return result.registry;
		});
	}
	const linked = result.peer;
	if (result.newSession) {
		tracePeerLink(plansBase, linked, sessionId, clue);
		markPeerTasksRunning(plansBase, linked, sessionId);
	}
	if (linked.role === 'task-peer') return { line: peerReminderLine(linked, plansBase), continueAsMain: false };
	if (result.registrationRefused) return { line: `[agent-planner peer ${linked.key.slice(0, 8)}] This session is plan ${linked.plan}'s plan session peer, but it could not become the plan's session: ${result.registrationRefused}. Tell project ${linked.owner.id}'s main session with Orca's ask.`, continueAsMain: false };
	return { line: result.newSession ? `[agent-planner peer ${linked.key.slice(0, 8)}] This session is now plan ${linked.plan}'s plan session${linked.owner.kind === 'project' ? ` in project ${linked.owner.id}` : ''}: the plan's reminders, review items and comments come here.` : '', continueAsMain: true };
}

/** `--note "<text>"`: the registered main session keeps one line for its next resume doc (pre-compact.ts); refused for any other session. */
function keepNote(args: string[]): void {
	const text = args[0];
	const sessionId = flagValue(args, '--session') ?? process.env.CLAUDE_CODE_SESSION_ID ?? '';
	if (text === undefined || text.startsWith('--')) {
		console.error('usage: remind.ts --note "<open promises, the next step>" [--session <id>]   ("" clears it)');
		process.exit(2);
	}
	const [owner] = sessionId ? rolesOf(readRegistry(stateDir), sessionId) : [];
	if (!owner) {
		console.error(`only a registered main session keeps a resume note (${hookCommand('remind')} --status says who is)`);
		process.exit(1);
	}
	writeResumeNote(stateDir, owner, text);
	console.log(text.trim() ? `kept: the next resume doc of ${owner.kind} ${owner.id} carries this note (PreCompact writes it before a compaction)` : `cleared the resume note of ${owner.kind} ${owner.id}`);
}

/**
 * `--pause "<why>"`: the registered main session pauses at the user's word. It keeps the resume note whatever autopilot does, and while the autopilot
 * add-on and the user's switch are on it files the Session summary card (decisions, what is done, how to resume). A failed summary is told, the note stays.
 */
/**
 * `--resummarize <item>`: the registered main session renders one Session summary card of its project again, in place (same id, trace, reason, plans and window),
 * through the edit path of `pending.ts edit`. Refused with a message when the item is not a summary or no longer in Pending review.
 */
function resummarize(args: string[]): void {
	const item = args[0];
	const sessionId = flagValue(args, '--session') ?? process.env.CLAUDE_CODE_SESSION_ID ?? '';
	if (item === undefined || item.startsWith('--')) {
		console.error('usage: remind.ts --resummarize <session summary item id> [--session <id>]  (re-renders the card in place and folds in the other unread summary cards of its autopilot session, each archived as merged)');
		process.exit(2);
	}
	const [owner] = sessionId ? rolesOf(readRegistry(stateDir), sessionId) : [];
	if (!owner) {
		console.error(`only a registered main session renders a summary again (${hookCommand('remind')} --status says who is)`);
		process.exit(1);
	}
	const project = owner.kind === 'project' ? owner.id : (projectOf(plansBase, owner.id) ?? '');
	if (!project) {
		console.error('this main session belongs to no project: a session summary is read from a project');
		process.exit(1);
	}
	try {
		const done = resummarizeSessionSummary({ dataDir: plansBase, stateDir, projectId: project, item });
		console.log(`session summary ${done.item} rendered again in place (${done.title}); its id and trace are unchanged; other unread summary cards of the session are folded into it`);
	} catch (err) {
		console.error(`not rendered again: ${errorMessage(err)}`);
		process.exit(1);
	}
}

const RESULT_FILE_MAX = 20000;

/** The Results file: a regular file (no symlink, device or pipe) read for at most RESULT_FILE_MAX bytes, so no other file's text or an endless one reaches a card. */
function readResultFile(file: string): string {
	const info = lstatSync(file);
	if (!info.isFile()) throw new Error(`${file} is not a regular file`);
	const fd = openSync(file, 'r');
	try {
		const buffer = Buffer.alloc(Math.min(info.size, RESULT_FILE_MAX));
		const read = readSync(fd, buffer, 0, buffer.length, 0);
		return buffer.subarray(0, read).toString('utf8');
	} finally {
		closeSync(fd);
	}
}

/**
 * `--lessons --since <iso>`: prints the window's lessons as JSON (the `lesson` log lines of the project and its plans, duplicates grouped, `fixedIn` set for one a
 * merge of the window is recorded as fixing ('' : not known), and a `resultLine` for the Results file), for the Complete session wrap-up's lessons step. Reads only.
 */
function lessons(args: string[]): void {
	const since = flagValue(args, '--since') ?? '';
	const sessionId = flagValue(args, '--session') ?? process.env.CLAUDE_CODE_SESSION_ID ?? '';
	if (!since || Number.isNaN(Date.parse(since))) {
		console.error("usage: remind.ts --lessons --since <iso time> [--session <id>]  (the window start: the summary card's windowFrom)");
		process.exit(2);
	}
	const [owner] = sessionId ? rolesOf(readRegistry(stateDir), sessionId) : [];
	const project = owner ? (owner.kind === 'project' ? owner.id : (projectOf(plansBase, owner.id) ?? '')) : '';
	if (!project) {
		console.error(`only a registered main session of a project reads the window's lessons (${hookCommand('remind')} --status says who is)`);
		process.exit(1);
	}
	console.log(JSON.stringify(windowLessons({ dataDir: plansBase, projectId: project, since }).map((lesson) => ({ ...lesson, resultLine: lessonResultLine(lesson) })), null, 2));
}

/**
 * `--complete-summary <item> --result-file <path>`: the registered main session closes a session summary card after the user's Complete session click, with the
 * wrap-up result (the file's text) attached as the card's Results section. Refused unless the card is a summary of this project that carries the user's click.
 */
function completeSummary(args: string[]): void {
	const item = args[0];
	const resultFile = flagValue(args, '--result-file');
	// Only the calling session's own id counts: a --session flag could name the main session from another process.
	const sessionId = process.env.CLAUDE_CODE_SESSION_ID ?? '';
	if (item === undefined || item.startsWith('--') || !resultFile) {
		console.error('usage: remind.ts --complete-summary <summary item id> --result-file <path>  (closes the card after the user pressed Complete session, with the file as its Results)');
		process.exit(2);
	}
	const [owner] = sessionId ? rolesOf(readRegistry(stateDir), sessionId) : [];
	if (!owner) {
		console.error(`only a registered main session closes a summary (${hookCommand('remind')} --status says who is)`);
		process.exit(1);
	}
	const project = owner.kind === 'project' ? owner.id : (projectOf(plansBase, owner.id) ?? '');
	if (!project) {
		console.error('this main session belongs to no project: a session summary is read from a project');
		process.exit(1);
	}
	try {
		const done = completeSummaryCard({ dataDir: plansBase, projectId: project, item, result: readResultFile(resultFile), sessionId });
		console.log(`summary ${done.item} closed with the wrap-up result (${done.title})`);
	} catch (err) {
		console.error(`not closed: ${errorMessage(err)}`);
		process.exit(1);
	}
}

/**
 * `--summarize "<why>"`: the registered main session files the Session summary card of its autopilot session (or updates the unread one in place) with the reason "status".
 * Unlike `--pause` it writes no resume note; it writes nothing while the autopilot switch is off.
 */
function summarize(args: string[]): void {
	const why = args[0];
	const sessionId = flagValue(args, '--session') ?? process.env.CLAUDE_CODE_SESSION_ID ?? '';
	if (why === undefined || why.startsWith('--')) {
		console.error('usage: remind.ts --summarize "<why>" [--session <id>]');
		process.exit(2);
	}
	const [owner] = sessionId ? rolesOf(readRegistry(stateDir), sessionId) : [];
	if (!owner) {
		console.error(`only a registered main session writes a summary (${hookCommand('remind')} --status says who is)`);
		process.exit(1);
	}
	const project = owner.kind === 'project' ? owner.id : (projectOf(plansBase, owner.id) ?? '');
	if (!project) {
		console.error('this main session belongs to no project: a session summary is read from a project');
		process.exit(1);
	}
	try {
		const summary = writeSessionSummary({ dataDir: plansBase, stateDir, projectId: project, reason: 'status', why, onlyWhileOn: true, ...(owner.kind === 'plan' ? { plans: [owner.id] } : {}) });
		console.log(summary ? `session summary ${summary.item} written (${summary.title}); nothing is paused` : 'no session summary written: autopilot is off or there is nothing to summarize');
	} catch (err) {
		console.error(`session summary not written: ${errorMessage(err)}`);
		process.exit(1);
	}
}

function pauseSession(args: string[]): void {
	const why = args[0];
	const sessionId = flagValue(args, '--session') ?? process.env.CLAUDE_CODE_SESSION_ID ?? '';
	if (why === undefined || why.startsWith('--')) {
		console.error('usage: remind.ts --pause "<why the user paused>" [--session <id>]');
		process.exit(2);
	}
	const [owner] = sessionId ? rolesOf(readRegistry(stateDir), sessionId) : [];
	if (!owner) {
		console.error(`only a registered main session pauses (${hookCommand('remind')} --status says who is)`);
		process.exit(1);
	}
	const project = owner.kind === 'project' ? owner.id : (projectOf(plansBase, owner.id) ?? '');
	let card = '';
	let holder = '';
	if (project) {
		try {
			const summary = writeSessionSummary({ dataDir: plansBase, stateDir, projectId: project, reason: 'paused', why, ...(owner.kind === 'plan' ? { plans: [owner.id] } : {}) });
			if (summary) ({ item: card, plan: holder } = summary);
		} catch (err) {
			console.error(`session summary not written: ${errorMessage(err)}`);
		}
	}
	const reason = why.replace(/\s+/g, ' ').trim();
	writeResumeNote(stateDir, owner, `PAUSED by the user${reason ? ` (${reason})` : ''}. When they say "resume": ${card ? `read the Session summary card ${card} (its "Pause and resume plan")` : 'read the board'} and carry on with its next steps.`);
	console.log(`${card ? `session summary ${card} written to the inbox of ${holder === project ? `project ${project}` : `plan ${holder}`}; ` : ''}kept: the resume note of ${owner.kind} ${owner.id} says it is paused and how to resume`);
}

const [flag, ...rest] = process.argv.slice(2);
if (flag === '--register-main') {
	await registerMain(rest);
	process.exit(0);
}
if (flag === '--status') {
	status();
	process.exit(0);
}
if (flag === '--note') {
	keepNote(rest);
	process.exit(0);
}
if (flag === '--resummarize') {
	resummarize(rest);
	process.exit(0);
}
if (flag === '--lessons') {
	lessons(rest);
	process.exit(0);
}
if (flag === '--complete-summary') {
	completeSummary(rest);
	process.exit(0);
}
if (flag === '--summarize') {
	summarize(rest);
	process.exit(0);
}
if (flag === '--pause') {
	pauseSession(rest);
	process.exit(0);
}

try {
	const input = readHookInput();
	if (!input) process.exit(0);
	const sessionId = input.sessionId;
	try {
		mkdirSync(stateDir, { recursive: true });
		writeFileSync(lastSeenPath, `${JSON.stringify({ sessionId, at: new Date().toISOString() })}\n`);
	} catch {
		// diagnostics only
	}

	let registry = readRegistry(stateDir);
	// Before the worker checks: a peer's first prompt is an Orca worker prompt, which would otherwise mark it a plain worker for good.
	const peer = linkPeer(input, registry);
	if (peer) {
		if (peer.line) console.log(peer.line);
		if (!peer.continueAsMain) process.exit(0);
		registry = readRegistry(stateDir);
	}
	if (registry.workers.includes(sessionId)) process.exit(0);

	// Every plan this session handles (mainSessionFor), each root plan followed by its sub plans: the first gets the full reminder, every other
	// one (its sub plans, the other plans of a project) its compact part; then the role block when it changed.
	const probe = hookProbe(plansBase, sessionId, hintDirOf(input.transcriptPath));
	const scope = sessionScope(plansBase, registry, sessionId, probe);
	// The user's own typing gets an id in the ledger and the session is told it (src/user-message.ts); a worker's prompt and a dashboard chat session's are not the user's.
	const idLine = isWorkerPrompt(input.prompt) || isHeadlessSession() ? null : recordPrompt({ stateDir, base: plansBase, sessionId, prompt: input.prompt, transcriptPath: input.transcriptPath, role: scope.role });
	if (scope.role) {
		recordMainTranscript(stateDir, sessionId, input.transcriptPath);
		const [first, ...others] = scope.plans;
		const block = roleBlock({ base: plansBase, registry, probe }, scope.role, sessionId);
		// A project's main session also handles the project's own items (comments on its project-wide docs).
		const projectItems = scope.role.kind === 'project' ? reminder(projectScope(scope.role.id), sessionId, { compact: true }) : '';
		const text = [first ? reminder(first, sessionId) : '', ...others.map((id) => reminder(id, sessionId, { compact: true })), projectItems, autopilotLines(scope.role, scope.plans, sessionId), block, idLine].filter(Boolean).join('\n');
		if (text) console.log(text);
		process.exit(0);
	}

	if (idLine) console.log(idLine);
	if (isWorkerPrompt(input.prompt)) {
		if (sessionId) updateRegistry(stateDir, (current) => (current.workers.includes(sessionId) ? null : { ...current, workers: [...current.workers, sessionId].slice(-MAX_WORKER_MARKERS) }));
		process.exit(0);
	}

	// Once per session for each set of owners without a live main session: a session that saw it and did not register is
	// not their main session, and a question-only session is not told again on every prompt. A registered main session never gets here.
	const hint = showOnce(takeoverSeenPath, sessionId, takeoverHint(registry, probe));
	if (hint) console.log(hint);
} catch {
	// never block the prompt
}
