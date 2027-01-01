// The MathML attributes MathTree.svelte binds, which Svelte's element types do not list (it knows the HTML ones). Typing only: nothing here
// reaches the page, and the walker's list (math-tree.ts, MathAttributes) is what decides which of them can ever be set.
import 'svelte/elements';

declare module 'svelte/elements' {
	interface HTMLAttributes<T extends EventTarget> {
		displaystyle?: string | undefined | null;
		scriptlevel?: string | undefined | null;
		mathvariant?: string | undefined | null;
		mathcolor?: string | undefined | null;
		mathbackground?: string | undefined | null;
		mathsize?: string | undefined | null;
		width?: string | undefined | null;
		height?: string | undefined | null;
		depth?: string | undefined | null;
		lspace?: string | undefined | null;
		rspace?: string | undefined | null;
		voffset?: string | undefined | null;
		minsize?: string | undefined | null;
		maxsize?: string | undefined | null;
		linethickness?: string | undefined | null;
		rowspacing?: string | undefined | null;
		columnspacing?: string | undefined | null;
		columnalign?: string | undefined | null;
		columnlines?: string | undefined | null;
		rowlines?: string | undefined | null;
		notation?: string | undefined | null;
		linebreak?: string | undefined | null;
		stretchy?: string | undefined | null;
		fence?: string | undefined | null;
		separator?: string | undefined | null;
		accent?: string | undefined | null;
		accentunder?: string | undefined | null;
		largeop?: string | undefined | null;
		symmetric?: string | undefined | null;
		movablelimits?: string | undefined | null;
	}
}
