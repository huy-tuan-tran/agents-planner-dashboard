# Dashboard pages - Agent Guide

The pages are one Svelte app in `ui/`, built into `public/dist/` (`app.js`, `app.css`); `public/` holds only the two page shells, the not-built notice, `style.css` and that build.
Behaviour is in the `specs/` pages (`specs/core/overview.md` first); every button that reaches a main session is the user's (root `AGENTS.md`).

## Untrusted text is text

- Render untrusted text (state, comments, transcripts, terminal screens, another repo's cards) as text only: Svelte text interpolation (`{...}`) or `textContent`, never `innerHTML`, never `{@html}`.
- Author-written markup only ever runs in one of three frames: `HtmlDoc` (an HTML doc), `VisualFrame` (a chat visual, empty sandbox) and `ScriptedFrame` (the scripted chat frame; both in the chat-visuals add-on, `ui/addons/chat-visuals/`, the one place scripts run, `allow-scripts` and **never `allow-same-origin`**).
  Do not add a fourth; `apps/web/test/docs/html-sandbox.test.ts` enforces it.
  What each frame allows (its sandbox, CSP and message check) and the risk the user accepted: `specs/addons/chat-visuals.md`, and `specs/core/data-and-inbox.md`, "Images, HTML pages and long documents".
- Math is the one place the page creates elements from author text, and only through `ui/addons/math/math-tree.ts`: it keeps listed MathML tags and attributes, checks each value by kind and bounds every size, and `MathTree.svelte` binds each attribute by name (no spread).
  A new MathML tag or attribute goes into that list with a hostile-input test in `apps/web/test/addons/math-tree.test.ts`; the limits are in `specs/addons/math.md`.
- The Session summary's `summary-*` blocks are parsed only by core's `domain/summary-blocks.ts` (total, bounded, links checked through `summary-links.ts`) and drawn by `ui/docs/Summary*.svelte` as text; a ```` ```mermaid ```` fence in a body is drawn only by the chat-visuals renderer in its existing frame (`MarkdownBlock.svelte`, `specs/addons/chat-visuals.md`, "Mermaid in card and doc bodies"). Tests: `apps/web/test/docs/summary-blocks.test.ts`, `packages/core/test/review-items/summary-blocks.test.ts`.
- A card's buttons are drawn by `ui/review/CardFooter.svelte` (places in `ui/detail/detail-actions.ts`), never a second footer in a card's own component (`specs/core/overview.md`, "One footer on every card").
- The library page's one clickable link is an item's `http(s)` URL (`specs/addons/library.md`, "The dashboard (read only)"); the Markdown reader makes links only to the dashboard's own routes through `packages/core/src/domain/markdown.ts` (bound to the page in `ui/lib/markdown.ts`) and `domain/summary-links.ts`, with `ui/docs/anchor-link.ts` for the in-card anchors (`specs/core/routes-and-security.md`, "Security notes"; `apps/web/test/core/markdown-links.test.ts` holds the hostile list).

## Add-ons

An add-on's page code lives in its own folder, `ui/addons/<id>/`, and registers what it draws in `ui/addons/registry.ts` from its `register.ts`, which `ui/addons/installed.ts` imports.
Code outside `ui/addons/` imports only `registry.ts` or `installed.ts`, never an add-on's folder (`test/core/workspace-boundaries.test.ts`); the list, the switch and the registry are in `specs/addons/README.md`.

## Every URL names its dashboard

On the machine server a page lives under `/d/<name>/` and shares one origin with every other dashboard: build each root-absolute URL (`/api/...`, `/events`, `/plan/...`, a home link) with `url()` from `ui/lib/base.ts`, and keep a localStorage key per dashboard with `perDashboardKey` unless it is meant for all (`apps/web/test/core/dashboard-urls.test.ts` enforces the first). `ui/lib/DashboardSwitcher.svelte` moves between the listed dashboards.

## The project Map

`ui/addons/map/timeline-view.ts` places every number of the tree timeline; `ProjectMapTab.svelte` only draws the SVG it returns and handles zoom, drag and hover.
The tree's layout, the user's choice, is in `specs/addons/map.md`, "What it draws": change it only when they ask.

## Working here

- The whole page is built output: run `bun run build` after changing `ui/`.
- Keep the view logic in plain `*-view.ts` modules (no DOM, unit tested in `apps/web/test/`) and the components rendering what they return.
- Verify a UI change in a real browser at 1440 px and 400 px, light and dark, with a clean console.
  Use a throwaway dashboard (a separate port, a scratch data folder; with `--machine` and a scratch list to check the home and the switcher) for anything that writes (`specs/core/testing.md`, "Throwaway dashboard"), and never press the buttons that are the user's.
