// GET /api/chat/commands?plan=<id>|project=<id>: what Claude Code offers the page's terminal main session after a `/` (skills, commands, the
// enabled plugins' and the built-in list, each with its kind), read from disk every time and read only. The request names a page, never a
// folder: the repo is the one the page's session works in. It is not one of the chat engine's routes and sends nothing.

import os from 'node:os';
import path from 'node:path';
import { readRegistry, resolveMainSession } from '@agent-planner/core/storage/sessions.ts';
import { resumeFolder } from '@agent-planner/core/storage/resume-folder.ts';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import type { DashboardContext } from '../context.ts';
import { sendJson } from '../http.ts';
import { pageFromQuery, unknownPage } from '../page-ref.ts';
import { listSlashCommands } from '../slash-commands.ts';
import { chatEnabled } from '../switches.ts';
import type { ServerResponse } from 'node:http';

export function handleChatCommands(ctx: DashboardContext, res: ServerResponse, url: URL): void {
	if (!chatEnabled(ctx)) return sendJson(res, 404, { error: 'chat is disabled' });
	const page = pageFromQuery(ctx, url.searchParams);
	if (!page) return sendJson(res, 404, { error: unknownPage({ plan: url.searchParams.get('plan'), project: url.searchParams.get('project') }) });
	const owner: MainSessionOwner = page.project ? { kind: 'project', id: page.project } : { kind: 'plan', id: page.id };
	// The repo the page's session registered from, as a resume would use; a plan's session is the one that handles it (its own, else its project's).
	const handler = page.project ? null : resolveMainSession(ctx.dataDir, ctx.stateDir, page.id);
	const recorded = page.project ? readRegistry(ctx.stateDir).projects[page.project]?.cwd : handler?.entry.cwd;
	const repoRoot = resumeFolder(ctx.dataDir, handler?.owner ?? owner, recorded, ctx.repoRoot).folder;
	const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
	return sendJson(res, 200, listSlashCommands({ repoRoot, claudeDir }));
}
