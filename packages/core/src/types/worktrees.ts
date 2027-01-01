// The worktree record: who owns a git worktree and what is known of its lease (specs/setup/worktrees.md, "Worktree lifecycle").

/** The worker that holds a worktree, one level up: a nested worker's parent, so ownership rolls up to the session that started the chain. */
export interface WorktreeParentOwner {
	kind: string;
	id: string;
	/** The task the parent works on: when it is terminal, this worktree is too (the cascade). */
	task?: string;
}

export interface WorktreeRecord {
	/** The worktree folder, a real path. Git's own list is checked against it before anything is removed. */
	path: string;
	/** The branch checked out there when it was registered (never deleted, and compared with what git says now). */
	branch: string;
	/** The real path of the repo's main checkout: the repo whose `git worktree list` must name `path`. */
	repo: string;
	/** The task scope that owns it: a plan id, or `project:<id>`. */
	scope: string;
	/** The tasks it was made for; it may go once all are terminal. Empty: no task is known (only a kept merge or `peers.ts close` can free it). */
	ownerTasks: string[];
	/** What holds it: peer, subagent, nested-subagent, plan-session, orca-worker, workflow-agent or any other slug. */
	ownerKind: string;
	/** The session or process id that made it. */
	ownerSession: string;
	parentOwner: WorktreeParentOwner | null;
	/** The merge-base with main when it was registered (computed from git then; the allowlist never reads it, it is for the user). Empty in an old record. */
	baseCommit: string;
	/** The branch was seen to hold a commit outside main (at registration or at a later look): only then does "reachable from main" mean it was merged. Absent: not seen. */
	ownCommit?: boolean;
	/** Who made it, for the user to read. Whether Orca removes it is asked of Orca at the time, never read from here. */
	via: 'git' | 'orca';
	/** The random lease token of the `git worktree lock` this record put on it: the lock is the record's own only when its reason ends in it. Absent: no lease. */
	token?: string;
	/** The reason of the `git worktree lock` this record put on it (it ends in the token), or null when it holds none (an Orca worker's worktree is left to Orca). */
	lock: string | null;
	createdAt: string;
	/** When a command last changed or confirmed this record (a sweep that changes nothing leaves it as it is). */
	lastSeen: string;
	/** The destructive card filed for it: the sweep files one per worktree and then keeps quiet. */
	card?: { id: string; at: string; reason: string };
}
