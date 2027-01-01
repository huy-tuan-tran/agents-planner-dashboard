// The `commits` field of a review item: `<sha>..<sha>` (a range) or `<sha>,<sha>,...` (a list), read from a command line and again from the
// item file by the server. Every sha is checked here before any git command sees it, so a request or a hand-edited item can never put an option
// or a revision expression (`--output=x`, `HEAD~3`, `a...b`) into a git argument list.

export const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/;
export const COMMITS_MAX = 50;

export type CommitRefs = { kind: 'range'; from: string; to: string } | { kind: 'list'; shas: string[] };

export function parseCommitRefs(raw: string): { ok: true; refs: CommitRefs } | { ok: false; error: string } {
	const text = raw.trim();
	if (!text) return { ok: false, error: 'no commits given' };
	if (text.includes('..')) {
		const parts = text.split('..');
		const [from, to] = parts;
		if (parts.length !== 2 || !from || !to) return { ok: false, error: `"${text}": a range is exactly <sha>..<sha>` };
		const bad = [from, to].find((sha) => !COMMIT_SHA_RE.test(sha));
		if (bad !== undefined) return { ok: false, error: `"${bad}" is not a commit sha (7 to 40 lowercase hex characters)` };
		return { ok: true, refs: { kind: 'range', from, to } };
	}
	const shas = text.split(',');
	const bad = shas.find((sha) => !COMMIT_SHA_RE.test(sha));
	if (bad !== undefined) return { ok: false, error: `"${bad}" is not a commit sha (7 to 40 lowercase hex characters)` };
	if (shas.length > COMMITS_MAX) return { ok: false, error: `at most ${COMMITS_MAX} commits per item` };
	return { ok: true, refs: { kind: 'list', shas: [...new Set(shas)] } };
}

export function formatCommitRefs(refs: CommitRefs): string {
	return refs.kind === 'range' ? `${refs.from}..${refs.to}` : refs.shas.join(',');
}

/** Every sha the refs name, endpoints of a range included. */
export function shasOf(refs: CommitRefs): string[] {
	return refs.kind === 'range' ? [refs.from, refs.to] : refs.shas;
}

/** The same refs with each sha replaced (the CLI stores full shas, so a later short-sha clash cannot change what the item points at). */
export function mapShas(refs: CommitRefs, resolve: (sha: string) => string): CommitRefs {
	return refs.kind === 'range' ? { kind: 'range', from: resolve(refs.from), to: resolve(refs.to) } : { kind: 'list', shas: refs.shas.map(resolve) };
}
