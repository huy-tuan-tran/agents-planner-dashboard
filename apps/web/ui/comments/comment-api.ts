// The comment kit's requests to the dashboard server. Each throws with the server's error (or the HTTP status) when refused. `plan` is the page
// id (a plan id, or `project:<id>` on a project page): each request names it as the server reads it (ui/lib/page-ref.ts).

import { commentRequestBody } from './comment-logic.ts';
import type { CommentPlace, DirectNoteReply } from './comment-logic.ts';
import type { ErrorReply, UploadReply } from '../lib/types.ts';
import { pageQueryOf, pageRefOf } from '../lib/page-ref.ts';
import { url } from '../lib/base.ts';
import { JSON_HEADERS } from '../lib/post.ts';

async function failure(res: Response): Promise<Error> {
	const detail: ErrorReply = await res.json().catch(() => ({}));
	return new Error(detail.error || `HTTP ${res.status}`);
}

/** Saves a comment (filed for review with the others on the same target); -> its id. */
export async function postComment(plan: string, place: CommentPlace, text: string, images: readonly string[]): Promise<string | undefined> {
	const res = await fetch(url('/api/comments'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(commentRequestBody(plan, place, text, images)) });
	if (!res.ok) throw await failure(res);
	const saved: { id?: string } = await res.json().catch(() => ({}));
	return saved.id;
}

// "Send to agent now": the note is typed into the main session right away; the server saves it as a comment (no review item), and the main session's answer comes back as a reply under it.
export async function postDirectNote(plan: string, place: CommentPlace, text: string): Promise<DirectNoteReply> {
	const res = await fetch(url('/api/comments/direct'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(commentRequestBody(plan, place, text)) });
	if (!res.ok) throw await failure(res);
	return (await res.json().catch(() => ({}))) as DirectNoteReply;
}

/** Changes a comment of yours: its text, the screenshots it keeps and new uploads (the log stays append-only: an `edit` record). */
export async function postCommentEdit(plan: string, id: string, text: string, keep: readonly string[], images: readonly string[]): Promise<void> {
	const res = await fetch(url('/api/comments/edit'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(plan), id, text, keep, images }) });
	if (!res.ok) throw await failure(res);
}

/** Uploads one screenshot as raw bytes; returns the upload id a comment then names. */
export async function uploadImage(plan: string, file: File): Promise<string> {
	const res = await fetch(url(`/api/comment-images?${pageQueryOf(plan)}`), { method: 'POST', headers: { 'content-type': file.type, 'x-dashboard': '1' }, body: file });
	const data: UploadReply = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
	return data.id;
}
