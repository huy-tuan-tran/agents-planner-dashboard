# Talking to the main session, and Docs

Part of the dashboard specs (the index is [`README.md`](../README.md)).

## "Tell main session to pick up" button

The **Ready for pickup** section has a button that types one fixed sentence into the main session's terminal, so you do not have to tell it yourself: *"Dashboard: N item(s) are waiting in Ready for pickup (plan launch). Pick them up now: follow the dashboard sync reminder, act on each, then run pending.ts done. [nudge:<6 hex>]"*. The typed message arrives as a normal user prompt, which also fires the sync hook that lists the items and their traces. One click sends it (there is no arm-and-confirm step any more: the Main session chat is already one-click, and the message is plainly visible). It goes through the same send-and-verify code as the chat, appears in the Main session chat as a normal prompt, and the result is shown under the button and in the chat's status line.
This is one of two places the dashboard writes to a terminal (the other is the Main session chat of a terminal session), kept deliberately narrow (`POST /api/pickup/nudge`, same Origin / header / JSON guards as the other POSTs):
- the body only names a plan; the sentence is built on the server from a count, the plan id and a random nonce, never from the request or from item titles (item text is written by agents and is treated as untrusted);
- the target is the terminal the plan's main session registered for itself, and only while that session is alive (found as described under "Terminal transports"; if it cannot be found it says so and types nothing);
- it needs at least one item in pickup, is refused (`429`) if repeated within 15 s, and runs fixed commands through the plan's terminal transport (see "Terminal transports"), nothing from the request reaches a shell;
- **typed is not submitted, so the result is proven from the session transcript.** Claude Code writes a user line to the session's `.jsonl` only when a prompt is actually submitted (text left in the input box never appears there). After typing, the server watches the transcript for a new user line containing the nonce, for up to 6 s (`DASHBOARD_CONFIRM_MS`). A session in the middle of a turn holds the prompt instead and writes a queue entry for it at once (a `queue-operation` enqueue, then a `queued_command` attachment when the prompt reaches its turn): the enqueue confirms the send as *queued* (the session takes it after its current step) with no extra Enter, and the attachment as submitted (`promptArrival` in `apps/server/src/transcript.ts`; `apps/server/test/main-session/send-confirm.test.ts`). Not seen: it presses **one bare Enter** (types nothing, does nothing on an empty prompt; see the screen rule below) and watches again. Still not seen: it falls back to `orca terminal read --screen` and reports what the screen shows: *stuck in the input box*, *waiting on a prompt* (permission or menu) or *unknown*, with the last lines in a "Main session terminal" box under the button. The button says **Submitted (seen in its transcript)** only for the first case; anything else says what is wrong and never claims success. The transcript format is not a public contract: if it cannot be read the result is "could not confirm", never "Submitted";
- **the screen is looked at before anything is typed**, by every send of this server into a terminal (this button, the chat box, Send to agent now and the notices): with a question or a permission prompt open, unsent text in the input box, or no input box, nothing is typed, the route answers `409` with that reason, and the page shows it (`noticeBlocker`, `apps/server/src/main-session-io.ts`).
  It is looked at again before the one bare Enter, which is pressed only on a screen that can be read, with no prompt open and a box that is empty or holds only the text just sent.
  With no screen at all (the read failed) the text is typed by every sender, without that Enter.
  Orca can give its raw accumulated output in place of a screen (`source` `screen-unavailable` or `stream`): the page shows those lines and its keys work against them, but no input box is read from them.
  There a question on the bottom lines refuses every send, and so does unsent text Orca reports beside it (`draft`); with neither, what the user types or clicks to send (the chat box, this button, Send to agent now) goes, and notices and the auto-nudge are refused.
  Neither the second Enter nor a handoff's Enter is ever pressed without a rendered screen, and a handoff types and clears nothing there.
  A `[Pasted text #n]` placeholder counts as the sent text only when that was over 800 characters or 4 lines or more and its `+N lines` is the text's count of line breaks.
  Answering a question or a dialog stays with the screen keys under the chat (`POST /api/chat/key`), which type no text.
- each press is a `pickup.nudge` event (`pickup.nudge.failed` if the terminal could not be reached) in the traces of the items it covers, with the outcome; a press the first look at the screen refuses leaves no event;
- `DASHBOARD_NUDGE=off` removes the route. The button is disabled with an explanation when nothing is in pickup or the main session is not alive.

## Terminal transports (Orca, tmux, herdr, or a session the dashboard owns)

The pick-up button and the chat need to type into the main session's terminal and read its screen. That goes through a **transport**, and Orca is not required:

| Transport | Used when | How |
|---|---|---|
| **Orca** | the session was registered from an Orca terminal (`--register-main` records `$ORCA_AGENT_PANE` and the handle) | `orca terminal list/send/read`; handles go stale when Orca restarts, so the terminal is looked up again by pane id, then by saved handle, then by a pane whose output names the session id. Orca leaves unsent text out of the screen it returns and reports it in `draft`: the transport puts it back on the prompt line (`withDraft`, `domain/screen-state.ts`), so every reader sees the box as it is |
| **herdr** | the session runs in a herdr pane (registered from inside herdr: `--register-main` records `$HERDR_PANE_ID`, e.g. `w7:p8`, when `$HERDR_ENV=1`) | `herdr pane get` (is it there), `pane send-text <pane> <text>` then `pane send-keys <pane> enter`, `send-keys ctrl+c` / `esc`, `pane read <pane> --source visible` for the screen (any JSON shape is accepted, or plain text). The server process needs the `herdr` binary on its PATH; the pane id shape and key names come from herdr's own documentation, so check a first send in your herdr setup |
| **tmux** | the session runs in a tmux pane (registered from inside tmux: `--register-main` records `$TMUX_PANE` and the tmux socket), or in a session the dashboard owns (below) | `tmux send-keys -l -- <text>` then `Enter` (typed literally, no shell, no key-name parsing), `send-keys C-c` / `Escape` / `Up` / `Tab` and the like (a digit with `-l --`), `capture-pane -p` for the screen |

**Order (`auto`, the default).** Orca first when the session was registered from Orca; if Orca is not running or the terminal is not found there, tmux when a tmux target is registered, then herdr when a herdr pane is registered. A session registered only from tmux or herdr never asks Orca. `DASHBOARD_TRANSPORT=orca`, `=tmux` or `=herdr` forces one (`DASHBOARD_HERDR_BIN` / `DASHBOARD_TMUX_BIN` / `DASHBOARD_ORCA_BIN` override the programs). Every answer says which one was used ("via tmux"), and a failure names both reasons, for example "could not reach Orca; the tmux pane %7 is not running". With neither registered the button and chat are off and say how to fix it. Everything that reads (the conversation, sync reminders, traces) never needs a terminal.

**Choosing the transport when the dashboard starts.** `auto` is the default (`--transport auto|orca|tmux|herdr`); to pin it:
```
bun "$AGENT_PLANNER_HOME/apps/cli/daemon.ts" up --transport orca      # started from an agent in Orca: use Orca only
daemon.ts restart --transport tmux  # a tmux setup: use tmux only (herdr: --transport herdr)
daemon.ts set transport tmux --trace new   # the default for later starts, hooks included
```
Order of precedence: `--transport` on `up` / `start` / `restart`, then `DASHBOARD_TRANSPORT`, then the saved `set transport` value, then `auto`. `daemon.ts status` shows the transport the running server was started with, and the chat status line shows it when it is not `auto` ("terminal: tmux only"). The transport is read at start, so after `set transport` run `daemon.ts restart`. On the machine server each dashboard has its own: the saved `set transport` value in that dashboard's `.runtime/daemon-settings.json`, never the environment of the project that started the server ([`overview.md`](overview.md), "Switches"). A pinned transport never falls back to the other one.

**A session the dashboard owns** (`session.ts`), for anyone without Orca, or to have the dashboard start, stop and bring the session back by itself:
```
bun "$AGENT_PLANNER_HOME/apps/cli/session.ts" start --plan launch [--resume] [--force] [-- <extra claude args>]   # tmux session "dashboard-launch" running claude
session.ts status --plan launch | attach | stop | restart
```
- `start` creates the tmux session in the project root, runs `claude --session-id <new uuid>` in it, and registers that id as the plan's main session with the tmux target (like `--register-main`; a live main session of the plan refuses it unless `--force`, and then nothing is started). `attach` is a plain `tmux attach` (detach with Ctrl-b d; it keeps running). `stop` kills the tmux session but keeps the registration, so `start --resume` (or `restart`) continues the same conversation (`claude --resume <id>`).
- `start --resume` (and the page's **Resume**) is refused while a process still holds the session id, with the message `a process still holds the session id <id> (pid <n>, terminal <tty>, in <folder>, registered in <place>)`, and nothing starts: a second copy would write the same transcript.
  It is the same check **Resume in chat** makes (`sessionHeldBy` in `packages/core/src/storage/session-holders.ts`: a `~/.claude/sessions/<pid>.json` naming the id whose pid runs with the id on its command line).
  `restart` gives the `claude` it just stopped up to 5 seconds to exit first.
- tmux and the `claude` in it never get the terminal identity of whoever started `session.ts` (the machine server, the main session): every `ORCA_*` and `HERDR_*` variable, the parent `TMUX` and `TMUX_PANE`, `CLAUDECODE` and `CLAUDE_CODE_SESSION_ID` are removed from the environment it runs tmux with (`terminalClaudeEnv` in `packages/core/src/integrations/claude-env.ts`), and the ones a tmux server that already runs holds in its global environment are unset for `claude` (`env -u`).
  Otherwise the session's hooks would register the starter's Orca pane as its terminal.
- Needs `tmux` on the machine (`brew install tmux`); without it the command says so and points at the Orca route. `DASHBOARD_TMUX_BIN` / `DASHBOARD_CLAUDE_BIN` override the programs (tests use `packages/test-support/fake-tmux.ts`).
- The page can start and stop this same session too: its **Start Claude session**, **Resume** and **Stop session** buttons call `POST /api/session/start` / `POST /api/session/stop`, which run `session.ts start|stop` for a root plan with a fixed argv and a fixed first prompt, rate limited and traced (see [routes-and-security.md](routes-and-security.md)). `DASHBOARD_SESSION_START=off` removes both routes and the chat engine's start (see "Chat engine"); starting and stopping is then only a command you or the main session run.
- tmux target names are checked against `^(%<n>|dashboard-<plan>)$` and the socket path against `^/[A-Za-z0-9_./-]+$` before every command; nothing from a request reaches tmux or Orca except the validated chat text (typed literally) and one of the keys `interrupt`, `escape`, `enter`.

## Main session chat (Main session tab)

A chat window with the plan's main session: the **Sessions** tab (called Main session until 2026-12-09; the main session's chat is its first area, the Brainstorm session's chat, with the `chat-engine` add-on on, the second below it, each with its own heading and scroll area), the first tab of a plan page and of a project page (a project page's is the project's main session) and the one a browser opens the first time.
The user's own messages show their recorded id small beside them (`m_...`, click to copy): the id a gated command cites with `--user-msg` (the server sets `msgId` on a user row from the ledger by its text, or from the id line a chat session was given; the Brainstorm chat reads it from the first line of the prompt, `[message id m_...]`; the page sends a `clientKey` with each send so a repeat is not sent twice; [`data-and-inbox.md`](data-and-inbox.md), "Brainstorm"). A message of the main session in the Brainstorm chat has none.
**Refresh and handoff**, under the chat's heading, hands this session over to a fresh one and hints when its context is nearly full ([`overview.md`](overview.md), "Refresh and handoff").
It keeps polling while another tab shows (the tab title count and the banner read its cards) and pauses while the browser tab is hidden.
`#main` and `#chat` open it.
The right sidebar holds **Review** (see "Review in the right sidebar" below) above Live activity, which folds to a single header line (the ▸ button; collapsed by default, remembered per browser).
The main session is one of two kinds, and the chat shows either one the same way:

| Kind | Who runs it | How the box sends | What else the page offers |
| --- | --- | --- | --- |
| **Terminal session** | You, in Orca, tmux or herdr, or the dashboard's own tmux session (`session.ts`) | One line typed into its terminal, through a transport | **Stop** and **Esc** keys, **Show terminal**; prompts are answered in the terminal |
| **Chat session** | The dashboard's chat host, with no terminal (see "Chat engine") | The message goes to the session itself, with its newlines and pasted images | A composer with a permission mode and a model selector, `/` hints, cards for every prompt |

**Pasted images.** Cmd+V of a screenshot or a copied image (or a dropped image file) in the box attaches it: a thumbnail chip above the box with an × to remove it, up to 5 images (PNG, JPEG, WebP or GIF, 5 MB each) per message.
- A **terminal session** keeps the images in the page until Send; each is then uploaded through `POST /api/chat/image` (stored by content hash under the dashboard's data folder, `packages/core/src/storage/chat-paste.ts`, the attachments storage's reserved `chat-paste` folder) and `/api/chat/send` types the text and then one `[image: <absolute path>]` token per image on the same line (a newline typed into the terminal would submit), which Claude Code reads as a file. The recorded words are the text alone; the row cuts the tokens off and shows the images as thumbnails through `GET /api/attachments/<page>/chat-paste/<name>` (`pasted` on the row, `src/user-message-rows.ts`).
- A **chat session** keeps its own path: the image is uploaded at once (`/api/chat/attach`, held in memory for the next message, at most 4, 3.75 MB each) and goes to the SDK as an image content block, with no file.
- The Brainstorm composer has no image paste.
Pure rules (which clipboard entries are images, the caps): `apps/web/ui/chat/paste-view.ts`, `apps/web/test/main-session/paste-view.test.ts`.

Either way the conversation is **read from the session transcript** (`~/.claude/projects/*/<session id>.jsonl`, the file Claude Code appends to) and shown as rows.
New rows arrive within about a second (the server tells open pages over the WebSocket; with SSE only the page polls every 2 s while the tab is showing).
Everything is drawn as text (Svelte `{...}` interpolation or `textContent`), never as markup; the frames in "Rich content in replies" are the one exception.
- **What a row is.**
  - **Replies and prompts** are markdown (headings, lists, code), with code highlighted and images and visuals drawn as described in "Rich content in replies".
  - **Thinking** is collapsed under a "Thinking" line.
  - **Tool calls** fold: a run of calls in a row shows as one line, such as "Ran 3 commands · Edited 2 files", and opens to each call's input and output. A built-in tool shows its own name; an MCP tool (`mcp__<server>__<tool>`) a short label, the server without its plugin or claude.ai prefix and its generic words and the tool's underscores as spaces (`mcp__plugin_chrome-devtools-mcp_chrome-devtools__navigate_page` reads "Chrome: navigate page"), with the raw name in the label's tooltip (`mcpToolLabel` in `apps/web/ui/chat/chat-view.ts`; test: `apps/web/test/main-session/chat-view.test.ts`).
  - **An edit** shows its diff, with `+` and `-` lines in the done and blocked colours, scrolling sideways when a line is long.
  - **Status lines** mark an interrupted turn, a compacted conversation, the dashboard's own check (the Stop and reminder hooks), a message from another session, a usage limit and an API error.
  - **A local command** (`/context`, `/model`, `/clear`) is one row folded under its command line, with its output inside, ANSI colour codes stripped, as text.
    Claude Code writes it as two `system` records of subtype `local_command` (the command line, then the output; older versions: two `user` records holding the same `<command-name>` and `<local-command-stdout>` tags), and the log joins them (`apps/server/src/chat-rows.ts`, `localCommandChanges`).
    A command that prints nothing shows its line alone.
    The command record also confirms a `/command` sent from the box (`promptArrival` in `transcript.ts`), so no extra Enter follows it.
  - Text and thinking are capped at 6000 characters, tool output at 4000 characters and 200 lines; a cut row says it is clipped.
  - This is more than the earlier `[used Bash]` lines: see "The conversation is served in full detail" in [routes-and-security.md](routes-and-security.md).
- **Size.** The tab is as wide as the main column and as tall as the window (less 16px above and below, as the sticky sidebars), never under 34rem, with the message box at its bottom; the chat log takes all the height the section head, the open cards, the terminal and the box leave, never under 10rem, and open cards take at most 45% of the tab and scroll.
  Scrolled to the tab, the whole chat is on screen: at 1440x900 the log is about 625px, where filling only what the header left gave it about 300px (the user's request, "mainsession chat longer").
  The header above the tab (the banners below) puts the box below the fold until the page scrolls.
  Test: `apps/web/test/main-session/chat-screen-layout.test.ts`.
- **Cards waiting on you.** A banner on every tab says what the open cards ask; its **Answer it** opens the Sessions tab and scrolls to the cards. The browser tab's title counts them too.
- **Harness blocks in a prompt are drawn as notices, not as the user's words** (the user's request, 2026-12-09: "chat ui should show message better instead of plain text for <task-notification> ..."). A user-role row's text can hold what Claude Code and the dashboard inject: `<task-notification>` (`<task-id>`, `<status>`, `<summary>`, `<result>`, `<usage>`, `<worktree>`), `<system-reminder>`, hook output (`<Event> hook success: ...`, `[dashboard sync ...`, `AUTOPILOT IS ON ...`), `<agent-message from="...">`, `[SYSTEM NOTIFICATION - NOT USER INPUT]` and `<local-command-caveat>`, `<command-name>`, `<command-args>`, `<local-command-stdout>`. `apps/web/ui/chat/notice-parse.ts` cuts them into typed segments (tolerant: an unknown tag stays text, an unclosed known tag runs to the end, a same-named nested tag stays inside; bounded: at most 200000 characters read and 60 wrappers per text; a plain-text harness line runs to the end of its text), `notice-view.ts` decides what each says and `NoticeBlock.svelte` draws it, every field as `{...}` text only. A task notification is a compact block (status icon, the summary's first line as the title, task id, status and duration as meta; the rest of the summary, the result, usage and worktree folded); one whose summary says "security" is a warning block with the rest of the summary as "Findings". An agent hand-back reads "Report from subagent <short id>" with its body as Markdown (no visuals), folded past 8 lines. A reminder and hook output are one muted line (first line shown, rest folded); a local command is a `/command` chip with its output folded. A row of wrappers only is drawn as notice blocks with no "You" bubble or header; the user's own words in the same row stay in the bubble. Open or closed is per row and not kept. Assistant rows are never parsed. Tests: `apps/web/test/main-session/chat-notices.test.ts`.
- **A question the session asked (`AskUserQuestion`) is shown in the chat, read only** (the user's request, 2026-12-09: "Used AskUserQuestion should be show in chat ui, now it only show in terminal"). The chat's rows come from the session's transcript (terminal session) or its host (chat session), and an `AskUserQuestion` call used to be one folded tool row with its input as a JSON string. Its row now carries the call's `questions` (`questionsOfInput` in `apps/server/src/chat-rows.ts`: at most 4 questions of 6 options, each text cut, a field of the wrong type dropped, a call with no valid question stays a plain tool row), and the page draws it as its own block, `QuestionBlock.svelte`, never folded into a run of tools: each question's header chip, the question, every option's label and description, "several can be chosen" for `multiSelect`, and while the call has no result "Waiting for your answer in the session". When the result arrives the same block marks the options that were chosen (read back from `User has answered your questions: "<question>"="<answer>", ...`; an answer matching no option, the "Other" text, is shown as typed; a refused or interrupted call reads "Not answered"). **The block has no button and sends nothing:** a terminal session's dialog is answered in its terminal (no key press is sent from the page: the dialog's keys, its tabs and the "Other" text box are Claude Code's own screens, which no key table of `transports.ts` covers and no check here could keep in step), and a chat session's is answered on its prompt card (`PromptCard.svelte`, above), as before. The text is the transcript's, drawn as `{...}` text only, in the Main session chat, a subagent's transcript and a peer's window. No new route, so nothing in "What can send input or start a process" changes.
- **Following.** While you are at the bottom, new rows scroll into view; showing the tab again goes to the newest row.
  Scroll up to read and the log stays put; an **N new** pill shows how many rows arrived since, and a click (or scrolling to the bottom) clears it.
- **Sending to a terminal session.** The box works like Claude Code's own: **Enter sends, Shift+Enter or a backslash right before Enter (the backslash is replaced by a new line, nothing is sent) adds a line** (`backslashNewline`, `isSendKey` in `apps/web/ui/chat/chat-view.ts`, used by `ChatSection.svelte`, so the Brainstorm composers, which have their own handler, are untouched; an IME Enter and a selection keep the browser's behaviour).
  The server keeps the lines (`cleanChatMessage` in `apps/server/src/main-session-io.ts`: CRLF to LF, tabs to a space, control characters dropped, line ends trimmed, one blank line at most in a row, 200 lines and 4000 characters at most) and drops trailing backslashes and spaces at the very end of the message (a typo like `update status\` would otherwise sit unsubmitted, as Claude Code reads that backslash as a new line, and the next message would join it); a message left empty is refused as empty.
  A line is typed with the transport's literal text call; between two lines the transport types `\` and presses Enter, which Claude Code keeps as a new line in every terminal (no paste mode needed: tmux `send-keys -l` and `Enter`, herdr `send-text` and `send-keys enter`, Orca `--text` and `--enter`), and a final Enter submits once (`typeLines` in `packages/core/src/integrations/transports.ts`; a failed line stops before that Enter). A one-line message is typed as before. The transcript needle is the message's first line (`messageNeedle`), because a transcript line holds the newlines escaped; the ledger of the user's words records the text with its newlines. A chat session already took the lines as they were.
  **The Update status button** sits next to Send in the Main session chat's box (the terminal session's and the chat session's, which share the composer).
  A click sends the user's own message "update status" through exactly the path Send uses (`sendDeps()` in `apps/web/ui/chat/chat-state.svelte.ts`, then `POST /api/chat/send`), so it is a normal user prompt and a pending row like a typed one, not a notice.
  What is already in the box (text and images) stays untouched and is not sent; the button is off while a send is under way, like Send.
  The main session answers in the shape of the `status-update` skill (`skills/status-update/SKILL.md`: Now, Running, Done since your last status, Waiting on you, Next, Lessons, one next action), read-only; while autopilot is on it also updates the open session summary card (`remind.ts --resummarize`) or creates one (`remind.ts --summarize`, reason `status`, no pause) and names it in one line, unless the user said not to touch it.
  Tests: `apps/web/test/main-session/status-update-button.test.ts`.
  **The message shows at once, and stays until the transcript has it** (the user, 2026-12-10: "when the Brainstorm session is doing somethings, when i send a message mid way, there nothing render on ui or sign of my message received or not, then it will magically appear later"; the same bug was in this chat: a busy Claude Code queues a typed message and writes it to the transcript only when the turn ends, and the old 15 s timer dropped the row before that). One pure module, `apps/web/ui/chat/pending-rows.ts`, serves this chat and the Brainstorm session's chat (`chat-engine.md`, "The Brainstorm session"). At the click the page shows the message as a pending row ("sending...") and clears the box, so typing can go on while the server checks the delivery. Then the row says what is true: **"Queued: the session is busy, it reads this next"** while the session works (the page's own working state, `working-status.ts`); plain "sent" for the first moments of an idle session; **"Sent, but not seen in the conversation"** only after the session has been idle for 20 s (`IDLE_NOT_SEEN_MS`, tracked by `idle-clock.svelte.ts`) and the transcript never showed the text (a message of only images, or a chat session that words it differently), and that note stays, it is never removed by time. **No timer ever drops a row:** it goes only when the transcript holds the same text (a queued row counts), so nothing shows twice and the real row replaces it. A message of only pasted images has its row too: the thumbnails with the same notes (queued while the session works, the quiet "Sent, but not seen" after 20 s idle), held by the next user row of image tokens (`[image: <path>]`) when the transcript shows one, never removed by time. A send that fails keeps its row (and its images), marked **"Not sent: <reason>"** with a **Retry** that sends the same text again (the images go back to the box); the status line says it too (`runSend`, `retrySend` in `apps/web/ui/chat/chat-view.ts`, `rowsWithPending`, `unheldPending` in `pending-rows.ts`; tests `apps/web/test/main-session/pending-rows.test.ts`, `pending-send.test.ts`).
  A message sent while the session is busy shows as **queued** in the chat: Claude Code writes a queue entry at once, the log turns it into a user row marked `queued`, and the `queued_command` record of the session taking it replaces that row (`apps/server/src/chat-rows.ts`; background-task, system and peer notices that are queued too stay out).
  The check looks at the transcript every 100 ms (`CONFIRM_POLL_MS`) for 6 s (`CONFIRM_WINDOW_MS`) before the one bare Enter, then waits 6 s more: the window and the single Enter stay as they were, since an Enter fired early can answer a permission prompt.
  Tests: `apps/web/test/main-session/pending-send.test.ts`, `apps/server/test/main-session/chat-queued.test.ts` and `send-confirm.test.ts`.
  The send is confirmed exactly like the pick-up button (transcript first, one extra Enter, then the terminal screen) and the status line under the box says *Delivered*, *stuck in the input box*, *waiting on a prompt* or *could not confirm*.
  You asked for an always-on chat, so there is no toggle: the guards are the other ones, below.
- **`/` commands of a terminal session** come from `GET /api/chat/commands?plan=<id>|project=<id>` (`apps/server/src/slash-commands.ts`, `routes/chat-commands.ts`), read from disk on each request, never cached: the built-in list, then the repo's, the user's and the enabled plugins' skills and commands, each with a `kind`.
  - **Kind**: `runs` (typing it runs it and the session answers), `menu` (it opens a menu in the terminal, such as `/model`) or `session` (it starts or resumes another session id, such as `/clear` and `/resume`).
    Skills and commands from disk are always `runs`.
  - **Where from**: a skill is `<root>/skills/<name>/SKILL.md` and a command `<root>/commands/**/*.md` (a nested folder is a colon: `git:sync`), for the repo's `.claude/` (the session's repo, as a resume picks it, `resumeFolder`), the Claude config folder (`~/.claude`, or `CLAUDE_CONFIG_DIR`) and each plugin enabled in the user, project or local settings (`enabledPlugins`, a later scope wins), found in `plugins/installed_plugins.json`.
    A name already listed is not listed again: the built-in first, then the repo, the user and the plugins; a plugin's is `<plugin>:<name>`.
  - **Links**: `~/.claude/skills` and the repo's `.claude/skills` are usually symbolic links, so a link is followed only when its real path is inside the repo, inside the config folder or inside the real path of the folder being listed (a repo's own folder must stay inside the repo; a plugin's inside the config folder), and each file is then read with the capped reader on that real path.
    A link out of those, a loop and a name that is not letters, digits, `.`, `_` and `-` (up to 64) list nothing.
  - **Text**: the first 16 KB of a file is read for its top-level `name`, `description` and `argument-hint`; a nested key is not one, control characters become spaces and a description is cut at 300 characters.
    At most 500 entries per folder, 3 folders deep and 1000 commands; `truncated` says a cap cut the list.
  Tests: `apps/server/test/main-session/slash-commands.test.ts`, `chat-commands.test.ts` and `e2e/main-session/chat-commands.test.ts`.
- **Up and Down recall the user's earlier messages** (the user, 2026-12-09: "allow press up arrow in chat ui to revisit the previous message of me"). In the Main session's box and in both Ask boxes (the Brainstorm panel's and the Brainstorm session chat's: `ChatComposer.svelte` with `apps/web/ui/chat/input-history.ts`), **Up** puts the user's previous sent message in the box and goes on to older ones, only while the caret is on the first line (or the box is empty) with nothing selected, so a multi-line draft still moves its caret; **Down** goes forward only from the last line and, past the newest message, puts back the draft the user was typing, which was kept. After Up the caret sits at the start and after Down at the end, so the key repeats. An edit of a recalled message ends the walk (the edited text is the draft). Shift, Ctrl, Alt, Meta and an IME composition are never recall. A menu's keys win: with the `/` hints open in the Main session's box the arrows still move through the hints (the mount's handler runs first and a key it handled is not recall), and the Ask boxes' menu turns recall off while it shows; the terminal screen view's arrows (`keyFromKeyboard`) are another element and unchanged. The history is the user's own sent messages only (a `/clear` or `/model` typed counts, a reply of the model never does): the last 50 per box, with no blank and no repeat of the last one, in `localStorage` under `dashboard.history.<box>.<page>` per dashboard (`perDashboardKey`), where `<box>` is `main`, `ask-log` (the Brainstorm session chat) or `brainstorm`; a refusing storage keeps it in memory. Tests: `apps/web/test/main-session/input-history.test.ts`.
- **Collapsing the panels.** In the Sessions tab the Main session's and the Brainstorm session's panels each have a chevron button at the left of their header (`CollapseButton.svelte`, `aria-expanded`, `aria-controls` naming the panel's log, reachable by keyboard). Collapsed, a panel shows its header row only (title, status, buttons): the body and the box are hidden by CSS and stay mounted, so polling and a draft go on. The other panel takes the freed height; both can be collapsed. The state is kept in `localStorage` per dashboard and page (`apps/web/ui/chat/collapse-view.ts`, `collapse-state.svelte.ts`) and restored on reload. While a collapsed panel's session works, the header carries the working row's text and seconds in one compact line, so folding hides no activity. Tests: `apps/web/test/main-session/sessions-collapse.test.ts`.
- **The working row.** While the session works, one temporary row sits under the last message (a pulsing dot, what it does, the seconds since the turn began) and is gone when the turn ends; it is never part of the history, and the page draws it from rows it already has (`apps/web/ui/chat/working-status.ts`, `ChatStatusRow.svelte`, mounted by `ChatLog.svelte`), sending and capturing nothing. A terminal session has no state of its own, so the transcript tail decides: a user message, a thinking block or a tool with no reply text after it is mid-turn (a tail older than 30 minutes, an interrupt or an assistant reply is not). The text: "Thinking..." (a message with no reply yet, or no open tool), "Running <Tool>: <its description, command or path, cut to 60 characters>" for a tool with no result, "Running agent: <description>" for a subagent, "Waiting for your permission" while a chat session's prompt card waits (a terminal's permission prompt is seen with **Show terminal** only). The time ticks on the page; the dot stands still under `prefers-reduced-motion`. Tool text is untrusted and drawn as text. Tests: `apps/web/test/main-session/working-status.test.ts`.
- **Stop and Esc** buttons (terminal session) press Ctrl-C (`--interrupt`) or Esc in that terminal, to stop a turn or close a menu. Stop is pressed at most once per 1.5 s: a second Ctrl-C quits an idle session.
  The key name is looked up in a fixed table (`routes-and-security.md`, "Type into a terminal session"), any name outside it is `400`.
  A chat session has **Stop** only (it interrupts the turn through the SDK); every other key answers `400` for it.
- **Show terminal** is a read-only view of the rendered terminal screen (`orca terminal read --screen`, refreshed every 2 s while open), for the permission prompts and menus that never reach the transcript.
  Open, it takes a bounded share of the window (6rem to 18rem, about a fifth of the height between) and scrolls inside itself; the tab keeps the window's height, the chat log gives the terminal its room and still fills the rest, and the log and its wrap keep at least 10rem, so the message box is never covered.
  A chat session has no terminal screen (`/api/chat/screen` answers `404`): its prompts are cards.
- **Answering a menu from the screen view.** While the view is open and focused, Up, Down, Left, Right, Space, Enter and the digits 1-9 from the keyboard, and the same keys with Tab from the buttons under it, are pressed in the terminal, one key per request.
  Tab is a button only, so the keyboard focus can leave the view.
  Each key names the id of the screen the page shows; when the terminal changed since, the server presses nothing, answers `409` with the new screen, and the page shows it and waits for the next press.
  The page never makes a key from the screen's text: a line that looks like a menu option is only text.
  Shift+Tab is not offered: it changes the permission mode. Use the terminal for that.
  Tests: `packages/core/test/main-session/transport-keys.test.ts`, `apps/server/test/main-session/screen-id.test.ts`, `apps/web/test/main-session/chat-screen-keys.test.ts` and `e2e/main-session/chat-keys.test.ts`.
- **Guards (`POST /api/chat/send`, `POST /api/chat/key`).** Same-origin, `x-dashboard: 1`, JSON, 16 KB body cap; the target is always the plan's registered main session (found as above), never taken from the request, and only while that session is alive and still runs in its registered terminal (a terminal another session started in is refused with `409` "the registered session no longer runs in that terminal", nothing typed: [`plans-and-sessions.md`](plans-and-sessions.md), "Main session per plan"); one send per 2 s per plan, one key per 150 ms per main session (also a chat session's interrupt, checked before the session is looked up), Stop once per 1.5 s for a terminal session (`429`); fixed `orca terminal` / `tmux` argvs for a terminal session; every send is a `chat.send` trace event (trace `tr_chat`, actor `user`, a 60-character preview and the delivery result) and a Live activity entry.
  To a chat session, the chat host writes that line (and `chat.command` for a slash command) once the outcome is known, so it survives a dashboard restart while the route waits; the route writes it only when the host never answered.
  This is a deliberate exception to the earlier rule "the dashboard never types user text into a terminal": anything that can reach `127.0.0.1:<port>` with a matching Origin can type into the main session, which can run commands, so keep the dashboard bound to localhost (it is) and set **`DASHBOARD_CHAT=off`** (on the machine server, `daemon.ts set chat off` for that dashboard) to remove sending, keys, the screen view and the whole chat engine (reading the conversation stays).
- When no main session is registered or it is not alive, the box and buttons are disabled and the status line says why; with none registered the box and **Show terminal** fold away.

A **Conversation** / **Changes** switch sits in the chat's header ([`code-diff.md`](code-diff.md)).

**Open transcript** sits on each agent of a folded **Ran N agents** row: it shows that subagent's own transcript (`<session>/subagents/agent-<id>.jsonl`, the file Claude Code writes for it) in the chat column, read only, in place of the conversation.
- The view has a **Back** button and a header with the agent's type, description, state and model (from its `agent-<id>.meta.json`), then its rows, drawn as the conversation's are (its prompt, replies, tool runs and edits); a prompt row says it came from the session or from its parent agent, since the user cannot type to a subagent.
- While the agent runs, new rows arrive every 2 s (`AGENT_POLL_MS` in `apps/web/ui/chat/agent-view.ts`); polling stops once its meta says it finished, while the tab is hidden and when the view closes. There is no live typing: subagents' streamed text never reaches the page.
- An agent it started has its own **Open transcript**, and **Back** goes one view up.
- A transcript not on disk yet is waited for (`AGENT_WAIT_ATTEMPTS` tries), then the view says none was found.
- **Conversation** and **Changes** leave the view.
  A file over 4 MB shows its last part only, and the view says so.
- The call finds its file through the meta's `toolUseId` (so it works while the agent runs), else the agent id its result names; when two metas claim one call, the first agent id in sorted order keeps it.
  The route is `GET /api/chat-agent` ([routes-and-security.md](routes-and-security.md)): read only, it sends nothing to a session, and it is not one of the chat engine's routes.
- Tests: `apps/web/test/main-session/agent-view.test.ts`, `apps/server/test/main-session/chat-agent.test.ts`, `e2e/main-session/chat-agent.test.ts`.

The chat labels each user row by where it came from: "You (web)" for a message typed in a dashboard chat box, "You (terminal)" for a prompt typed in the session's own terminal, and "Dashboard: <notice kind>" for text the dashboard typed (a notice, the nudge, a handoff's messages, which the Brainstorm chat cuts to one line naming the card), drawn like a notice block; only the first two show the message id. The record is the ledger's `channel` ([`data-and-inbox.md`](data-and-inbox.md), "Brainstorm"; `withMessageIds` in `apps/server/src/user-message-rows.ts`, `promptSource` in `apps/web/ui/chat/chat-view.ts`).

## Handoff

The user's **Refresh and handoff** click replaces a long-running session with a fresh one in the same place: a project's main session, or its Brainstorm session.
The card, its states and the session's command are in [`data-and-inbox.md`](data-and-inbox.md), "Handoff cards"; the text sessions follow is the `apd-session-handoff` skill.
This section is the server's side: `apps/server/src/handoff/`, `routes/handoff.ts`, and `addons/chat-engine/handoff.ts` for the two chat cases.

**The rule.**
A conversation is ended only when that session took the message that asked it, either filed its text or stayed idle without filing, and has finished what it was doing ("Not finished" below).
A filed text is no proof of that: a session can file and then ask the user something, be stopped, or still wait for a worker.
A send that succeeded is not proof: the session's own transcript must show the message after the point it was sent from, or the chat engine must have seen the session take it.
A queued message is proof enough to wait for, and not to file anything: that waits until the session took it.
In every doubt the card fails and nothing is cleared.

**The click** (`POST /api/handoff/start {project, kind: main | brainstorm}`) is refused with a sentence unless the session it would replace runs now and the skill file it is to follow is there.
It files the card before anything is typed, so the card takes down the running tasks (except a delegated session's, which runs on), and answers `{ok, id, changed}`; `changed: false` when one is under way already.
It is refused while an earlier handoff of that session kind is failed: the user runs that one again or discards it.

**The runner** looks at each handoff the user clicked for, once a second, reads the card and does the step it is at.
It acts only on the records of those clicks (`.runtime/handoff-runs.json`), never on a card it merely finds.
The step is on the card, and each message is claimed in the record before it is sent, so a restarted server carries on and sends nothing twice.
Right before anything is typed, stopped or started it reads the card again, so the user's **Discard** cancels the handoff: the record goes and nothing more is done.
A failure marks only the step the runner looked at: a `write` or a `take` that landed meanwhile wins.

**A main session in a terminal** (Orca, tmux or herdr; the `chat-engine` add-on is not needed).
1. Send the fixed hand-over message. A busy session gets it too: Claude Code queues it and reads it after its current step.
2. Once the text is on the card and the session has finished, send `/clear`.
3. The SessionStart hook moves the registration to the new session id (`followTerminalSwitch`); only that move counts, so a session registered from elsewhere fails the step.
4. Send the fixed take-over message to the new session, never to the old session id.

Every one of them is typed only into the registered session's own pane, with no dialog, no unsent text and a readable input box (`domain/screen-state.ts`).
`/clear` and the take-over message also need the prompt idle, and `Enter` is pressed once more only while the input box still holds exactly the message just typed and no dialog shows.

The hand-over message may go to a working session, where a permission question can open at any moment, so it is typed without `Enter` (the transports' `type`).
The screen is then read again, and `Enter` is pressed only with no dialog and an input box holding exactly that message; otherwise nothing is pressed.
A box that holds that message is the dashboard's own, not the user's unsent text: a later look, or a later run of the card, only presses `Enter` and never types it again.
What stays open: a key of the text itself can land on a dialog that opened within those milliseconds, and so can `Enter` between the second read and the press.
A message left in the box by a failed or discarded handoff stays there for the user to send or clear.

**A main session in the chat** takes the same steps through its chat host, which queues the hand-over message while it is busy, and `/clear` is the stop and start of the user's own `/clear` (`replaceChatSession`), without Start's first prompt.

**Not finished.**
An idle screen looks the same after Esc, after a usage limit, with a question asked in plain words and with a background agent still out, so the session's transcript is read for what came after the ask (`apps/server/src/handoff/unfinished.ts`).
It is looked at twice before a main session is ended, when the card leaves `written` and again right before `/clear` (in the chat, right before the session is replaced).

| What the transcript shows | What happens to a filed text |
| --- | --- |
| no sign the session got the ask: the text was filed before the dashboard asked, or the transcript cannot be read | the card fails |
| Esc after the ask, or a usage limit or API error as the last reply | the card fails |
| a reply that asks the user something | the card fails |
| a background agent that has neither reported nor been stopped with `TaskStop` | the card fails at once |
| a background agent's report that reached the session after the text was filed | the card fails: the text cannot hold it |

The failed card says what was found and what the user does next.
The user's **Complete** asks the session again, and only what follows that ask is read, so an answered question does not fail it again.
The report's time is the transcript record's, never taken as earlier than the records before it (a queued report's record keeps the time it was queued), against the time the text was filed; a text filed again after the report passes.

A question is looked for in the last reply of every turn since the ask: an answer to a Stop hook or a worker's report after a question does not hide it.
It is a question mark (`?`, full-width or Arabic) outside code blocks and inline code, in one of the last three paragraphs, list paragraphs such as options not counted, or a sentence that starts "Tell me which", "Tell me whether", "Let me know which" or "Let me know whether".

The Brainstorm session needs no look after its text: it has no agent or question tool, a question in its reply is part of the text it hands over, and nothing gives it work while it hands over.

**Known limits of "Not finished".**
A request worded another way ("Say which one you want.") is not seen as a question.
A question that the same turn's later message follows, without a turn's end between them, is not seen.
A command or monitor left running in the background is not looked for, only agents.
An agent's report that arrives after the filing is missed when its launch is more than the 4 MB of transcript read before the end; an agent still out is still seen, by the count at the last turn's end.
A report that reached the session before it filed counts as part of the text, also one that arrived while the session was writing that text.
The user's **Complete** on a card that failed on a question they did not answer asks again, and the old question no longer counts.

**A message of the user's after the text was filed** (in the ledger of the user's words, a chat box or terminal message of the project, not a comment) is not in the text.
Before `/clear`, such a message sends the handoff back to `requested`, and the old session is asked again; a ledger that cannot be read fails the step.
A slash command the user typed after the text was filed is not in the ledger, so it does not ask the old session again.
The ledger does not say which of the project's sessions a chat message went to, so one to the Brainstorm session asks the main session again too.

**The Brainstorm session** runs no commands.
The dashboard waits until it has finished answering, sends it the `Write` part of the skill's `Brainstorm` section and files its reply as the handoff text, with about the last 10 messages of the chat word for word.
A reply stopped with Esc, or cut off by a usage limit or an API error, is not the handoff text: the card fails and the session is not stopped.
The fresh session's answer to `Take over`, cut off the same way, fails the card too.
It then stops the session, starts a fresh one as the user's Start does, sends it the `Take over` part with the card's text framed as data, and on its answer takes and finishes the card itself, the answer's first line as the note.
While this runs, the routes that would give that session work refuse with `409`, so no message is lost with it; Stop and Interrupt stay, and end the handoff with a failure.
A missing skill file or part fails the handoff with that reason and sends nothing.
These messages are the dashboard's: none is recorded in the ledger of the user's words or carries a message id.

**Time limits** (`handoff/times.ts`, counted from the step's start).

| Step | Limit | Past it |
| --- | --- | --- |
| `requested` | 5 minutes, plus 3 when tasks were running (workers save first) | fails, saying what it waited for; a Brainstorm session still answering is waited for up to 15 minutes |
| `writing` | the same | see below |
| `written`, `clearing` | 3 minutes | fails, saying what it waited for |
| `starting` | 3 minutes | fails, saying the new session did not confirm |

**The old session wrote nothing.** At the limit of `writing`:

| What the dashboard sees | What happens |
| --- | --- |
| no sign that the session got the message | fails: the dashboard cannot see that the old session got the message |
| the message is queued and not yet taken | waited for, up to 15 minutes from the ask, then fails |
| a question, unsent text, an unreadable screen, or no session | fails, saying which |
| still working | waited for, up to 15 minutes from the ask, then fails |
| idle, and found idle at every look for the last minute | the facts are filed and the swap goes on; on a card that holds a text of the session's, it fails instead: the session was asked to bring its text up to date and did not, and the text stays |
| the same, but the user wrote to the project's sessions after the ask | fails: the facts alone would leave those words out |
| the same, but its transcript shows it has not finished ("Not finished" above) | fails, saying which and what to do |

One idle look proves nothing: a queued message is read between two turns.

A handoff no running server looked at for 15 minutes fails instead of going on, so an old click never clears a session hours later.

**Run again.**
The user's **Complete** on a failed card (`POST /api/pending/move`, `to: close`, loopback only) retries it from the failed step and records it for the runner again.
A retry past the text (`written`, `clearing`) while the old session still holds its place asks it again, so the text is brought up to date before anything is cleared.
A card whose old session is gone, so it could only fail again, is refused with a sentence that names **Discard**, and so is a new click while it is there.

**Known limit.** An input box that Claude Code left on the screen above a shell prompt still reads as an input box.
Only the fixed sentences and `/clear` can reach that shell.

## Chat engine (a main session with no terminal)

The chat engine, its sandbox and the way a session starts are the `chat-engine` add-on: [`../addons/chat-engine.md`](../addons/chat-engine.md), "Chat engine" and "The chat session's sandbox". The terminal Main session in this page works with the add-on off.

## Project chat sessions

A project has a main session too (see [`projects.md`](projects.md)), and it can run as a chat session the same way a plan's can.
- **Owner.** The chat host is keyed by its owner, `project:<id>` or `plan:<id>`, not by the root plan: `.runtime/chat-hosts/<owner>.json`, `.sock` and `.log` (the separator is a colon, which no plan id holds, so a key never collides with a plan id). The cap of 3 hosts counts plans and projects together, and a refusal names them (`plan beta, project apd`).
- **Sessions.** A project's chat session and a plan's are different session ids, so they never write the same transcript. Starting one on a project registers it in `projects` of `sessions.json` (the same registration rules); stopping parks it there; the host stops when its project leaves the disk.
- **Starting.** Only the user's **Start chat session** or **Resume in chat** click on the project page starts it (`POST /api/chat/start {project, mode}`); the project forms of `/api/chat/*`, `/api/pickup/nudge`, `/api/comments/direct` and `/api/session/*` are the user's like the plan forms, and no agent calls them. `DASHBOARD_SESSION_START=off`, `DASHBOARD_CHAT=off` and an engine that is off remove them for a project as for a plan.
- **Which session a plan page's chat shows.** It follows `mainSessionFor(plan)`: the plan's own plan session while alive, otherwise the project's main session (its host, its cards, its controls). The session buttons act on the page's own owner: the plan's plan session on a plan page, the project's main session on the project page.
- **A terminal session** for a project: `session.ts start --project <id>` (tmux session `dashboard-project_<id>`; the older `dashboard-project-<id>` is still found and stopped) or a terminal that runs `remind.ts --register-main --project <id>`.

## The Brainstorm session

The Brainstorm session (reads anywhere but a secret; writes only ask cards, through `ask-card.ts`, and files in its Brainstorm workspace; its model and effort are the user's per-project choice) is the `chat-engine` add-on's: [`../addons/chat-engine.md`](../addons/chat-engine.md), "The Brainstorm session".
The page offers **Refresh and handoff** on it too ([`overview.md`](overview.md), "Refresh and handoff").

## Peer sessions

Moved to the `peers` add-on: [`../addons/peers.md`](../addons/peers.md) (opening, linking a peer to its chat, child worktrees, states, cleanup and resume, the Sub chats tab, and what off means).

## Rich content in replies

A reply (and a prompt or tool result) is drawn with these:

| Level | What the reply writes | Drawn as |
| --- | --- | --- |
| **A. Code** | A fenced code block | Highlighted by a small tokenizer in the page (about 20 language names, no dependency), as text spans |
| **B. Images** | Images in a prompt or a tool result | The image (png, jpeg, webp, gif, at most 5 MB), click to enlarge; at most 12 images and 16 MB of image data per reply |

- **Math (beside level A: no frame, no script)** is the `math` add-on: [`addons/math.md`](../addons/math.md).
- **Visuals (an image file a `::visual` line names in level B, and levels C and D: `svg`, `html preview` and `mermaid` fences, HTML visual files)** are the `chat-visuals` add-on: [`addons/chat-visuals.md`](../addons/chat-visuals.md).
