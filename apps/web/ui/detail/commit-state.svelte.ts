// The commit a `#commit/<sha>[@<repo>][/<path>]` link asked the git viewer to show (a session summary card's links), and whether its dialog is open.

export interface CommitTarget {
	sha: string;
	/** A member repo of the project; '' for the home repo. */
	repo: string;
	/** A repo-relative path to open in the diff; '' for the commit's whole file list. */
	file: string;
	/** The review item the link was opened from: the server serves a commit only when that item names it ('' when the link is not on an item's page: the server refuses). */
	item: string;
}

export const commitView = $state<{ open: boolean; target: CommitTarget | null }>({ open: false, target: null });

export function openCommitView(target: CommitTarget): void {
	commitView.target = target;
	commitView.open = true;
}

export function closeCommitView(): void {
	commitView.open = false;
	commitView.target = null;
}
