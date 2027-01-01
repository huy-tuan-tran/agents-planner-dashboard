// Deleting an ask card for good (the user's choice, 2026-12-09: "ask card delete should remove entirely, only archive ask card transform to task"): the card
// leaves Pending review with no archive entry and its comments and their screenshots go with it. Only `ask.ts transform` archives an ask. Every caller
// writes one trace line holding the id, the title and the reason, so a record remains.

import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { DeleteAskResult, PendingStore } from '../types/review-items.ts';
import { withoutDocComments } from './comments-core.ts';
import { withFileLock, writeFileAtomic } from './fs-safe.ts';

/** The shape of a comment id (the same as the server's `COMMENT_ID_RE`): only such an id names a screenshot folder to remove. */
const COMMENT_ID_RE = /^c_[a-z0-9]{6,24}$/;

export type DeletedAsk = Extract<DeleteAskResult, { ok: true }> & { comments: number };

/** Deletes the ask `id` of `store` and the comments on it (`commentsPath`, screenshots under `<root>/comment-images/<comment id>/`); a refusal is `{ ok: false, ... }`. */
export function deleteAskCard({ store, root, commentsPath, id }: { store: PendingStore; root: string; commentsPath: string; id: string }): DeletedAsk | Extract<DeleteAskResult, { ok: false }> {
	const result = store.deleteAsk(id);
	if (!result.ok) return result;
	let comments = 0;
	if (existsSync(commentsPath)) {
		// The log is rewritten under a lock, and only if nothing was appended since it was read (the server appends with no lock): else it is read again.
		const purged = withFileLock(`${commentsPath}.lock`, () => {
			for (let attempt = 0; attempt < 5; attempt++) {
				const raw = readFileSync(commentsPath, 'utf8');
				const found = withoutDocComments(raw, `pending:${id}`);
				if (!found.ids.length) return found;
				if (statSync(commentsPath).size !== Buffer.byteLength(raw)) continue;
				writeFileAtomic(commentsPath, found.text);
				return found;
			}
			throw new Error('the comments log kept changing: the ask was deleted, its comments were not removed; run the delete again');
		});
		for (const comment of purged.ids) if (COMMENT_ID_RE.test(comment)) rmSync(path.join(root, 'comment-images', comment), { recursive: true, force: true });
		comments = purged.ids.length;
	}
	return { ...result, comments };
}
