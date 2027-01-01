<script lang="ts">
	// An HTML doc: shown only inside a sandboxed frame, never in this page. The frame has an empty `sandbox` and a `csp`, and takes the page
	// made safe by sanitizeHtmlPage (html-doc.ts). Clicks inside the frame cannot reach this page, so the page's images are also listed under
	// it, in document order, and these thumbnails enlarge. Comments apply to the whole page. Its markup is one `article`.
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { pageId } from '../lib/state.svelte.ts';
	import WholeDocComments from './WholeDocComments.svelte';
	import { isItemLevel } from './doc-blocks.ts';
	import type { AssetSource, DocRenderOptions, RenderableDoc } from './doc-blocks.ts';
	import { htmlFrameCsp, sanitizeHtmlPage } from './html-doc.ts';
	import { openLightbox } from './lightbox-state.svelte.ts';
	import { plural } from '@agent-planner/core/domain/plural.ts';

	let { doc, comments, assets = null, options = {} }: { doc: RenderableDoc; comments: readonly Comment[]; assets?: AssetSource | null; options?: DocRenderOptions } = $props();
	const page = $derived(sanitizeHtmlPage(doc.content, assets, pageId));
	// Svelte's iframe type does not know the `csp` attribute, so it is set through a spread.
	const frameCsp = htmlFrameCsp(location.origin);
	const whole = $derived(comments.filter((comment) => comment.doc === doc.name && isItemLevel(comment)));
</script>

<article class="doc-body doc-html">
	<p class="doc-html-note">HTML page, shown in a locked frame: no scripts, no links, no outside content. Comments apply to the whole page.</p>
	<WholeDocComments docName={doc.name} comments={whole} readOnly={options.readOnly === true} buttonInBar={options.commentInBar === true} />
	<iframe class="doc-html-frame" title="{doc.name} (HTML page, shown without scripts)" sandbox="" {...{ csp: frameCsp }} referrerpolicy="no-referrer" srcdoc={page.html}></iframe>
	{#if page.images.length}
		<div class="doc-html-gallery" role="group" aria-label="Images in this page (click to enlarge)">
			<p class="doc-html-note">{plural(page.images.length, 'image')} in this page, click one to enlarge:</p>
			<div class="doc-html-thumbs">
				{#each page.images as image}
					<figure class="doc-html-thumb">
						<button class="doc-image-open" type="button" aria-label="Enlarge {image.alt}" onclick={() => openLightbox(image.src, image.alt)}>
							<img alt={image.alt} loading="lazy" src={image.src} />
						</button>
						<figcaption>{image.alt}</figcaption>
					</figure>
				{/each}
			</div>
		</div>
	{/if}
</article>
