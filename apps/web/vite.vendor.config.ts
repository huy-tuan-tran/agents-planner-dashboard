import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

// Builds the libraries the chat's scripted frames load (never the page app) to public/dist/vendor/{mermaid,chart}.js, after the page app
// (apps/web/vite.config.ts empties public/dist first). The frames' CSP allows scripts only from /vendor/ and inline, without eval, and their
// origin is null, so each library must be one classic script that sets a global: the packages' own browser bundles are exactly that (mermaid's
// is the one Step 0a ran under the frame CSP), so this build copies them under fixed names instead of bundling them again.
const VENDOR_FILES: Record<string, { pkg: string; file: string }> = {
	'mermaid.js': { pkg: 'mermaid', file: 'dist/mermaid.min.js' },
	'chart.js': { pkg: 'chart.js', file: 'dist/chart.umd.min.js' },
};
const ENTRY = 'virtual:vendor-entry';

const require = createRequire(import.meta.url);

/** A file of an installed package, found from its package.json (the exports map hides the dist files from a plain resolve). */
function packageFile(pkg: string, file: string): string {
	const manifest = require.resolve(`${pkg}/package.json`, { paths: [import.meta.dirname] });
	return path.join(path.dirname(manifest), file);
}

function vendorFiles(): Plugin {
	return {
		name: 'vendor-files',
		resolveId: (id) => (id === ENTRY ? ENTRY : null),
		load: (id) => (id === ENTRY ? 'export {};' : null),
		generateBundle(_options, bundle) {
			for (const name of Object.keys(bundle)) delete bundle[name];
			for (const [fileName, { pkg, file }] of Object.entries(VENDOR_FILES)) this.emitFile({ type: 'asset', fileName, source: readFileSync(packageFile(pkg, file)) });
		},
	};
}

export default defineConfig({
	plugins: [vendorFiles()],
	publicDir: false,
	logLevel: 'warn',
	build: {
		outDir: 'public/dist/vendor',
		emptyOutDir: true,
		rollupOptions: {
			input: ENTRY,
			// The entry exists only to run the plugin; its chunk is dropped on purpose.
			onwarn: (warning, warn) => {
				if (warning.code !== 'EMPTY_BUNDLE') warn(warning);
			},
		},
	},
});
