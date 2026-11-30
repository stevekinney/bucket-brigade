import { readFileSync } from 'node:fs';
import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// Cinder ships .svelte.ts source the dependency optimizer can't parse, but its CommonJS dependencies still need pre-bundling.
const cinder = '@lostgradient/cinder';
const cinderDependencies = Object.keys(
	JSON.parse(readFileSync(new URL(`./node_modules/${cinder}/package.json`, import.meta.url), 'utf8')).dependencies ?? {}
)
	.filter((name) => !['@lucide/svelte', 'esm-env'].includes(name))
	.map((name) => `${cinder} > ${name}`);
const optimizeDeps = { exclude: [cinder], include: cinderDependencies };

export default defineConfig({
	// The app shares src/shared.ts with the image Worker one directory up.
	server: { fs: { allow: ['..'] } },
	optimizeDeps,
	ssr: { noExternal: [cinder], optimizeDeps },
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			adapter: adapter()
		})
	]
});
