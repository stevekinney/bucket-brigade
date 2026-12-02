// From `paths.base`, set in vite.config.ts from BUCKET_BRIGADE_APP_URL.
export const APP_BASE = __APP_BASE__;

export const inApp = (pathname: string) =>
	!APP_BASE || pathname === APP_BASE || pathname.startsWith(`${APP_BASE}/`);
