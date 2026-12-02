import type { Reroute } from '@sveltejs/kit/hooks';
import { APP_BASE, inApp } from '#lib/base.ts';

// SvelteKit 404s paths outside its base before `handle` runs, so file paths are moved inside it for `handle` to serve.
export const reroute: Reroute = ({ url }) => (inApp(url.pathname) ? undefined : `${APP_BASE}${url.pathname}`);
