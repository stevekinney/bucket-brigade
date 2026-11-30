import { variantUrl } from '../../../src/shared.ts';

export { SIZES, variantUrl } from '../../../src/shared.ts';

export const srcset = (base: string, key: string, widths: number[]) =>
	widths.map((width) => `${variantUrl(base, key, { width })} ${width}w`).join(', ');

export type AssetKind = 'image' | 'video';

export interface Asset {
	key: string;
	contentType: string;
	size: number;
	name: string | null;
	uploadedAt: number;
	viewCount: number;
	lastViewedAt: number | null;
}

export interface AssetPage {
	assets: Asset[];
	cursor: string | null;
}

export const isImage = (asset: Pick<Asset, 'contentType'>) => asset.contentType.startsWith('image/');
export const isVideo = (asset: Pick<Asset, 'contentType'>) => asset.contentType.startsWith('video/');

export function formatSize(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;
	const units = ['KB', 'MB', 'GB'];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return `${value.toFixed(1)} ${units[unit]}`;
}
