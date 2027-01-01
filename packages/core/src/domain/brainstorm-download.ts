// Downloads into the Brainstorm workspace (the user, 2026-12-10: "i think it can download thinks to it workspace to research", and "just dont push things out of its workspace":
// data only comes IN). The workspace commands `fetch` and `clone-url` (apps/cli/src/brainstorm-workspace/downloads.ts, the engine in
// packages/core/src/integrations/brainstorm-download.ts) take one https URL each, checked by the guard below at every hop; they send no body, no cookie and no credential,
// and a clone keeps no remote to push to. Behaviour: specs/addons/chat-engine.md, "The Brainstorm workspace"; the exception to the no-network rule: specs/core/routes-and-security.md.

import { webFetchProblem } from './brainstorm-web.ts';

export { privateAddress } from './brainstorm-web.ts';

export const DOWNLOAD_LIMITS = {
	/** One fetched file. */
	fileBytes: 50 * 1024 * 1024,
	/** One shallow clone. */
	cloneBytes: 200 * 1024 * 1024,
	fetchSeconds: 120,
	cloneSeconds: 300,
	redirectsMax: 5,
} as const;

/** The one request header a fetch sends (besides the Host the transport adds): no cookie, no authorization, nothing the session picks. */
export const DOWNLOAD_USER_AGENT = 'agent-planner-brainstorm-download/1';

/** The folder of the workspace a fetched file lands in by default. */
export const DOWNLOADS_FOLDER = 'downloads';

/** Why a URL may not be downloaded by `fetch` or `clone-url` (and so not followed to by a redirect), or null: https only, and every rule of the WebFetch guard. */
export function downloadUrlProblem(raw: unknown): string | null {
	if (typeof raw === 'string' && !/^https:\/\//i.test(raw)) return 'only https URLs are downloaded';
	return webFetchProblem(raw);
}

/** The plain file name a fetched URL is saved under when `--out` is not given: its last path segment, or `download`. */
export function downloadName(url: URL): string {
	let last = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
	try {
		last = decodeURIComponent(last);
	} catch {
		// keep it raw
	}
	return last.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+/, '').slice(0, 64) || 'download';
}

/** The folder name a cloned URL gets: its last path segment without `.git`, or `repo`. */
export function cloneName(url: URL): string {
	const last = (url.pathname.split('/').filter(Boolean).at(-1) ?? '').replace(/\.git$/i, '');
	return last.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+/, '').slice(0, 64) || 'repo';
}
