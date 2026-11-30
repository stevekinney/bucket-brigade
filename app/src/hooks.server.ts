import { dev } from '$app/env';
import { env } from 'cloudflare:workers';
import { error } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

// Access already gates the hostname; checking its token here means the app fails closed if that gate is ever missing.
async function verifyAccess(request: Request, env: Env) {
	const token = request.headers.get('Cf-Access-Jwt-Assertion');
	if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return undefined;
	const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
	let keys = keySets.get(issuer);
	if (!keys) keySets.set(issuer, (keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))));
	try {
		const { payload } = await jwtVerify(token, keys, { issuer, audience: env.ACCESS_AUD });
		return typeof payload.email === 'string' ? payload.email : undefined;
	} catch {
		return undefined;
	}
}

export const handle: Handle = async ({ event, resolve }) => {
	const email = dev ? 'local@localhost' : await verifyAccess(event.request, env);
	if (!email) error(403, 'Sign in through Cloudflare Access');
	event.locals.email = email;

	return resolve(event);
};
