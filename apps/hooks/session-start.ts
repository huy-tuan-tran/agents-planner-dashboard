#!/usr/bin/env bun
// Claude Code SessionStart hook: when a Claude session starts in this repo, make sure the
// dashboard stack is up (start the server detached if nothing answers on the port). Idempotent and
// cheap when it is already running. Prints one line when it had to start it, and (in a project that
// has the agent-planner skill) the line that tells the session when to load it. Never blocks.
// When the machine's list holds other projects, one line names up to 5 and the command to start a session there (src/other-projects-line.ts).
// Where the skill is installed and an add-on is off on this dashboard, one more line names the off ones (src/addons-line.ts).
// Recorded worktrees whose owner task is done get one line telling the session to run `worktree.ts sweep` (packages/core/src/domain/worktree-line.ts: it reads files only, so the hook runs no git and stays fast).
// The matching SessionEnd hook (session-end.ts) stops it again when the main session ends.
// A session registered for a project (a resume, a compaction) also gets the project's overview: each plan with its plan session and what waits;
// a plan session in a project gets the line naming the project's main session that directs it (apps/hooks/src/project-lines.ts).
// DASHBOARD_PORT, DASHBOARD_HOOK_STATE_DIR override the port / state folder (tests).
// A repo on the machine's list of dashboards is served by the machine server (one port for every listed dashboard, plan j-one-port): the hook
// starts or reuses that and prints this dashboard's /d/<name>/ URL; a repo off the list keeps a server of its own, as before.
// A dashboard chat session (DASHBOARD_HEADLESS_SESSION=1) skips the server part: the dashboard already runs, it started this session. So does a
// session in a child worktree peers.ts opened (it has a child pointer): it works in the main session's data folder, whose dashboard runs there.
// A registered main session also runs the board archive once a UTC day per project, silently (src/daily-archive.ts, specs/core/archive.md).
// A main session whose owner's Orca run has peers with work left gets the resume line, on every start (a resume, a takeover, a compaction).
// After a compaction or a resume, a main session also gets the line naming its newest resume doc (src/resume-doc.ts, written by pre-compact.ts).
// After /clear or /resume the terminal runs another session id, and the registration follows the terminal first (src/terminal-switch.ts), so
// a cleared main session starts as the main session again. Then, on every start, a registration of another session that names this terminal, in
// this dashboard or any other on the machine's list, is marked displaced (markDisplaced): its session no longer runs here, so it reads stale and
// no dashboard types into this terminal for it. Inside tmux "this terminal" is the tmux pane alone (sessionStartPlace): Orca or herdr variables
// next to it were inherited by the tmux server and name someone else's terminal.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { DEFAULT_PORT, ensureRunning, readSettings } from '@agent-planner/core/integrations/daemon.ts';
import { ensureMachineServer, listedEntryOf, listedRuntimeDirs, machineDashboardUrl } from '@agent-planner/core/integrations/machine-server.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { childWorktreeOf, dataDir, projectRoot } from '@agent-planner/core/storage/locations.ts';
import { projectsOfRepo, sessionFolder } from '@agent-planner/core/storage/project-repos.ts';
import { unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { worktreeSessionLine } from '@agent-planner/core/domain/worktree-line.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';
import { readRegistry, registryPaths, rolesOf, updateRegistry } from '@agent-planner/core/storage/sessions.ts';
import { isHeadlessSession, readHookInput } from './src/hook-input.ts';
import { runDailyArchive } from './src/daily-archive.ts';
import { hereIn, projectContextLines, projectDocLines, projectLeadLine, projectOverview, projectSummaryLine } from './src/project-lines.ts';
import { closeLines, resumeLine } from './src/addons/installed.ts';
import { resumeDocLine } from './src/resume-doc.ts';
import { hintDirOf, hookProbe } from './src/scope.ts';
import { addonsLine } from './src/addons-line.ts';
import { otherProjectsLine } from './src/other-projects-line.ts';
import { hasAgentPlannerSkill, skillHint } from './src/skill-hint.ts';
import { followTerminalSwitch, markDisplaced, sessionStartPlace } from './src/terminal-switch.ts';
import { realOrResolved } from '@agent-planner/core/storage/fs-safe.ts';

const FULL_OVERVIEWS = 2;

/** markDisplaced in this dashboard's registry and in every listed dashboard's that has one; a dashboard with no registry is left as it is. */
function markDisplacedEverywhere(sessionId: string): void {
	const place = sessionStartPlace();
	for (const dir of new Set([realOrResolved(stateDir), ...listedRuntimeDirs()])) {
		if (!existsSync(registryPaths(dir).file)) continue;
		try {
			updateRegistry(dir, (current) => markDisplaced(current, sessionId, place));
		} catch {
			// one unwritable dashboard never stops the others
		}
	}
}
const stateDir = runtimeDir();
const port = Number(process.env.DASHBOARD_PORT || DEFAULT_PORT);

try {
	const skip = isHeadlessSession() || childWorktreeOf()?.pointer;
	const listed = skip ? undefined : listedEntryOf(dataDir());
	if (listed) {
		const result = await ensureMachineServer({ startedBy: 'hook' });
		const url = machineDashboardUrl(result.port, listed.name);
		if (result.started) {
			console.log(`[dashboard] started the dashboard stack: ${url} (one server for every dashboard on this machine; it stops when no listed dashboard's main session is left; control it with: ${cliCommand('daemon')} status|stop|restart).`);
			if (readSettings(stateDir).openBrowser && process.platform === 'darwin') execFile('open', [url], () => {});
		}
	} else if (!skip) {
		const result = await ensureRunning({ stateDir, port, startedBy: 'hook' });
		if (result.started) {
			console.log(`[dashboard] started the dashboard stack: http://127.0.0.1:${port} (it stops when the main session ends; control it with: ${cliCommand('daemon')} status|stop|restart).`);
			if (readSettings(stateDir).openBrowser && process.platform === 'darwin') execFile('open', [`http://127.0.0.1:${port}`], () => {});
		}
	}
} catch {
	// never block a session from starting
}

try {
	const hint = skillHint(projectRoot());
	if (hint) console.log(hint);
	const off = hasAgentPlannerSkill(projectRoot()) ? addonsLine(dataDir()) : null;
	if (off) console.log(off);
	// Worktrees left behind by finished tasks: a line only (file reads, no git, so the hook stays fast); the sweep runs in the CLI, `worktree.ts sweep`.
	const leftover = worktreeSessionLine(dataDir(), unfinishedTasksOnDisk(dataDir()));
	if (leftover) console.log(leftover);
	if (!isHeadlessSession()) {
		const others = otherProjectsLine(readDashboards().entries, listedEntryOf(dataDir())?.name, `${cliCommand('dashboards')} open`);
		if (others) console.log(others);
	}
} catch {
	// never block a session from starting
}

try {
	const input = readHookInput();
	const sessionId = input?.sessionId ?? '';
	if (sessionId && !isHeadlessSession() && (input?.source === 'clear' || input?.source === 'resume')) {
		updateRegistry(stateDir, (current) => followTerminalSwitch(current, sessionId, sessionStartPlace())?.registry ?? null);
	}
	if (sessionId && !isHeadlessSession()) markDisplacedEverywhere(sessionId);
	const registry = readRegistry(stateDir);
	const [role] = sessionId ? rolesOf(registry, sessionId) : [];
	if (role) {
		const base = dataDir();
		runDailyArchive({ base, stateDir, role, sessionId }); // silent, once a UTC day per project, never throws
		const view = { base, registry, probe: hookProbe(base, sessionId, hintDirOf(input?.transcriptPath)) };
		const project = role.kind === 'project' ? role.id : projectOf(base, role.id);
		const lines = [
			...(role.kind === 'project' ? projectOverview(view, role.id) : [projectLeadLine(view, role.id)]),
			...(project ? [...projectContextLines(base, project, hereIn(project, base)), ...projectDocLines(base, project)] : []),
			input?.source === 'compact' || input?.source === 'resume' ? resumeDocLine(base, role) : '',
			resumeLine(base, registry, role),
			closeLines(base, registry, role),
		];
		const text = lines.filter(Boolean).join('\n');
		if (text) console.log(text);
	} else {
		// A fresh session: read-only overview of each project its repo belongs to, the first FULL_OVERVIEWS in full, the rest one line each.
		const base = dataDir();
		const view = { base, registry, probe: hookProbe(base, sessionId, hintDirOf(input?.transcriptPath)) };
		const lines = projectsOfRepo(sessionFolder(), base).flatMap((project, index) =>
			index < FULL_OVERVIEWS ? [...projectOverview(view, project, { registered: false }), ...projectContextLines(base, project, hereIn(project, base)), ...projectDocLines(base, project)] : [projectSummaryLine(base, project)],
		);
		if (lines.length) console.log(lines.join('\n'));
	}
} catch {
	// never block a session from starting
}
