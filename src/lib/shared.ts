// Requested sizes snap up to this ladder so arbitrary URLs can't mint unbounded variants.
export const SIZES = [64, 128, 256, 320, 480, 640, 800, 960, 1280, 1600, 1920, 2560, 3200, 3840];
export const FITS = new Set(["scale-down", "contain", "cover", "crop", "pad"]);
export const FORMATS = { webp: "image/webp", avif: "image/avif", jpeg: "image/jpeg", png: "image/png" } as const;
export const TRANSFORMABLE = new Set(["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"]);

export type Format = keyof typeof FORMATS;

export const snap = (value: string | number | null | undefined) => {
	const n = typeof value === "number" ? value : Number.parseInt(value ?? "", 10);
	if (!Number.isFinite(n) || n <= 0) return undefined;
	return SIZES.find((size) => size >= n) ?? SIZES.at(-1);
};

export interface VariantOptions {
	width?: number;
	height?: number;
	fit?: string;
	quality?: number;
	format?: string;
}

export function variantUrl(base: string, key: string, options: VariantOptions = {}) {
	const url = new URL(`${base.replace(/\/$/, "")}/${key}`);
	if (options.width) url.searchParams.set("w", String(options.width));
	if (options.height) url.searchParams.set("h", String(options.height));
	if (options.fit) url.searchParams.set("fit", options.fit);
	if (options.quality) url.searchParams.set("q", String(options.quality));
	if (options.format) url.searchParams.set("format", options.format);
	return url.toString();
}
