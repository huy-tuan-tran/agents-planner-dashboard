// The links a session summary card holds and the dashboard page follows: `#review/<id>` (an item's detail page) and `#commit/<sha>[@<repo>][/<repo-relative path>]`
// (the git viewer on a commit, with one file opened). The writer builds them here and the page's Markdown reader checks them here, so the two cannot drift: a
// target that is not exactly one of these shapes is no link, and the page draws the whole `[label](target)` as text. The href a page uses is rebuilt from the
// parsed parts, never taken from the target as written. No scheme, no host, no `..`, no backslash, no control character gets through. Pure.

export const COMMIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/;
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
const ITEM_PATTERN = /^[a-z0-9][a-z0-9-]{2,79}$/;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
const SEGMENTS_MAX = 20;
const PATH_MAX = 300;

export type InternalLink = { kind: 'review'; id: string } | { kind: 'commit'; sha: string; repo: string; file: string } | { kind: 'anchor'; id: string };

const ANCHOR_PATTERN = /^code-[a-z0-9]+(-[a-z0-9]+)*$/;
const ANCHOR_MAX = 100;

/** The id of a task's entry in the card's Code changes section: `code-<plan>-<task>`, lower case letters, digits and single dashes only. */
export function codeAnchor(plan: string, task: string): string {
	return `code-${plan}-${task}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, '').slice(0, ANCHOR_MAX).replace(/-+$/, '');
}

export const isCodeAnchor = (id: string): boolean => id.length <= ANCHOR_MAX && ANCHOR_PATTERN.test(id);

// encodeURIComponent keeps ( and ), which would end a Markdown link target early.
const encodeSegment = (segment: string): string => encodeURIComponent(segment).replace(/[()!'*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

export const reviewHref = (id: string): string => `#review/${id}`;

/** The hash that opens the git viewer on a commit (of the named member repo, when the task's repo is not the home repo), and on one file of it when `file` is given. */
export function commitHref(sha: string, repo = '', file = ''): string {
	return `#commit/${sha}${repo ? `@${repo}` : ''}${file ? `/${file.split('/').map(encodeSegment).join('/')}` : ''}`;
}

/** What a hash target names, or null when it is not exactly one of the two shapes (then it is not a link). */
export function parseInternalHref(target: string): InternalLink | null {
	const anchor = /^#(code-[^/]+)$/.exec(target)?.[1];
	if (anchor !== undefined) return isCodeAnchor(anchor) ? { kind: 'anchor', id: anchor } : null;
	const review = /^#review\/([^/]+)$/.exec(target)?.[1];
	if (review !== undefined) return ITEM_PATTERN.test(review) ? { kind: 'review', id: review } : null;
	if (!target.startsWith('#commit/') || target.length > PATH_MAX * 3 + 120) return null;
	const [head = '', ...rest] = target.slice('#commit/'.length).split('/');
	const [sha = '', repo = '', extra] = head.split('@');
	if (extra !== undefined || !COMMIT_SHA_PATTERN.test(sha) || (head.includes('@') && !REPO_PATTERN.test(repo))) return null;
	if (rest.length > SEGMENTS_MAX) return null;
	const segments: string[] = [];
	for (const raw of rest) {
		let segment = '';
		try {
			segment = decodeURIComponent(raw);
		} catch {
			return null;
		}
		if (segment === '' || segment === '.' || segment === '..' || segment === '.git' || /[/\\]/.test(segment) || CONTROL_PATTERN.test(segment)) return null;
		segments.push(segment);
	}
	const file = segments.join('/');
	return file.length > PATH_MAX ? null : { kind: 'commit', sha, repo, file };
}

/** The canonical href of a target the page may follow, or null. */
export function internalHref(target: string): string | null {
	const link = parseInternalHref(target);
	if (!link) return null;
	if (link.kind === 'anchor') return `#${link.id}`;
	return link.kind === 'review' ? reviewHref(link.id) : commitHref(link.sha, link.repo, link.file);
}
