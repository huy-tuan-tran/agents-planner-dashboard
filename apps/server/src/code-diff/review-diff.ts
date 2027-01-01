// GET /api/review-diff?plan=<id>|project=<id>&item=<id>: the code changes a review item is linked to (`pending.ts --commits`, `--worktree`), read only.
// The request names a page and an item, never a sha or a path: the shas come from the item file and are checked again here, and the saved
// uncommitted diff is read from the item's own attachments folder.

import type { DashboardContext } from '../context.ts';
import { dashboardEnv } from '../switches.ts';
import path from 'node:path';
import { parseCommitRefs } from '@agent-planner/core/domain/commit-refs.ts';
import { DEFAULT_DIFF_LIMITS, parseUnifiedDiff } from './unified-diff.ts';
import { ITEM_ID_RE } from '@agent-planner/core/storage/pending-core.ts';
import { readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { repoPath } from '@agent-planner/core/storage/project-repos.ts';
import { sendJson } from '../http.ts';
import { changesOfRefs, type ChangesPayload } from './git-read.ts';
import { pageFromQuery, unknownPage } from '../page-ref.ts';
import { sharedOwner } from '../shared-view.ts';
import type { ServerResponse } from 'node:http';

export const WORKTREE_DIFF_FILE = 'worktree.diff';
/** The CLI refuses a diff over 512 KB; a file this much bigger was not written by it. */
const WORKTREE_DIFF_READ_MAX = 1024 * 1024;

/** The folder of the repo an item names; no repo, or one the project no longer lists, reads the home repo as an item always did. */
export const repoFolderOf =(ctx: DashboardContext, scope: string, repo: string | undefined): string => (repo ? repoPath(ctx.dataDir, scope, repo, dashboardEnv(ctx)) : null) ?? ctx.repoRoot;

export async function handleReviewDiff(ctx: DashboardContext, res: ServerResponse, url: URL): Promise<void> {
	const page = pageFromQuery(ctx, url.searchParams);
	if (!page) return sendJson(res, 404, { error: unknownPage({ plan: url.searchParams.get('plan'), project: url.searchParams.get('project') }) });
	const itemId = url.searchParams.get('item') ?? '';
	if (!ITEM_ID_RE.test(itemId)) return sendJson(res, 400, { error: 'invalid item id' });
	const owner = sharedOwner(page, { itemId }) ?? page;
	const item = owner.pendingStore.readItem(itemId);
	if (!item) return sendJson(res, 404, { error: 'no such item' });
	if (!item.commits && !item.worktree) return sendJson(res, 404, { error: 'this item has no linked code changes' });

	const payload: ChangesPayload = { files: [], commits: [], tooLarge: false, truncated: false, problems: [] };
	if (item.commits) {
		const parsed = parseCommitRefs(item.commits);
		if (parsed.ok) {
			const changes = await changesOfRefs(parsed.refs, repoFolderOf(ctx, page.id, item.repo));
			payload.files.push(...changes.files);
			payload.commits = changes.commits;
			payload.tooLarge ||= changes.tooLarge;
			payload.truncated ||= changes.truncated;
			payload.problems.push(...changes.problems);
		} else {
			payload.problems.push('the item names commits in a form this page does not read');
		}
	}
	if (item.worktree) {
		const read = readFileCapped(path.join(owner.attachRoot, itemId, WORKTREE_DIFF_FILE), WORKTREE_DIFF_READ_MAX);
		if (read.status === 'read') {
			const parsed = parseUnifiedDiff(read.text, DEFAULT_DIFF_LIMITS);
			payload.files.push(...parsed.files.map((file) => ({ ...file, source: 'worktree' })));
			payload.truncated ||= parsed.truncated;
		} else {
			payload.problems.push(read.status === 'too-large' ? 'the saved uncommitted diff is too large to show' : 'the saved uncommitted diff is missing');
		}
	}
	return sendJson(res, 200, { ...payload, worktree: item.worktree });
}
