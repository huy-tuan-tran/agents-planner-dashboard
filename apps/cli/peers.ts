#!/usr/bin/env bun
// Peer sessions: Orca workers a main session opens for the plans it handles (specs/core/terminal-and-chat.md, "Peer sessions"). The main session is
// their Orca coordinator; this CLI checks, reserves, writes the brief, starts the worker and records Orca's receipt. Orca does the rest (waking
// the main session, follow-ups, releasing terminals), through its own commands.
//   bun $AGENT_PLANNER_HOME/apps/cli/peers.ts open --plan <id> --task <id>[,<id>...] [--own-worktree] --trace <id|new>
//        task peers, opened by the session that handles the plan (mainSessionFor): its plan session, or its project's main session
//   bun $AGENT_PLANNER_HOME/apps/cli/peers.ts open --project <id> --plan <plan> --trace <id|new>
//        a plan session for one of the project's plans, opened by the project's main session in a child worktree; it registers as the plan's
//        session when it links
//   bun $AGENT_PLANNER_HOME/apps/cli/peers.ts open --project <id> --task <id>[,<id>...] --trace <id|new>
//        task peers for tasks on the project itself (plan.ts --project), opened by the project's main session, always in a child worktree; the
//        peer's plan and taskPlan are the project's `project:<id>` scope
//   bun $AGENT_PLANNER_HOME/apps/cli/peers.ts status --plan <id> | --project <id> [--json]
//        each peer with Orca's live state; drops the peers Orca closed (terminal released: no longer tracked, as the dashboard's poll does)
//        and deletes the child pointers of worktrees that are gone
//   bun $AGENT_PLANNER_HOME/apps/cli/peers.ts close <key> --trace <id|new>
//        closes a finished peer, by its opener's main session: checks its worker is done (or lost) in Orca, and for a child worktree that the worktree is
//        clean and its branch merged into the checkout's branch; then orca orchestration worker-release, orca worktree rm (deleting the merged
//        branch), drops the peer and, for a plan session, ends its plan's registration (the plan goes back to the project's main session)
//   bun $AGENT_PLANNER_HOME/apps/cli/peers.ts forget <key> --trace <id|new>
//        drops a reservation whose start has an unknown outcome, so its tasks are free again
//   bun $AGENT_PLANNER_HOME/apps/cli/peers.ts delegate --project <id> | --plan <id> --task <id>[,<id>...] --worktree <path> --brief-file <path> [--mode <mode>] --trace <id|new>
//        by the main session: a new session in a split pane (or a detached tmux session) takes the work over, in an existing worktree; then
//        `confirm <key>` and `report <key> --body-file <path>`, run by that session, and `close <key> [--stop]`
// Running `open` again for the same tasks retries a start whose outcome was unknown (--retry-request with Orca's request id) or that failed
// (--retry-of its dispatch), adopts the dispatch an unknown start left (worker-show), or retries a worker Orca lost (its dispatch abandoned or
// failed, its terminal gone) with --retry-of in the same worktree, never a second launch. Exit codes: 0 done, 1 refused by
// the current state or by Orca, 2 bad usage.
// The body is the peers add-on's (src/addons/peers/main.ts, specs/addons/peers.md): with the add-on off, peers.ts exits 3 before it loads any of it,
// so nothing is opened, closed or forgotten; the peer records already in the registry stay readable, and the plan-delete guard still counts them.

import { offRefusal, runPeersCli } from './src/addons/installed.ts';

const refusal = offRefusal('peers', 'peers.ts');
if (refusal) {
	console.error(refusal);
	process.exit(3);
}
await runPeersCli();
