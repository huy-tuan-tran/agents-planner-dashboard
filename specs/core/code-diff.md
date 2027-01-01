# The git viewer

Part of the core, always present with no switch (the user's decision of 2026-12-08, [`../decisions.md`](../decisions.md)): the **Changes** view of a review item linked to code, of one commit and of the Main session chat.
It was the `git-viewer` add-on until then; its code is the `code-diff/` folder of the server and of the page.

## A review item's changes

A review item linked to code (`pending.ts add review|edit --commits ... --worktree`) shows an **Item** / **Changes** switch under its title.
**Changes** lists the item's commits and its changed files, one collapsible diff per file, from `GET /api/review-diff`.
In a project across repos the commits are read in the item's repo ([`projects.md`](projects.md), "A project across repos"); an item with no repo, or one whose repo the project no longer lists, reads the home repo.
A diff too large to show lists its files with counts only and says so.

## The chat's changes

A **Conversation** / **Changes** switch sits in the chat's header.
**Changes** shows the files this session changed, read again from its transcript's Edit and Write results (merged per file in the order first touched), and the commits made since its first record.
For a project that lists more than one repo (a plan of it reads the same list), the view is grouped by repo, in the project's order: each repo has a heading, its own commits since the session's first record (`git log --since` run in that repo) and the files the session changed in it, with paths relative to that repo; a repo with no commits says so, and files outside every listed repo come last under their own heading.
A file is told apart by its full path, so the same relative path in two repos is two files.
A project with one repo or none listed shows as before: no headings, the home repo's commits.
The route is `GET /api/chat-diff?plan=<id>` or `?project=<id>`: read only, it sends nothing to a session, and it is not one of the chat engine's routes.
A transcript over 4 MB is read from its tail only, and the view says so.
`#changes` opens this view, and `#changes/<sha>` scrolls it to that commit ([`overview.md`](overview.md), "Detail page and deep links").

## Routes

`GET /api/review-diff?plan|project=<id>&item=<id>` and `GET /api/chat-diff?plan|project=<id>`: read only, fixed git commands, every git string drawn as text ([`routes-and-security.md`](routes-and-security.md), "Routes" and "Security notes").

`GET /api/commit-diff?plan|project=<id>&item=<id>&sha=<7 to 40 hex>[&repo=<name>]` (`apps/server/src/code-diff/commit-diff.ts`) answers one commit's changes in the same shape (`git show --format=` with the other routes' fixed arguments, capped the same way). It is bound like `/api/review-diff`: the page sends the item the link was opened from, and the server serves the commit only when that item names it, in its `commits` field (the same parser) or as a `#commit/<sha>...` link in its body (`parseInternalHref`); the sha is resolved by `git rev-parse --verify --end-of-options <sha>^{commit}` and the full sha must start with the named prefix, so a branch or tag named like a sha, another branch's commit or an unreachable one is `404`. For a project of several repos a member repo's name only selects a folder the project lists (an unknown name reads the home repo, as a review item does).

## Links from a summary card

A Session summary card ([`autopilot.md`](../addons/autopilot.md), "The summary card and a reopened choice") links every commit and changed file into this view: `#commit/<sha>` opens a dialog with that commit's files (`apps/web/ui/detail/CommitDialog.svelte`, state in `commit-state.svelte.ts`, applied by `applyRoute` in `apps/web/ui/tabs/route.svelte.ts`, which then drops the hash so the same link works again); `#commit/<sha>@<repo>` names a member repo of the project; `#commit/<sha>[@<repo>]/<repo-relative path>` (each segment percent-encoded) opens only that file's diff and scrolls to it (`ChangesView.svelte` with its `commit` prop, `fileIndexOf` in `changes-view.ts`). A `#commit` link works on an item's page (it needs the item to name the commit); the dialog says so when the server answers 404. The existing `#changes` and `#changes/<sha>` still open the Main session's own Changes view. The forms are built and checked by `packages/core/src/domain/summary-links.ts`: the sha is 7 to 40 lowercase hex, the repo a plain name, the path has no empty, `.`, `..`, `.git`, `/`-containing, `\\` or control-character segment and at most 300 characters.

## Where it lives

- Server: `apps/server/src/code-diff/` (`routes.ts`, `review-diff.ts`, `commit-diff.ts`, `chat-diff.ts`, `git-read.ts`, `chat-changes.ts`, `unified-diff.ts`); `route-table.ts` lists `CODE_DIFF_ROUTES` with owner `core` and the `read` guard, so no switch skips them and every guard and the commit's binding to the item stay as above.
  The chat session of a page (`sessionIdOf`) is `apps/server/src/page-session.ts`, since the chat engine's subagent route reads it too; Live activity's repo watches (`apps/server/src/repo-watch.ts`) sit beside it.
- Page: `apps/web/ui/code-diff/` (`ChangesView.svelte`, `changes-view.ts`); `DetailPanel.svelte`, `ChatSection.svelte` and `CommitDialog.svelte` import `ChangesView.svelte` directly. The per-file `DiffView.svelte` stays in `apps/web/ui/chat/`, since a chat tool run draws its edit with it, and a `diff` fence in a doc or review card (the Session summary's Code changes excerpts, `MarkdownBlock.svelte`) is drawn with it too.
- An old `<data>/addons.json` that still names `git-viewer`, on or off, is read as before: the entry is no add-on, so it is ignored and `addons.ts list` prints `warning: git-viewer: not an add-on (any more), ignored`; `addons.ts on|off git-viewer` refuses it as "no add-on" ([`../addons/README.md`](../addons/README.md), "The switch").

## Tests

`apps/server/test/review-items/git-read-repos.test.ts`, `chat-changes.test.ts`, `unified-diff.test.ts`, `apps/web/test/review-items/changes-view.test.ts`, `e2e/review-items/review-diff.test.ts` (it also covers `/api/commit-diff` and its binding to the item), `review-diff-repo.test.ts`, `chat-diff.test.ts` (it also checks the routes answer with no `addons.json` and with an old file that names `git-viewer` off) and `chat-diff-repos.test.ts`; the route owners in `apps/server/test/core/route-table.test.ts`; the old-file warning in `packages/core/test/addons/addon-switch.test.ts` and `e2e/addons/switch.test.ts`.
