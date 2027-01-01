// What the doc views keep between snapshots and re-renders: which `##` sections the user folded (per doc; every section starts expanded),
// which Docs tab rows have their longer preview open, and the Docs tab's filter.

import { SvelteSet } from 'svelte/reactivity';

class DocView {
	/** `${doc name}#${section number}` of every folded section. */
	readonly folded = new SvelteSet<string>();
	/** The Docs tab rows whose longer preview is open: `docs:<key>`. */
	readonly previewOpen = new SvelteSet<string>();
	filter = $state('all');
}

export const docView = new DocView();
