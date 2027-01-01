#!/usr/bin/env bun
// The context library: notes, links and documents agents store and search later (specs/addons/library.md). The files under
// <data folder>/library/items/ are the truth; index.sqlite is rebuilt from them (packages/core/src/storage/library-index.ts).
//
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts note "<text>" --title "<t>" [--summary "<s>"] [--tags a,b] [--plans a,b] [--related <id>]... --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts link <url> --title "<t>" (--description "<d>" | --fetch) [--tags a,b] [--plans a,b] [--related <id>]... --trace <id|new>
//        (--fetch: the worker reads the page, on a public domain only, and writes the description; the text is marked source: web)
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts add (<file.md> | --body-file <path> | --from-doc <plan>:<doc>) --title "<t>" [--summary "<s>"]
//        [--tags a,b] [--plans a,b] [--contexts <file.json>] [--related <id>]... --trace <id|new>
//        (--contexts: {"<chunk number or chunk id>": "<context>"}; chunk 0 is the summary chunk)
//     On note, link and add, an item that looks like an existing one is refused until the agent picks one of:
//        --update <id>        the same fact, said better or more completely: edits that item (its old text goes to its history)
//        --supersedes <id>    the decision changed: saves this one and hides the old one from search (repeatable)
//        --new                a different angle: saves this one and links both as related
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts edit <id> [--title ...] [--summary ...] [--text "<body>" | --body-file <path>] [--description ...] [--url ...]
//        [--tags a,b] [--plans a,b] [--related <id>]... --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts list [--kind note|link|doc] [--tag <t>] [--pending] [--json]      show <id> [--chunk <n>]
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts remove <id> --trace <id|new>       (moved to items/archive/; its feedback is kept)
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts restore <id> --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts refresh <id> --trace <id|new>       (copies an item made with --from-doc from its doc again)
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts supersede <old> --by <new> --trace <id|new>      unsupersede <old> --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts reindex [--embeddings]              (rebuilds the index from the files; --embeddings also
//        drops every vector and embeds every chunk again, starting the embedder when none runs)
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts search "<query>" [--k 20] [--kind note|link|doc] [--tag <t>] [--plan <id>] [--expand]
//        [--include-superseded] [--no-feedback] [--verify | --no-verify] [--context "<what you are working on>"] [--json]
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts search "<query>" --all [--k 20] [--kind ...] [--tag <t>] [--include-superseded] [--json]
//        (every dashboard on the machine's list, read only; specs/addons/library.md, "Search every repo")
//        (search needs a session id, no trace id; --verify: specs/addons/library.md, "The verifier")
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts process [<id>]   (the worker; note, link and add start it in the background; an id retries
//        that one item; specs/addons/library.md, "The worker")
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts feedback <search id> (--useful <item> | --not-useful <item>) --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts feedback --list [--item <id>] [--json]      feedback --clear <item> --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts eval [--generate [--retry]] [--no-verify] [--json] --trace <id|new>   (the user's; specs/addons/library.md, "Evaluation")
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts session              (who is the library session, and how to reach it; needs no ids)
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts session register --name <your ListAgents name> --trace <id|new>     session release --trace <id|new>
//        (the session that curates the library for the others; specs/addons/library.md, "The library session")
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts session start [--project <id>] --trace <id|new>     session stop --trace <id|new>
//        (the library session in the dashboard's own tmux session dashboard-library_<project>; no Orca, no UI)
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts ask "<request>" --trace <id|new>      answers <ask id>
//        (types the request into that session only, one at a time, and prints its answer; specs/addons/library.md, "Asking the library session")
//   bun $AGENT_PLANNER_HOME/apps/cli/context.ts setup [--backend transformers|ollama]   (run by the user, once: the only step that uses the
//        network; specs/addons/library.md, "The embedder")
// Every command that changes an item needs a session id and a trace id; what a write refuses: specs/addons/library.md, "Items".
// The worker and the verifier (src/addons/library/library-worker.ts) run `claude -p` on the user's own login; `session start` runs the
// library session's terminal `claude` in tmux, the way session.ts starts a main session (claude-env.ts).
// The body is the library add-on's (src/addons/library/context-cli.ts): with the add-on off, context.ts exits 3 before it loads any of it.

import { offRefusal, runLibraryCli } from './src/addons/installed.ts';

const refusal = offRefusal('library', 'context.ts');
if (refusal) {
	console.error(refusal);
	process.exit(3);
}
await runLibraryCli();
