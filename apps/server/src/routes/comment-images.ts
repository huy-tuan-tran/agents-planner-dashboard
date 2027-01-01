// POST /api/comment-images?plan=<id> (or ?project=<id>, the project page): one screenshot for a comment the user is writing (raw image bytes). It
// is only stored, under a generated name, until a comment from the same page claims it (see apps/server/src/comment-images.ts); GET serves a claimed one.

import type { DashboardContext } from '../context.ts';
import { guardedImageBody, sendJson } from '../http.ts';
import { pageFromQuery } from '../page-ref.ts';
import { COMMENT_IMAGE_MAX_BYTES, IMAGE_TYPES, saveUpload } from '../comment-images.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';

export async function handleImageUpload(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
	const plan = pageFromQuery(ctx, url.searchParams);
	if (!plan) return sendJson(res, 400, { error: 'unknown plan or project' });
	const body = await guardedImageBody(req, res, { maxBytes: COMMENT_IMAGE_MAX_BYTES, types: Object.keys(IMAGE_TYPES) });
	if (!body) return;
	const saved = saveUpload(plan.commentImagesDir, body.buffer, body.type);
	if ('error' in saved) return sendJson(res, saved.status, { error: saved.error });
	return sendJson(res, 201, { id: saved.id });
}
