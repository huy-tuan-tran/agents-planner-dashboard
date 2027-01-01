// What a Changes view shows, with no DOM: the answer of GET /api/review-diff and GET /api/chat-diff as sections (one per commit, range, saved
// worktree diff or chat session), each file's title and counts, and the notes the page says. Pure, so it is unit tested; ChangesView.svelte
// only draws what it returns. Every string comes from git or a transcript and is drawn as text.

import { formatClock } from '../lib/format.ts';
import { pageQueryOf } from '../lib/page-ref.ts';
import type { ChatPatchHunk } from '../lib/types.ts';

/** A Changes view: the code a review item links to (`item`), or what the page's chat changed (`item` null). */
export interface ChangesProps {
	page: string;
	item: string | null;
	/** A commit a link asked to scroll to. */
	focusSha?: string | null;
	/** With `item` null: show this one commit (a summary card's link) instead of the chat's changes, opening `file` when it names one. */
	commit?: { sha: string; repo: string; file: string; item: string };
	label: string;
}
import { url } from '../lib/base.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

export interface ChangedFile {
	path: string;
	oldPath: string | null;
	status: 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';
	additions: number;
	deletions: number;
	binary: boolean;
	/** A commit's sha, `range`, `worktree` or `session`. */
	source: string;
	/** A chat of a project with several repos: the repo that holds the file. */
	repo?: string;
	hunks: ChatPatchHunk[];
}

export interface ChangedCommit {
	sha: string;
	subject: string;
	author: string;
	date: string;
	/** A chat of a project with several repos: the repo it was made in. */
	repo?: string;
}

export interface ChangesReply {
	files: ChangedFile[];
	commits: ChangedCommit[];
	/** A chat of a project with several repos: the repo names in the project's order. Absent: one repo, nothing to group. */
	repos?: string[];
	tooLarge: boolean;
	truncated: boolean;
	problems: string[];
	/** A review item's saved worktree diff: when it was saved, else ''. */
	worktree?: string;
	/** A chat's: the first record's time. */
	since?: string;
	session?: string | null;
}

export const shortSha = (sha: string): string => sha.slice(0, 8);

/** The listed commit a chat link's sha token names: the link carries whatever 7 to 40 hex characters the reply wrote, a row is keyed by the full sha. Null when none matches. */
export function focusedCommitSha(reply: ChangesReply, token: string | null): string | null {
	if (!token) return null;
	const wanted = token.toLowerCase();
	return reply.commits.find((commit) => commit.sha.toLowerCase().startsWith(wanted))?.sha ?? null;
}

export const reviewChangesUrl = (page: string, itemId: string): string => url(`/api/review-diff?${pageQueryOf(page)}&item=${encodeURIComponent(itemId)}`);
/** One commit (a summary card's link): `item` is the card it was opened from, which must name the commit; the repo is a member repo's name, '' for the home repo. */
export const commitChangesUrl = (page: string, sha: string, repo: string, item: string): string => url(`/api/commit-diff?${pageQueryOf(page)}&item=${encodeURIComponent(item)}&sha=${encodeURIComponent(sha)}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`);
export const chatChangesUrl = (page: string): string => url(`/api/chat-diff?${pageQueryOf(page)}`);

export interface ChangeSection {
	/** The sha for a commit's section (the page scrolls to it), else the source word. */
	key: string;
	title: string;
	files: ChangedFile[];
}

export interface ChangeGroup {
	/** The repo's name; '' for files outside every listed repo; null when the reply is not grouped (a review item, a one-repo chat). */
	repo: string | null;
	commits: ChangedCommit[];
	sections: ChangeSection[];
}

/** The reply as groups to draw: one per repo of a several-repo chat (the project's order, a repo with no change included, files outside every repo last), else one group holding it all. */
export function changeGroups(reply: ChangesReply): ChangeGroup[] {
	if (!reply.repos?.length) return [{ repo: null, commits: reply.commits, sections: changeSections(reply) }];
	const group = (repo: string, matches: (entry: { repo?: string }) => boolean): ChangeGroup => ({
		repo,
		commits: reply.commits.filter(matches),
		sections: changeSections({ ...reply, files: reply.files.filter(matches) }),
	});
	const groups = reply.repos.map((name) => group(name, (entry) => entry.repo === name));
	const listed = new Set(reply.repos);
	const outside = group('', (entry) => !entry.repo || !listed.has(entry.repo));
	return outside.sections.length || outside.commits.length ? [...groups, outside] : groups;
}

/** One section per source, in the order the files came; a commit's title is its short sha and subject. */
export function changeSections(reply: ChangesReply): ChangeSection[] {
	const sections: ChangeSection[] = [];
	for (const file of reply.files) {
		let section = sections.find((entry) => entry.key === file.source);
		if (!section) {
			section = { key: file.source, title: sectionTitle(file.source, reply), files: [] };
			sections.push(section);
		}
		section.files.push(file);
	}
	return sections;
}

function sectionTitle(source: string, reply: ChangesReply): string {
	if (source === 'worktree') return reply.worktree ? `Uncommitted changes, saved ${formatClock(reply.worktree)}` : 'Uncommitted changes';
	if (source === 'range') return 'All changes in the range';
	if (source === 'session') return 'Edited in this chat';
	const commit = reply.commits.find((entry) => entry.sha === source);
	return commit ? `${shortSha(commit.sha)} ${commit.subject}` : shortSha(source);
}

/** The line a file's summary shows before its counts: its path, or `old -> new` for a rename or copy. */
export function fileTitle(file: ChangedFile): string {
	return file.oldPath && (file.status === 'renamed' || file.status === 'copied') ? `${file.oldPath} -> ${file.path}` : file.path;
}

export const fileCounts = (file: ChangedFile): string => (file.binary ? 'binary' : `+${file.additions} -${file.deletions}`);

/** What the page tells the reader besides the files: a diff too big to show, a cut list, whatever could not be read. */
export function changesNotes(reply: ChangesReply): string[] {
	const notes: string[] = [];
	if (reply.tooLarge) notes.push('Some changes are too large to show here: those files are listed with their counts only.');
	if (reply.truncated) notes.push('The list or a diff was cut at a size limit.');
	notes.push(...reply.problems);
	return notes;
}

export function changesSummary(reply: ChangesReply): string {
	const files = reply.files.length;
	const additions = reply.files.reduce((sum, file) => sum + file.additions, 0);
	const deletions = reply.files.reduce((sum, file) => sum + file.deletions, 0);
	return files === 0 ? 'No changes.' : `${plural(files, 'file')} changed, +${additions} -${deletions}`;
}

/** The changed file's hunks as DiffView takes them: a binary or too-large file has none and shows a note instead. */
export const fileNote = (file: ChangedFile): string => (file.binary ? 'Binary file: no text diff.' : file.hunks.length === 0 ? (file.additions || file.deletions ? 'Too large to show: counts only.' : 'No line changes (a mode change or an empty file).') : '');

/** The index of the file a link named (its repo-relative path), or -1. */
export const fileIndexOf = (reply: ChangesReply, file: string): number => (file ? reply.files.findIndex((entry) => entry.path === file) : -1);
