# Math in replies, docs and review items

The `math` add-on ([`README.md`](README.md)): TeX in markdown drawn as native MathML, beside level A of [`../terminal-and-chat.md`](../core/terminal-and-chat.md), "Rich content in replies": no frame, no script.
Its code is `apps/web/ui/addons/math/`, and the parser's math rules are in `packages/core/src/domain/markdown.ts` (the page binds the add-on switch to it in `apps/web/ui/lib/markdown.ts`).

## What counts as math

A reply writes TeX as `$x$` or `\(x\)` inline, and as `$$x$$`, `\[x\]` or a ```` ```math ```` fence on lines of its own; a `$$` or `\[` block not closed within `MATH_BLOCK_MAX_LINES` (`packages/core/src/domain/markdown.ts`) stays text.
An inline `$` pair is math when the opener is followed by a non-space and the closer follows a non-space and is followed by no letter, digit or underscore (pandoc's rule, made stricter for shell text), so "$5 and $10" and `PATH=$HOME/bin:$PATH` stay text.
A `|` inside math does not split a table cell, and `\|` is a plain `|`.
The page draws it as native MathML: KaTeX (pinned in `apps/web/package.json` and bundled into the page app) builds its node tree with `trust` off, and `apps/web/ui/addons/math/math-tree.ts` keeps only listed MathML tags and attributes, each value checked by kind, before `MathTree.svelte` creates the elements; no markup string, CSS or font is involved.

## What bounds a formula

No `style`, `href`, `src` or `class` passes.
A length passes only as the kinds KaTeX writes, each within a bound (`em` or `ex`, `pt`, `mpadded`'s `width`/`height`/`depth` multiples, a percentage only as a table's width, or a zero), sizes nested inside sizes stay within a factor of the text's size, script levels and the summed spaces of a formula are bounded too (every bound is a constant in `math-tree.ts`), and each formula is clipped to its own box; an inline formula wider than the column scrolls sideways, as display math does.
So a formula cannot draw over the page around it.
A formula that does not parse or is over a cap (its source, macro expansion, its node count: `math-render.ts`, `math-tree.ts`) shows its source as code, and past the per-document budget (`MATH_MAX_SPANS_PER_DOCUMENT` and `MATH_MAX_CHARACTERS_PER_DOCUMENT` in `markdown.ts`) math stays text, so one reply cannot freeze the page.
Styled letters (`\mathbb`, `\mathcal`) are drawn as Unicode math letters, because Chrome draws MathML's `mathvariant` only as `normal`.
Math works wherever the page draws markdown: replies, docs, review items and the library.
Limit: math inside `**bold**` stays text.

## How it plugs in

- `apps/web/ui/addons/math/register.ts` registers `MathText.svelte` as the `math` renderer; `apps/web/ui/docs/MathPart.svelte` asks the registry for it wherever a block or an inline part is a formula (`Inline.svelte`, `MarkdownBlock.svelte`, the review list's `Pending.svelte`), and shows the source as code when no renderer is handed out.
- With the add-on off, `spendMath` in `packages/core/src/domain/markdown.ts` refuses every formula, as it does past the per-document budget: an inline formula stays text as written (`$x$` with its dollars), a `$$` or `\[` block becomes a paragraph of its text, and a ```` ```math ```` fence a code block.

## Tests

`apps/web/test/addons/math-tree.test.ts` (hostile trees, the caps, the length bound), `math-render.test.ts` (real KaTeX: `\href`, `\url`, `\includegraphics`, `\htmlStyle`, a self-expanding macro and `\gdef` leave no link, source, style or leak), `math-rendering.test.ts` (a source check of `MathTree.svelte`: no spread, no `{@html}`, only the listed attributes), `registry.test.ts` (with math off, markdown keeps the source as text) and `apps/web/test/core/markdown.test.ts` (the `$` rules).
