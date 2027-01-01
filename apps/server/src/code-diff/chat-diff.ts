// GET /api/chat-diff?plan=<id>|project=<id>: the files the page's chat session changed (its Edit and Write results, read again from the raw
// transcript) and the commits made since the session's first record, read only. It finds the session the way the chat route does and is not
// one of the chat engine's routes: it sends nothing to a session.

import type { DashboardContext } from '../context.ts';
import { transcriptPath } from '@agent-planner/core/storage/sessions.ts';
import { sessionIdOf } from '../page-session.ts';
import { sendJson } from '../http.ts';
import { changesFromTranscript } from './chat-changes.ts';
import { commitsSince, commitsSinceInRepos, type ChangesPayload } from './git-read.ts';
import { projectOf } from '@agent-planner/core/storage/membership.ts';
import { pageFromQuery, unknownPage } from '../page-ref.ts';
import { readTranscriptRecordsTail } from '../transcript.ts';
import type { ServerResponse } from 'node:http';

/** The repos a page's session may have changed: the project's own list when it lists more than one, else the home alone (one repo: nothing to group). */
function reposOfPage(ctx: DashboardContext, page: { id: string; project: string }): { name: string; path: string }[] {
	const projectId = page.project || projectOf(ctx.dataDir, page.id);
	const listed = projectId ? ctx.projectFiles.get(projectId)?.repos : undefined;
	return listed && listed.length > 1 ? listed.map(({ name, path }) => ({ name, path })) : [{ name: 'home', path: ctx.repoRoot }];
}

export async function handleChatDiff(ctx: DashboardContext, res: ServerResponse, url: URL): Promise<void> {
	const page = pageFromQuery(ctx, url.searchParams);
	if (!page) return sendJson(res, 404, { error: unknownPage({ plan: url.searchParams.get('plan'), project: url.searchParams.get('project') }) });
	const sessionId = sessionIdOf(ctx, page.id, page.project);
	const payload: ChangesPayload = { files: [], commits: [], tooLarge: false, truncated: false, problems: [] };
	const file = sessionId ? transcriptPath(sessionId) : null;
	if (!sessionId || !file) return sendJson(res, 200, { ...payload, session: null, since: '' });
	const tail = readTranscriptRecordsTail(file);
	if (tail.refused) payload.problems.push(`the transcript could not be read (${tail.refused})`);
	if (tail.cut) {
		payload.truncated = true;
		payload.problems.push('the transcript is longer than 4 MB: only its last part was read');
	}
	const repos = reposOfPage(ctx, page);
	const changes = changesFromTranscript(tail.lines, repos);
	payload.files = changes.files.map((entry) => ({ ...entry, source: 'session' }));
	payload.truncated ||= changes.truncated;
	if (repos.length > 1) {
		payload.repos = repos.map((repo) => repo.name);
		if (changes.firstAt) payload.commits = await commitsSinceInRepos(changes.firstAt, repos);
	} else if (changes.firstAt) {
		payload.commits = await commitsSince(changes.firstAt, ctx.repoRoot);
	}
	return sendJson(res, 200, { ...payload, session: sessionId.slice(0, 8), since: changes.firstAt });
}
