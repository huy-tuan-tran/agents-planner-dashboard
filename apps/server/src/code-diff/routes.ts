// The git viewer's routes: the code a review item links to (GET /api/review-diff?plan|project=<id>&item=<id>), what the page's chat changed
// (GET /api/chat-diff?plan|project=<id>) and one commit (GET /api/commit-diff?plan|project=<id>&sha=<sha>[&repo=<name>]). Read only, fixed git commands.
// They belong to the core: route-table.ts lists them with owner `core`, so no switch ever skips them.

import type { ReadRoute } from '../route-table.ts';
import { handleChatDiff } from './chat-diff.ts';
import { handleCommitDiff } from './commit-diff.ts';
import { handleReviewDiff } from './review-diff.ts';

export const CODE_DIFF_ROUTES: readonly ReadRoute[] = [
	{ method: 'GET', match: 'exact', path: '/api/review-diff', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => handleReviewDiff(ctx, res, url) },
	{ method: 'GET', match: 'exact', path: '/api/chat-diff', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => handleChatDiff(ctx, res, url) },
	{ method: 'GET', match: 'exact', path: '/api/commit-diff', guard: 'read', owner: 'core', handle: ({ ctx, res, url }) => handleCommitDiff(ctx, res, url) },
];
