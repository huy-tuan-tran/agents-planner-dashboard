// GET /api/commit-diff?plan=<id>|project=<id>&item=<id>&sha=<7 to 40 hex>[&repo=<name>]: one commit's changes, read only, for the links of a session summary card
// (`#commit/<sha>[@<repo>][/<path>]`). It is bound the way /api/review-diff is: the page names the item it was opened from (the id is pattern-checked and read
// from the page's own inbox), and the commit is served only when that item names it: in its `commits` field (read by the same parser) or as a
// `#commit/<sha>...` link in its own body (read by parseInternalHref). The sha is resolved by `git rev-parse --verify --end-of-options <sha>^{commit}` and the
// full sha must start with the named prefix, so a branch, tag or unreachable commit named like a sha cannot stand in. Anything else answers 404. The repo
// name only selects a folder the project lists (an unknown name reads the home repo, as a review item does).

import type { ServerResponse } from 'node:http';
import { COMMIT_SHA_RE, parseCommitRefs } from '@agent-planner/core/domain/commit-refs.ts';
import { parseInternalHref } from '@agent-planner/core/domain/summary-links.ts';
import { ITEM_ID_RE } from '@agent-planner/core/storage/pending-core.ts';
import type { DashboardContext } from '../context.ts';
import { sendJson } from '../http.ts';
import { pageFromQuery, unknownPage } from '../page-ref.ts';
import { sharedOwner } from '../shared-view.ts';
import { changesOfRefs, resolveCommit } from './git-read.ts';
import { repoFolderOf } from './review-diff.ts';

const REPO_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
const BODY_LINK_RE = /#commit\/[0-9a-f]{7,40}(?:@[A-Za-z0-9._-]{1,60})?(?:\/[A-Za-z0-9%._-]+)*/g;
const BODY_LINKS_MAX = 400;

/** The shas (or prefixes) an item names: its `commits` field and the `#commit/<sha>` links of its body, lower case, at most a few hundred. */
export function shasNamedBy(item: { commits?: string; body: string }): string[] {
	const named = new Set<string>();
	if (item.commits) {
		const parsed = parseCommitRefs(item.commits);
		if (parsed.ok) for (const sha of parsed.refs.kind === 'list' ? parsed.refs.shas : [parsed.refs.from, parsed.refs.to]) named.add(sha);
	}
	for (const match of (item.body.match(BODY_LINK_RE) ?? []).slice(0, BODY_LINKS_MAX)) {
		const link = parseInternalHref(match);
		if (link?.kind === 'commit') named.add(link.sha);
	}
	return [...named];
}

export async function handleCommitDiff(ctx: DashboardContext, res: ServerResponse, url: URL): Promise<void> {
	const page = pageFromQuery(ctx, url.searchParams);
	if (!page) return sendJson(res, 404, { error: unknownPage({ plan: url.searchParams.get('plan'), project: url.searchParams.get('project') }) });
	const itemId = url.searchParams.get('item') ?? '';
	if (!ITEM_ID_RE.test(itemId)) return sendJson(res, 400, { error: 'invalid item id' });
	const sha = url.searchParams.get('sha') ?? '';
	if (!COMMIT_SHA_RE.test(sha)) return sendJson(res, 400, { error: 'invalid sha' });
	const repo = url.searchParams.get('repo') ?? '';
	if (repo && !REPO_NAME_RE.test(repo)) return sendJson(res, 400, { error: 'invalid repo name' });
	const owner = sharedOwner(page, { itemId }) ?? page;
	const item = owner.pendingStore.readItem(itemId);
	if (!item) return sendJson(res, 404, { error: 'no such item' });
	if (!shasNamedBy(item).some((named) => named.startsWith(sha) || sha.startsWith(named))) return sendJson(res, 404, { error: 'this item does not name that commit' });
	const cwd = repoFolderOf(ctx, page.id, repo || undefined);
	const full = await resolveCommit(sha, cwd);
	// The resolved commit must be one the item names: a prefix the item names, and the full sha starts with it.
	if (!full || !shasNamedBy(item).some((named) => full.startsWith(named))) return sendJson(res, 404, { error: 'no such commit' });
	return sendJson(res, 200, await changesOfRefs({ kind: 'list', shas: [full] }, cwd));
}
