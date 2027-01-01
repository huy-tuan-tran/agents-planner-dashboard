#!/usr/bin/env bun
// The project's main session drives its Brainstorm session (the user, 2026-12-09: "yes Main session can control the Brainstorm session for faster integrate";
// specs/addons/chat-engine.md, "The Brainstorm session"). The message it sends is marked "from the project's main session (not the user)", is never the user's words
// (so it cannot unlock a delete of a card) and shows in the Sessions tab's Brainstorm session chat labeled as the main session; every call is a trace line (actor
// `main-session`). Only the project's registered main session may run it (checked here against the sessions registry and again by the server).
//   bun $AGENT_PLANNER_HOME/apps/cli/brainstorm.ts status --project <id> [--json]
//       running or not, idle or busy, its model and effort
//   bun $AGENT_PLANNER_HOME/apps/cli/brainstorm.ts start --project <id> --trace <id|new>
//       starts the Brainstorm session when none runs (a send never starts one)
//   bun $AGENT_PLANNER_HOME/apps/cli/brainstorm.ts send --project <id> ("<text>" | --file <path>) [--timeout <seconds>] --trace <id|new>
//       sends one message (at most 4000 characters) to the running, idle session, waits for its reply and prints it (default wait 300 s, at most 660 s). Refused with exit
//       1 while the session is busy (the user's questions come first) or not running. After a timeout the session keeps answering: `last` prints the reply once it is done.
//   bun $AGENT_PLANNER_HOME/apps/cli/brainstorm.ts last --project <id>
//       the reply to this project's latest `send` (kept in the server's memory only), or its state
//   bun $AGENT_PLANNER_HOME/apps/cli/brainstorm.ts compact|clear|stop --project <id> --trace <id|new>
//       the fixed /compact, a new session (the old one stopped), or stop; each only while the session is idle
// Session: $CLAUDE_CODE_SESSION_ID or --session <id>. Exit codes: 0 done, 1 refused or no reply, 2 bad usage, 3 the chat-engine add-on is off.
// It talks to the dashboard server on loopback only (POST /api/ask/main) and starts no process.

import { offRefusal, runBrainstormCli } from './src/addons/installed.ts';

const refusal = offRefusal('chat-engine', 'brainstorm.ts');
if (refusal) {
	console.error(refusal);
	process.exit(3);
}
await runBrainstormCli();
