import { env } from 'cloudflare:workers';

// Set as Worker variables or secrets rather than in wrangler.jsonc, so a template deploy keeps them across redeploys.
export interface Settings {
	PUBLIC_URL?: string;
	APP_URL?: string;
	ACCESS_TEAM_DOMAIN?: string;
	ACCESS_AUD?: string;
}

export const settings = () => env as unknown as Settings;

export const appHost = () => {
	const { APP_URL } = settings();
	return APP_URL ? new URL(APP_URL).host : undefined;
};

// Without PUBLIC_URL, links point at whichever host served the app, which also serves keys.
export const publicUrl = (origin: string) => settings().PUBLIC_URL?.replace(/\/$/, '') || origin;
