# Chat engine - Agent Guide

The chat engine runs a main session with no terminal: the server starts a chat host (`host.ts`) on the user's click, the host drives the user's installed `claude` through the Agent SDK, and the page shows its rows and permission cards.
Behaviour is in `specs/addons/chat-engine.md`, "Chat engine"; its routes and every button on its page are the user's (root `AGENTS.md`).

## Rules

- **The user starts it.** A page request never starts a long-lived process on its own: the user's **Start chat session** or **Resume in chat** click is the start, or, in a running chat session, the user's own `/clear` sent or `/resume` pick, which replace that host (`../routes/chat-host.ts`).
- **Cards are answered only by the user's click** (`prompts.ts`), never on an agent's request.
- **The chat engine never offers or accepts `bypassPermissions`.**
- **The guard hook is a tripwire, not a boundary** (`guard-hook.ts`, its logic in `packages/core/src/domain/dashboard-guard.ts`, shared with `apps/hooks/tool-guard.ts`): it reads a call's text, so a determined script gets past it (`specs/core/daemon-and-hooks.md`, "The tool guard").
- **The sandbox is the boundary** (`sandbox.ts`; what it allows: `specs/addons/chat-engine.md`, "The chat session's sandbox").
  A change that loosens it needs the user's OK and the manual checklist in `specs/core/testing.md`.
- **A host runs in its dashboard's folders**: on the machine server the server starts it with that dashboard's environment and switches (`apps/server/src/switches.ts`), keeps its record in that dashboard's `.runtime/`, and `host.ts` is the one other place that reads folders from the environment (`test/core/server-state.test.ts`).
- **The Brainstorm session (`host.ts --ask`) reads anywhere but a secret, writes only ask cards and its Brainstorm workspace, and is no one's main session** (it is fed a plain chat message by `POST /api/ask/chat` as well as ask cards, and a marked message from the project's registered main session by `POST /api/ask/main`, never recorded as the user's words, and by the dashboard's handoff messages, `apps/server/src/addons/chat-engine/handoff.ts`; its two commands that write are `ask-card.ts` and `brainstorm-workspace.ts`, the exact commands `askToolDecision` allows, each with its own subcommands and options only (`--body-file` and every workspace path inside the workspace), and **Claude Code never runs them: the policy's decision carries the parsed words (`host`), `askHook` has `runOnHost` (`host.ts`) run them and answers the call with their output, and `canUseTool` denies them**, because Claude's sandbox cannot be their fence (the card tool needs the project's data folder; a workspace command runs under its own Seatbelt profile, `packages/core/src/integrations/brainstorm-sandbox.ts`, which cannot nest in another sandbox), so its Claude sandbox keeps only the working folder; its Write and Edit tools reach only the Brainstorm workspace (`brainstorm/temp/`: 2 GB capped, no symlink or hard link, traced; the path and the check are `packages/core/src/storage/brainstorm-workspace.ts`, nowhere else)): it never touches the registry, keeps the default permission mode (plan mode's prompt forbids its workspace writes; the policy is the one gate), loads no settings file, and every tool call goes through `askToolDecision` (`ask-policy.ts`) as its hook and its `canUseTool`; a new tool, program, path it may read or place it may write needs a hostile-input case in `apps/server/test/main-session/ask-policy.test.ts` (`specs/addons/chat-engine.md`, "The Brainstorm session").
- **The host talks only on its socket** and makes no network request itself (`specs/core/routes-and-security.md`, "What can send input or start a process").

## The Agent SDK is optional

- Load `@anthropic-ai/claude-agent-sdk` only with a dynamic `import()`, never at the top of a file the server, a CLI or a hook loads at start: the server starts without it and the engine says why it is off.
- How it is pinned and installed: `specs/core/daemon-and-hooks.md`, "The Agent SDK"; `bun run test:chat-engine` is the only test command that needs it.

## Testing it

Only against a throwaway dashboard with `DASHBOARD_HEADLESS=on` and `DASHBOARD_CLAUDE_BIN` pointing at `packages/test-support/fake-claude-cli.mjs`, never a live one and never your real `claude` (`specs/core/testing.md`, "Throwaway dashboard").
