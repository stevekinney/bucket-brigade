import { TRANSFORMABLE, variantUrl } from "../../src/shared.ts";
import type { Asset } from "../store.ts";

// One thumbnail size everywhere, so the gallery mints at most one resized copy per image.
const THUMBNAIL_WIDTH = 640;
const PAGE_SIZE = 48;
const CHECK_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7" /></svg>`;

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const gallery = $("#gallery");
const summary = $("#summary");
const defaultWidth = $<HTMLSelectElement>("#default-width");
const template = $<HTMLTemplateElement>("#card");
const fileInput = $<HTMLInputElement>("#file-input");
const selectionBar = $("#selection-bar");
const confirmDialog = $<HTMLDialogElement>("#confirm-delete");
const toast = $("#toast");
const dropOverlay = $("#drop-overlay");
const more = $("#more");

let baseUrl = "";
let sizes: number[] = [];
let filter = "all";
let assets: Asset[] = [];
let fresh = new Set<string>();
let rendered = 0;
let syncing = false;
const selected = new Set<string>();

const kindOf = (asset: Asset) =>
	TRANSFORMABLE.has(asset.contentType) ? "image" : asset.contentType.startsWith("video/") ? "video" : "other";
const visibleAssets = () => (filter === "all" ? assets : assets.filter((asset) => kindOf(asset) === filter));

const widthOptions = () =>
	[`<option value="">Original</option>`, ...sizes.map((size) => `<option value="${size}">${size}px</option>`)].join("");

const formatSize = (bytes: number) =>
	bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const formatDate = (iso: string) =>
	new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function notify(message: string, tone: "info" | "error" = "info") {
	toast.textContent = message;
	toast.dataset.tone = tone;
	toast.hidden = false;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => (toast.hidden = true), tone === "error" ? 8000 : 3000);
}

async function copy(button: HTMLButtonElement, text: string) {
	await navigator.clipboard.writeText(text);
	const icon = button.innerHTML;
	button.innerHTML = CHECK_ICON;
	button.dataset.copied = "true";
	setTimeout(() => {
		button.innerHTML = icon;
		delete button.dataset.copied;
	}, 1200);
}

function confirmDelete(count: number) {
	$("#confirm-count").textContent = plural(count, "asset");
	confirmDialog.returnValue = "";
	confirmDialog.showModal();
	return new Promise<boolean>((resolve) => {
		confirmDialog.addEventListener("close", () => resolve(confirmDialog.returnValue === "confirm"), { once: true });
	});
}

function render(asset: Asset) {
	const card = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
	const isImage = kindOf(asset) === "image";
	const isVideo = kindOf(asset) === "video";
	card.dataset.key = asset.key;
	if (fresh.has(asset.key)) card.dataset.fresh = "true";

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
		video.addEventListener("mouseenter", () => video.play().catch(() => {}));
		video.addEventListener("mouseleave", () => video.pause());
		preview.append(video);
	} else {
		preview.textContent = asset.contentType;
	}

	card.querySelector(".date")!.textContent = formatDate(asset.uploaded);
	card.querySelector(".size")!.textContent = formatSize(asset.size);

	const checkbox = card.querySelector<HTMLInputElement>(".select-box")!;
	checkbox.checked = selected.has(asset.key);
	checkbox.setAttribute("aria-label", `Select ${asset.key}`);
	checkbox.addEventListener("change", () => {
		if (checkbox.checked) selected.add(asset.key);
		else selected.delete(asset.key);
		updateSelection();
	});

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
	const deleteButton = card.querySelector<HTMLButtonElement>(".delete")!;
	deleteButton.setAttribute("aria-label", `Delete ${asset.key}`);
	deleteButton.addEventListener("click", () => remove([asset.key]));

	return card;
}

/** Appends the next page of cards; R2 can't list by date, so the whole listing is fetched once and paged here. */
function renderMore() {
	const visible = visibleAssets();
	const next = visible.slice(rendered, rendered + PAGE_SIZE);
	gallery.append(...next.map(render));
	rendered += next.length;
	more.hidden = rendered >= visible.length;
	updateSelection();
}

function renderAll() {
	const keep = Math.max(rendered, PAGE_SIZE);
	gallery.replaceChildren();
	rendered = 0;
	while (rendered < Math.min(keep, visibleAssets().length)) renderMore();
	if (!rendered) renderMore();
	const total = visibleAssets().length;
	summary.textContent = syncing
		? `${plural(total, "asset")}, checking for new uploads…`
		: `${plural(total, "asset")}, newest first. Drop files anywhere or paste a screenshot to upload.`;
}

type Listing = { baseUrl: string; sizes: number[]; assets: Asset[] };
const LISTING_CACHE = "bb:listing";

function readCachedListing() {
	try {
		return JSON.parse(localStorage.getItem(LISTING_CACHE) ?? "null") as Listing | null;
	} catch {
		return null;
	}
}

/** Paints the last listing immediately, then swaps in the live one, highlighting anything added since. */
async function start() {
	const cached = readCachedListing();
	if (cached) {
		syncing = true;
		apply(cached);
	}
	const known = cached && new Set(cached.assets.map((asset) => asset.key));
	const listing = await fetchListing();
	syncing = false;
	if (!listing) return cached && renderAll();
	const added = known ? listing.assets.filter((asset) => !known.has(asset.key)).map((asset) => asset.key) : [];
	apply(listing, new Set(added));
}

async function fetchListing() {
	const response = await fetch("/api/assets");
	if (!response.ok) {
		notify(`Couldn't load assets: ${await response.text()}`, "error");
		return undefined;
	}
	const listing = (await response.json()) as Listing;
	try {
		localStorage.setItem(LISTING_CACHE, JSON.stringify(listing));
	} catch {}
	return listing;
}

async function load(freshKeys: Set<string> = new Set()) {
	const listing = await fetchListing();
	if (listing) apply(listing, freshKeys);
}

function apply(data: Listing, freshKeys: Set<string> = new Set()) {
	if (!sizes.length) {
		sizes = data.sizes;
		defaultWidth.innerHTML = widthOptions();
		try {
			defaultWidth.value = localStorage.getItem("bb:width") ?? "";
		} catch {}
	}
	baseUrl = data.baseUrl;

	assets = data.assets;
	fresh = freshKeys;

	const keys = new Set(assets.map((asset) => asset.key));
	for (const key of selected) if (!keys.has(key)) selected.delete(key);
	renderAll();
}

function updateSelection() {
	selectionBar.hidden = selected.size === 0;
	$("#selection-count").textContent = `${selected.size} selected`;
	for (const card of gallery.querySelectorAll<HTMLElement>(".card")) {
		card.dataset.selected = String(selected.has(card.dataset.key!));
	}
}

async function upload(files: File[]) {
	if (files.length === 0) return;
	notify(`Uploading ${plural(files.length, "file")}…`);
	const form = new FormData();
	for (const file of files) form.append("files", file, file.name);

	const response = await fetch("/api/assets", { method: "POST", body: form });
	if (!response.ok) return notify(`Upload failed: ${await response.text()}`, "error");
	const { results } = (await response.json()) as { results: { name: string; key?: string; url?: string; error?: string }[] };

	const failed = results.filter((result) => result.error);
	const uploaded = results.filter((result) => result.key);
	await load(new Set(uploaded.map((result) => result.key!)));

	if (failed.length) {
		notify(`Couldn't upload ${failed.map((result) => `${result.name}: ${result.error}`).join("; ")}`, "error");
	} else if (uploaded.length === 1) {
		await navigator.clipboard.writeText(uploaded[0].url!).catch(() => {});
		notify("Uploaded, and copied the URL");
	} else {
		notify(`Uploaded ${plural(uploaded.length, "file")}`);
	}
}

async function remove(keys: string[]) {
	if (!(await confirmDelete(keys.length))) return;
	for (const key of keys) gallery.querySelector(`[data-key="${CSS.escape(key)}"]`)?.setAttribute("data-busy", "true");
	notify(`Deleting ${plural(keys.length, "asset")}…`);

	const response = await fetch("/api/assets", {
		method: "DELETE",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ keys }),
	});
	if (!response.ok) {
		await load();
		return notify(`Delete failed: ${await response.text()}`, "error");
	}
	const { results } = (await response.json()) as { results: { key: string; error?: string }[] };
	for (const result of results) if (!result.error) selected.delete(result.key);
	await load();

	const failed = results.filter((result) => result.error);
	if (failed.length) notify(`Couldn't delete ${failed.map((result) => `${result.key}: ${result.error}`).join("; ")}`, "error");
	else notify(`Deleted ${plural(results.length, "asset")}`);
}

$("#upload").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
	upload([...(fileInput.files ?? [])]);
	fileInput.value = "";
});

let dragDepth = 0;
window.addEventListener("dragenter", (event) => {
	if (!event.dataTransfer?.types.includes("Files")) return;
	dragDepth++;
	dropOverlay.hidden = false;
});
window.addEventListener("dragleave", () => {
	if (--dragDepth <= 0) {
		dragDepth = 0;
		dropOverlay.hidden = true;
	}
});
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => {
	event.preventDefault();
	dragDepth = 0;
	dropOverlay.hidden = true;
	upload([...(event.dataTransfer?.files ?? [])]);
});
window.addEventListener("paste", (event) => {
	const files = [...(event.clipboardData?.files ?? [])];
	if (files.length) upload(files);
});

$("#select-all").addEventListener("click", () => {
	for (const asset of visibleAssets()) selected.add(asset.key);
	for (const box of gallery.querySelectorAll<HTMLInputElement>(".select-box")) box.checked = true;
	updateSelection();
});
$("#clear-selection").addEventListener("click", () => {
	selected.clear();
	for (const box of gallery.querySelectorAll<HTMLInputElement>(".select-box")) box.checked = false;
	updateSelection();
});
$("#delete-selected").addEventListener("click", () => remove([...selected]));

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
		filter = button.dataset.filter ?? "all";
		for (const other of document.querySelectorAll("[data-filter]")) other.setAttribute("aria-pressed", String(other === button));
		rendered = 0;
		renderAll();
	});
}

$("#load-more").addEventListener("click", renderMore);
new IntersectionObserver((entries) => {
	if (entries.some((entry) => entry.isIntersecting)) renderMore();
}, { rootMargin: "800px" }).observe(more);

await start();
