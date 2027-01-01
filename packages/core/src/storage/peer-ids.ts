// The patterns of a peer session's ids. Kept in a module that imports nothing, so locations.ts can reach them through worktree-pointer.ts
// without an import cycle (sessions.ts imports membership.ts, which imports locations.ts).

/** A peer's key: 128 random bits as hex, the `[agent-planner peer <key>]` marker in its brief. */
export const PEER_KEY_RE = /^[0-9a-f]{32}$/;
/** A peer's workspace: `current` (the main session's worktree) or a child worktree's name, as peers.ts builds it (`<plan>-<first task>-<4 hex>`). */
export const PEER_WORKTREE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
