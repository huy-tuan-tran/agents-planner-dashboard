---
title: Ask-only session: a read-only chat-engine session per project, beside the Main session chat?
---

## Question

How should the ask-only session beside the main session run, and how is "never writes" enforced?

## Context

This is a security boundary: a session that must not write, run state-changing CLIs or message other sessions. The user asked on 2026-12-03 for "an ask only session beside with the main session, to ask things without interrupting the main session context" (`specs/roadmap/backlog.md`, "Ask-only session beside the main session"). It would read the board, inbox, docs, specs, code, git, traces and the library, and have its own chat next to the Main session chat.

The constraint the user set when the library session was built: "the dashboard only manage the context session, other session still work as before dont touch them". So the dashboard manages the library session's lifecycle, and main sessions, peers and chat sessions start and run as before (`specs/addons/library.md`, "The library session"; `AGENTS.md`, "Rules that cross apps"). The ask-only session is a later, separate request.

What exists:
- Chat engine (`apps/server/src/addons/chat-engine/chat-host/`, `specs/core/terminal-and-chat.md`, "Chat engine"): `claude` through the Agent SDK, started only on the user's click, one host per plan or project, cap of 3, off by default (`DASHBOARD_HEADLESS=on`). Modes offered: default, accept edits, plan, auto; never bypass and never `dontAsk`. Tool calls become permission cards the user clicks. Commands run in a sandbox that cannot reach the host's socket. A guard hook is a tripwire, not a boundary. A chat session becomes the plan's main session, so a second one beside it is new.
- Library session (`apps/cli/src/library-session.ts`, `library-ask.ts`): a terminal `claude` in the tmux session `dashboard-library_<project>-<hash>`, one per dashboard, `--permission-mode dontAsk` plus an allowlist: `Bash` only for `bun <home>/apps/cli/context.ts ...` (no `session`, `ask`, `answers`, `$(`, backticks), `Read`/`Grep`/`Glob` only in the project's repos and data folder, never `.env*`, `*.pem`, `id_*`. Only `context.ts ask` types into it, and only into its idle prompt (`specs/routes-and-security.md`, "What can send input or start a process").
- Every process the dashboard starts is listed in `specs/routes-and-security.md`, "Processes and network". Any option adds a row.

What can escape any read-only setup: a Bash command that writes, an allowed `bun` CLI that changes state (`plan.ts`, `pending.ts`, `peers.ts` all write), and a message to a session (`SendMessage`).

## Options

- **(a) A second chat-engine session per project, in its own chat, in plan mode with a read-only tool list (recommended).** Read-only by the SDK's tool allowlist (Read, Grep, Glob, and `Bash` only for read CLIs such as `plans.ts list`) plus plan mode as a second line; every other call is denied, not carded. Escapes: an allowed read CLI that also writes (needs a per-subcommand allowlist), and `SendMessage` (deny it). It reuses the sandbox, cards and page, and starts only on the user's click, so it does not touch main, peer or library sessions as they run. It strains the cap of 3 hosts and the rule that a chat host is the plan's main session (it must not register as one). Needs the engine on. About 60k tokens plus an eval if a skill line changes.
- (b) A second dashboard-owned tmux session like the library session, with its own `dontAsk` allowlist. Same enforcement as the library session (a deny-by-default allowlist, so no prompt can open). Escapes as above. One per project or per dashboard. No page chat without new code to type into it and read answers (a new input path, like `context.ts ask`), so it widens "what can send input" and adds a process row. It fits the user's rule best (the dashboard owns only sessions of its own kind), but the page chat would be new surface. About 90k tokens plus an eval.
- (c) The library session also answers the user's questions in a page chat. Cheapest, no new process, but it mixes roles: its allowlist reaches only `context.ts`, so it cannot read git, traces or the board directly. Widening the allowlist raises the risk of the one session that other sessions type into. It also needs the page to type into a session, which the repo's rule forbids today. About 40k tokens, and the weakest fit.
- (d) Do not build a session: check whether Claude Code's own side questions, sent from the Main session chat, already cover it. No new process and no new boundary, but it is not the separate session the user asked for, and it still shares the main session's terminal. About 10k tokens to check and document.

## Recommendation

Pick (a), with one ask session per project, `plan` mode as a second line, a deny-by-default tool list (Read, Grep, Glob and per-subcommand read CLIs, no `SendMessage`, no `Agent`), and the sandbox unchanged. It needs the user's click to start, so no hook, agent or peer starts it.
It keeps the page chat the user asked for and adds no new way to type into a terminal, so main, peer and library sessions stay as they run today.
Complete takes (a) with read CLIs allowed one subcommand at a time. To make it tighter, comment "no Bash": then it gets only Read, Grep and Glob (safer, but it reads the board's files instead of the CLIs' summaries).
