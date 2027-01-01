// Copies the files a chat reply shows into the chat-visuals/ folder of the session's owner (the root plan's, or with --project the project's),
// so the reply can name them on a line of their own:
//   ::visual{file="<name>" title="<what it shows>"}
// An image (.png .jpg .jpeg .webp .gif, at most 5 MB) shows in the chat; an HTML page (.html, at most 512 KB) shows in a sandboxed frame
// that may run inline scripts and the dashboard's /vendor/mermaid.js and /vendor/chart.js, with no network (specs/core/terminal-and-chat.md).
//
//   bun $AGENT_PLANNER_HOME/apps/cli/chat-visual.ts add <file>... --trace <id|new> [--plan <id> | --project <id>]
//
// A file keeps its name, which must be plain (letters, digits, . _ -); at most 8 files per add (a reply shows at most 8 visuals); an existing
// name is never replaced (an earlier reply may show it). A sub plan's visuals go to its root plan, whose chat it shares; a project's main
// session adds its own with --project <id>. Traced as visual.add, in the plan's or the project's trace.
// The command is the chat-visuals add-on (specs/addons/chat-visuals.md): with the add-on off it exits 3 and loads none of it.

import { offRefusal, runChatVisualCli } from './src/addons/installed.ts';

const USAGE = 'usage: chat-visual.ts add <file>... --trace <id|new> [--plan <id> | --project <id>]';

const refusal = offRefusal('chat-visuals', 'chat-visual.ts');
if (refusal) {
	console.error(refusal);
	process.exit(3);
}
if (process.argv[2] !== 'add') {
	console.error(USAGE);
	process.exit(2);
}
await runChatVisualCli();
