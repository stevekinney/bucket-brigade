import { dev } from '$app/env';
import { error } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { serveMedia } from '#lib/server/media.ts';
import { inApp } from '#lib/base.ts';
import { appHost, settings } from '#lib/server/settings.ts';

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const KEY_PATH = /^\/[0-9a-f]{16}(\.[A-Za-z0-9]+)?$/;

// Access already gates the hostname; checking its token here means the app fails closed if that gate is ever missing.
async function verifyAccess(request: Request) {
	const { ACCESS_TEAM_DOMAIN, ACCESS_AUD } = settings();
	const token = request.headers.get('Cf-Access-Jwt-Assertion');
	if (!token || !ACCESS_TEAM_DOMAIN || !ACCESS_AUD) return undefined;
	const issuer = `https://${ACCESS_TEAM_DOMAIN}`;
	let keys = keySets.get(issuer);
	if (!keys) keySets.set(issuer, (keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))));
	try {
		const { payload } = await jwtVerify(token, keys, { issuer, audience: ACCESS_AUD });
		// A service token's JWT carries its client ID in `common_name` and no email.
		if (typeof payload.email === 'string') return payload.email;
		return typeof payload.common_name === 'string' ? `service-token:${payload.common_name}` : undefined;
	} catch {
		return undefined;
	}
}

// Only APP_URL's hostname and path reach SvelteKit; everything else serves files.
const isMediaRequest = (url: URL) =>
	KEY_PATH.test(url.pathname) || !inApp(url.pathname) || (!dev && url.host !== appHost());

export const handle: Handle = async ({ event, resolve }) => {
	if (isMediaRequest(event.url)) return serveMedia(event.request);

	const identity = dev ? 'local@localhost' : await verifyAccess(event.request);
	if (!identity) error(403, 'Sign in through Cloudflare Access');
	event.locals.identity = identity;

	return resolve(event);
};
