// The Brainstorm session's workspace as `brainstorm-workspace.ts` sees it: the project it works on (DASHBOARD_ASK_PROJECT, set by the chat host), its workspace folder (real
// path), the wrapper's own runtime folder beside it, and the trace line every action leaves (actor `ask-session`). The wrapper runs outside Claude Code's sandbox (the host
// excludes exactly this command from it), so everything it does for the session is checked here and every command it starts goes through the Seatbelt profile
// (packages/core/src/integrations/brainstorm-sandbox.ts).

import { realpathSync } from 'node:fs';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { runtimeFolderOf, workspaceBytes } from '@agent-planner/core/integrations/brainstorm-servers.ts';
import { WORKSPACE_LIMITS } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import { ensureBrainstormWorkspace } from '@agent-planner/core/storage/brainstorm-workspace.ts';
import { brainstormWorkspace, dataDir, projectDir, projectScope } from '@agent-planner/core/storage/locations.ts';
import { projectExists } from '@agent-planner/core/storage/membership.ts';
import { PLAN_ID_RE } from '@agent-planner/core/storage/plans.ts';

export class Refusal extends Error {}

export interface World {
	projectId: string;
	base: string;
	root: string;
	/** The workspace, real path. */
	workspace: string;
	runtime: string;
	session: string;
}

export function openWorld(env: NodeJS.ProcessEnv = process.env): World {
	const projectId = env.DASHBOARD_ASK_PROJECT ?? '';
	if (!PLAN_ID_RE.test(projectId)) throw new Refusal("brainstorm-workspace.ts runs only in the dashboard's Brainstorm session (DASHBOARD_ASK_PROJECT names its project)");
	const base = dataDir();
	if (!projectExists(base, projectId)) throw new Refusal(`unknown project "${projectId}"`);
	ensureBrainstormWorkspace(base, projectId);
	const workspace = realpathSync(brainstormWorkspace(base, projectId));
	return { projectId, base, root: projectDir(base, projectId), workspace, runtime: runtimeFolderOf(workspace), session: (env.CLAUDE_CODE_SESSION_ID ?? '').slice(0, 64) || 'ask-session' };
}

/** One trace line, actor `ask-session`: what was done, to what, and a short detail. */
export function trace(world: World, action: string, target: string, detail = ''): void {
	appendTraceEvent(world.root, { trace: newTraceId(), plan: projectScope(world.projectId), actor: 'ask-session', session: world.session, action: `workspace.${action}`, target: target.slice(0, 120), detail: detail.slice(0, 200) });
}

/** The bytes the workspace holds; a refusal when it is full (or cannot be added up), so nothing starts past the cap. */
export function requireRoom(world: World, extraBytes = 0, cap: number = WORKSPACE_LIMITS.totalBytes): number {
	const used = workspaceBytes(world.workspace);
	if (used === null) throw new Refusal('the workspace size cannot be added up: run `clean`');
	if (used + extraBytes > cap) throw new Refusal(`the workspace holds ${Math.round(used / 1048576)} MB${extraBytes ? ` and this needs about ${Math.round(extraBytes / 1048576)} MB more` : ''}, over its ${Math.round(cap / 1048576)} MB cap: \`clean\` it, or delete clones with \`run 'rm -rf <folder>'\``);
	return used;
}
