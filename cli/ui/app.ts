import { TRANSFORMABLE, variantUrl } from "../../src/shared.ts";
import type { Asset } from "../store.ts";

// One thumbnail size everywhere, so the gallery mints at most one resized copy per image.
const THUMBNAIL_WIDTH = 640;

const gallery = document.querySelector<HTMLElement>("#gallery")!;
const summary = document.querySelector<HTMLElement>("#summary")!;
const defaultWidth = document.querySelector<HTMLSelectElement>("#default-width")!;
const template = document.querySelector<HTMLTemplateElement>("#card")!;

const { baseUrl, sizes, assets } = (await (await fetch("/api/assets")).json()) as {
	baseUrl: string;
	sizes: number[];
	assets: Asset[];
};

const widthOptions = () =>
	[`<option value="">Original</option>`, ...sizes.map((size) => `<option value="${size}">${size}px</option>`)].join("");

defaultWidth.innerHTML = widthOptions();
try {
	defaultWidth.value = localStorage.getItem("bb:width") ?? "";
} catch {}

const formatSize = (bytes: number) =>
	bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const formatDate = (iso: string) =>
	new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

async function copy(button: HTMLButtonElement, text: string) {
	await navigator.clipboard.writeText(text);
	const label = button.textContent;
	button.textContent = "Copied";
	button.dataset.copied = "true";
	setTimeout(() => {
		button.textContent = label;
		delete button.dataset.copied;
	}, 1200);
}

function render(asset: Asset) {
	const card = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
	const isImage = TRANSFORMABLE.has(asset.contentType);
	const isVideo = asset.contentType.startsWith("video/");
	card.dataset.kind = isImage ? "image" : isVideo ? "video" : "other";

	const preview = card.querySelector<HTMLAnchorElement>(".preview")!;
	preview.href = asset.url;
	if (isImage) {
		const img = document.createElement("img");
		img.src = variantUrl(baseUrl, asset.key, { width: THUMBNAIL_WIDTH });
		img.alt = asset.key;
		img.loading = "lazy";
		preview.append(img);
	} else if (isVideo) {
		const video = document.createElement("video");
		video.src = `${asset.url}#t=0.1`;
		video.preload = "metadata";
		video.muted = true;
		video.playsInline = true;
		video.addEventListener("mouseenter", () => video.play());
		video.addEventListener("mouseleave", () => video.pause());
		preview.append(video);
	} else {
		preview.textContent = asset.contentType;
	}

	card.querySelector(".date")!.textContent = formatDate(asset.uploaded);
	card.querySelector(".size")!.textContent = formatSize(asset.size);

	const urlLabel = card.querySelector<HTMLElement>(".url")!;
	const width = card.querySelector<HTMLSelectElement>(".width")!;
	const currentUrl = () => (isImage && width.value ? variantUrl(baseUrl, asset.key, { width: Number(width.value) }) : asset.url);
	const update = () => {
		const url = new URL(currentUrl());
		urlLabel.textContent = `${url.pathname.slice(1)}${url.search}`;
		urlLabel.title = url.toString();
	};

	if (isImage) {
		width.innerHTML = widthOptions();
		width.value = defaultWidth.value;
		width.addEventListener("change", update);
	} else {
		width.hidden = true;
	}
	update();

	card.querySelector<HTMLButtonElement>(".copy")!.addEventListener("click", (event) => {
		copy(event.currentTarget as HTMLButtonElement, currentUrl());
	});
	card.querySelector<HTMLButtonElement>(".copy-markdown")!.addEventListener("click", (event) => {
		const url = currentUrl();
		const markdown = !isImage
			? `[${asset.key}](${asset.url})`
			: url === asset.url
				? `![${asset.key}](${url})`
				: `[![${asset.key}](${url})](${asset.url})`;
		copy(event.currentTarget as HTMLButtonElement, markdown);
	});

	return card;
}

gallery.replaceChildren(...assets.map(render));
summary.textContent = `${assets.length} asset${assets.length === 1 ? "" : "s"}, newest first`;

defaultWidth.addEventListener("change", () => {
	try {
		localStorage.setItem("bb:width", defaultWidth.value);
	} catch {}
	for (const select of gallery.querySelectorAll<HTMLSelectElement>(".width:not([hidden])")) {
		select.value = defaultWidth.value;
		select.dispatchEvent(new Event("change"));
	}
});

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-filter]")) {
	button.addEventListener("click", () => {
		const filter = button.dataset.filter;
		for (const other of document.querySelectorAll("[data-filter]")) other.setAttribute("aria-pressed", String(other === button));
		for (const card of gallery.querySelectorAll<HTMLElement>(".card")) {
			card.hidden = filter !== "all" && card.dataset.kind !== filter;
		}
	});
}
