import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

// Builds the whole page app to public/dist/app.{js,css}. Fixed file names and one file each (no hashed chunks), because the server
// serves only the files its static map names (apps/server/src/http.ts).
export default defineConfig({
	plugins: [svelte()],
	publicDir: false,
	build: {
		outDir: 'public/dist',
		emptyOutDir: true,
		// Top-level await in addon-boot.ts reads the add-on switch before the page's modules run.
		target: 'es2022',
		lib: { entry: 'ui/app.ts', formats: ['es'], fileName: () => 'app.js', cssFileName: 'app' },
	},
});
