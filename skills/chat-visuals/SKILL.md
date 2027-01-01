---
name: chat-visuals
description: Use this skill when you are the main session of a dashboard plan that the user follows in the dashboard's chat sidebar, and a picture would explain your answer better than text. That means a diagram (mermaid), a chart (Chart.js or an inline SVG), a screenshot or other image, or a small HTML mockup or interactive page shown inside your reply. It covers the `::visual` line, `chat-visual.ts add`, the `svg`, `html preview` and `mermaid` fences, and what each frame allows. Not for documents the user keeps (use docs.ts) and not for anything that needs the network.
---

# Chat visuals

The dashboard draws these in the chat from your reply text.
Nothing here is a tool call: you write a fence or a line of text, or copy a file in first.
Use one when it answers faster than prose, and keep the words around it short.
A visual in a reply is not saved anywhere the user will find later: for something to keep, use `docs.ts add` (the `agent-planner` skill).

## Pick the simplest one that works

| You want | Write | Drawn as |
| --- | --- | --- |
| A flow, sequence, state or class diagram | a `mermaid` fence | Mermaid, in the scripted frame |
| A small chart or diagram you can draw by hand | an `svg` fence | the SVG, in a static frame (no scripts) |
| A layout or a mockup, no behaviour | an `html preview` fence | the page, in a static frame (no scripts, no forms) |
| An interactive chart, or a page that needs scripts | an `.html` file and a `::visual` line | the page, in the scripted frame |
| A screenshot or any picture | a `.png` `.jpg` `.webp` or `.gif` file and a `::visual` line | the image, click to enlarge |

## Fences

Write the fence with exactly this info string.
Any other info string is an ordinary code block (highlighted code is the default for every language).

````
```mermaid
flowchart LR
  user --> dashboard --> chat
```
````

- `svg`: one `<svg>` with a `viewBox`; its height follows the viewBox and it scales to the width. A **Source** fold shows your text.
- `html preview`: a static mockup. The page is sanitized like a doc: no `script`, `form`, buttons or inputs (a mockup loses its controls), no `on*` attributes, no outside URLs (`<img src="data:image/png;base64,...">` and inline SVG survive), inline `<style>` survives. It sits on a white card.
- `mermaid`: the diagram text only. A diagram Mermaid cannot parse shows "Mermaid could not draw this diagram: ..." with its message, so read that and fix the text.

## Files: `::visual`

Copy the file into the plan's chat folder, then name it on a line of its own:

```
bun "$AGENT_PLANNER_HOME/apps/cli/chat-visual.ts" add <file>... --trace new [--plan <id> | --project <id>]
```

```
::visual{file="burndown.html" title="Tasks done per day"}
```

- One line for both kinds of file: `::visual{file="x.png|x.html" title="..."}`. An image renders as an image, an `.html` file in the scripted frame. The `title` is the caption; say what the picture shows.
- The file name keeps its own name: letters, digits, `.` `_` `-`, at most 100 characters, starting with a letter or digit. `add` never replaces a file (an earlier reply may still show it), so give each version a new name (`burndown-2.html`).
- Images up to 5 MB, HTML up to 512 KB, at most 8 files per `add`, and a reply shows at most 8 visuals (the rest are a one-line note).
- The line must stand alone, outside a code fence. A name that is not in the folder reads "(image not found: name)".
- A sub plan's files go to its root plan, whose chat the sub plan shares. `--plan` defaults like every other CLI.
- **The project's main session** keeps its visuals in the project's own folder: run `add ... --project <id>` and its files go to `<data folder>/projects/<id>/chat-visuals/`, shown in the project's chat. A plan session keeps using `--plan`; the two chats never share a folder. While a plan has no live plan session its page shows the project's chat, so the project's visuals.
- `add` is traced (`visual.add`) like the other CLIs, so it needs a trace id: `--trace new`.
- The folder (`<data folder>/plans/<root plan>/chat-visuals/`, or `projects/<id>/chat-visuals/` for a project) is committed with the plan's data: do not put anything secret in a visual.

## What the scripted frame allows

An `.html` visual and a `mermaid` fence run in a locked frame, so write the page to need nothing from outside:

- **Inline only.** Put your `<style>` and `<script>` in the file. Nothing loads from the network (`connect-src 'none'`): no `fetch`, no CDN, no fonts, no `<img src="https://...">`. Images are `data:` URLs.
- **Never send anything out.** A script in the frame could still navigate the frame or open a WebRTC connection, and the frame does not stop it: never write a visual that does, and never put a secret, a token or private file contents into a visual.
- **Chart.js is provided.** Load it with a relative path: `<script src="/vendor/chart.js"></script>` (Chart.js 4, as `Chart`). Mermaid is `/vendor/mermaid.js`, but a `mermaid` fence is simpler. No other library exists; draw anything else by hand (SVG or canvas).
- **The frame's page is not the dashboard.** It cannot read the dashboard, its storage or its API, and nothing you click in it reaches the dashboard. Do not try: it has no cookies, no `localStorage` worth using, and it is not meant to send anything back.
- **Height is handled for you.** The dashboard adds a small script that reports your page's height as it changes (up to 4000 px, then it scrolls). Do not set a fixed viewport height and do not write your own resize code.
- **Light and dark.** The frame does not receive the dashboard's colours. Start the page with `<meta name="color-scheme" content="light dark">` (or `color-scheme: light dark` in CSS), set colours through variables with a `@media (prefers-color-scheme: dark)` block, and leave the background transparent. Without `color-scheme: light dark` it shows on a white card in dark mode.
- Keep it small: every visual in the reply loads its own frame.

## When not to

- The user needs to keep it, comment on it or decide on it: `docs.ts add` (an HTML doc, with `--attach` for images) or `pending.ts add review`.
- It needs live data from the network or the project: read the data yourself and put the numbers in the file.
- A table or a short list says it as well: write the table.
- Never ask the user to click anything in a visual to answer you: the page cannot send it to you. Ask in the chat or with a review item.
