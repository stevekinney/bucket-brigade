<script lang="ts">
	import {
		Button,
		Card,
		Checkbox,
		ConfirmDialog,
		CopyButton,
		DockedActionBar,
		EmptyState,
		LoadMore,
		PageHeader,
		Plus,
		RelativeTime,
		Segment,
		SegmentedControl,
		Select,
		Trash2,
		useToast,
	} from '@lostgradient/cinder';
	import { onMount } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { type Asset, type AssetKind, type AssetPage, isImage, isVideo, SIZES, srcset, variantUrl } from '#lib/assets.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const toast = useToast();

	let assets = $state<Asset[]>(data.page.assets);
	let cursor = $state<string | null>(data.page.cursor);
	let counts = $state(data.counts);
	let kind = $state<'all' | AssetKind>('all');
	let loading = $state(false);
	let uploading = $state(false);
	let dragging = $state(false);
	let fresh = new SvelteSet<string>();
	let selected = new SvelteSet<string>();
	let pendingDelete = $state<string[]>([]);
	let deleting = $state(false);
	let deleteError = $state<string>();
	let fileInput: HTMLInputElement;

	const WIDTH_KEY = 'bucket-brigade:width';
	let width = $state('1280');
	const widthOptions = [{ value: 'original', label: 'Original' }, ...SIZES.map((size) => ({ value: String(size), label: `${size}px` }))];

	onMount(() => {
		try {
			width = localStorage.getItem(WIDTH_KEY) ?? width;
		} catch {}
	});

	function rememberWidth(value: string | undefined) {
		if (!value) return;
		width = value;
		try {
			localStorage.setItem(WIDTH_KEY, value);
		} catch {}
	}

	const publicUrl = (asset: Asset) => `${data.publicUrl}/${asset.key}`;
	const sharedUrl = (asset: Asset) =>
		isImage(asset) && width !== 'original' ? variantUrl(data.publicUrl, asset.key, { width: Number(width) }) : publicUrl(asset);
	const markdown = (asset: Asset) =>
		isImage(asset) ? `[![${asset.name ?? asset.key}](${sharedUrl(asset)})](${publicUrl(asset)})` : `[${asset.name ?? asset.key}](${publicUrl(asset)})`;

	async function fetchPage(next: string | null) {
		const params = new URLSearchParams();
		if (next) params.set('cursor', next);
		if (kind !== 'all') params.set('kind', kind);
		const response = await fetch(`/api/assets?${params}`);
		if (!response.ok) throw new Error(`Couldn't load assets (${response.status})`);
		return (await response.json()) as AssetPage;
	}

	async function changeKind(value: string | undefined) {
		kind = (value ?? 'all') as typeof kind;
		selected.clear();
		const page = await fetchPage(null);
		assets = page.assets;
		cursor = page.cursor;
	}

	async function loadMore() {
		loading = true;
		try {
			const page = await fetchPage(cursor);
			assets = [...assets, ...page.assets.filter((asset) => !assets.some((existing) => existing.key === asset.key))];
			cursor = page.cursor;
		} finally {
			loading = false;
		}
	}

	async function upload(files: File[]) {
		if (files.length === 0) return;
		uploading = true;
		try {
			const body = new FormData();
			for (const file of files) body.append('file', file, file.name || `pasted-${Date.now()}.png`);
			const response = await fetch('/api/assets', { method: 'POST', body });
			if (!response.ok) throw new Error(await response.text());
			const { assets: uploaded } = (await response.json()) as { assets: Asset[] };
			const added = uploaded.filter((asset) => !assets.some((existing) => existing.key === asset.key));
			assets = [...added, ...assets];
			counts = { ...counts, total: counts.total + added.length };
			for (const asset of uploaded) fresh.add(asset.key);
			if (uploaded.length === 1) {
				await navigator.clipboard.writeText(sharedUrl(uploaded[0])).catch(() => {});
				toast.show('Uploaded, and the link is on your clipboard', { variant: 'success' });
			} else {
				toast.show(`Uploaded ${uploaded.length} files`, { variant: 'success' });
			}
		} catch (cause) {
			toast.show(`Upload failed: ${cause instanceof Error ? cause.message : cause}`, { variant: 'danger' });
		} finally {
			uploading = false;
		}
	}

	async function confirmDelete() {
		deleting = true;
		deleteError = undefined;
		const keys = pendingDelete;
		const failed: string[] = [];
		for (const key of keys) {
			const response = await fetch(`/api/assets/${encodeURIComponent(key)}`, { method: 'DELETE' });
			if (!response.ok) failed.push(key);
		}
		const removed = new Set(keys.filter((key) => !failed.includes(key)));
		assets = assets.filter((asset) => !removed.has(asset.key));
		counts = { ...counts, total: counts.total - removed.size };
		for (const key of removed) selected.delete(key);
		deleting = false;
		if (failed.length) {
			deleteError = `Couldn't delete ${failed.join(', ')}.`;
			pendingDelete = failed;
		} else {
			pendingDelete = [];
			toast.show(`Deleted ${removed.size === 1 ? 'the file' : `${removed.size} files`}`, { variant: 'success' });
		}
	}

	function onPaste(event: ClipboardEvent) {
		const files = Array.from(event.clipboardData?.files ?? []);
		if (files.length) {
			event.preventDefault();
			upload(files);
		}
	}

	function onDrop(event: DragEvent) {
		event.preventDefault();
		dragging = false;
		upload(Array.from(event.dataTransfer?.files ?? []));
	}
</script>

<svelte:window
	onpaste={onPaste}
	ondragover={(event) => {
		event.preventDefault();
		dragging = true;
	}}
	ondragleave={(event) => {
		if (!event.relatedTarget) dragging = false;
	}}
	ondrop={onDrop}
/>

<PageHeader
	title="Bucket Brigade"
	description={`${counts.total} files, ${counts.views} views. Drop files anywhere or paste a screenshot to upload.`}
>
	{#snippet actions()}
		<Button variant="primary" label="Upload" loading={uploading} onclick={() => fileInput.click()}>
			{#snippet leadingIcon()}<Plus class="cinder-icon-sm" />{/snippet}
		</Button>
	{/snippet}
</PageHeader>

<input
	bind:this={fileInput}
	type="file"
	multiple
	accept="image/*,video/*"
	hidden
	onchange={(event) => {
		upload(Array.from(event.currentTarget.files ?? []));
		event.currentTarget.value = '';
	}}
/>

<div class="toolbar">
	<SegmentedControl id="kind" label="Show" labelVisible={false} value={kind} onValueChange={changeKind}>
		<Segment value="all" count={counts.total}>All</Segment>
		<Segment value="image" count={counts.images}>Images</Segment>
		<Segment value="video" count={counts.videos}>Videos</Segment>
	</SegmentedControl>
	<div class="width">
		<Select id="default-width" label="Link width" size="sm" options={widthOptions} value={width} onValueChange={rememberWidth} />
	</div>
</div>

{#if assets.length === 0}
	<EmptyState
		kind="first-use"
		title="No files yet"
		description="Upload a screenshot or recording to get a link you can share."
	/>
{:else}
	<ul class="grid">
		{#each assets as asset (asset.key)}
			<li class:fresh={fresh.has(asset.key)} class:selected={selected.has(asset.key)}>
				<Card padding="none">
					{#snippet media()}
						<div class="media">
						<a class="preview" href={`/assets/${asset.key}`} aria-label={`Details for ${asset.name ?? asset.key}`}>
							{#if isImage(asset)}
								<img
									src={variantUrl(data.publicUrl, asset.key, { width: 640 })}
									srcset={srcset(data.publicUrl, asset.key, [320, 640, 960, 1280])}
									sizes="auto, (max-width: 600px) 100vw, 520px"
									alt=""
									loading="lazy"
								/>
							{:else if isVideo(asset)}
								<video
									src={`${publicUrl(asset)}#t=1`}
									muted
									loop
									playsinline
									preload="metadata"
									onmouseenter={(event) => event.currentTarget.play()}
									onmouseleave={(event) => event.currentTarget.pause()}
								></video>
							{:else}
								<span class="placeholder">{asset.contentType}</span>
							{/if}
						</a>
						<div class="select">
							<Checkbox
								aria-label={`Select ${asset.name ?? asset.key}`}
								checked={selected.has(asset.key)}
								onValueChange={(checked) => (checked ? selected.add(asset.key) : selected.delete(asset.key))}
							/>
						</div>
						</div>
					{/snippet}
					<div class="body">
						<div class="meta">
							<a class="name" href={`/assets/${asset.key}`}>{asset.name ?? asset.key}</a>
							<span class="detail">
								{asset.viewCount} {asset.viewCount === 1 ? 'view' : 'views'}, uploaded <RelativeTime date={asset.uploadedAt} />
							</span>
						</div>
						<div class="actions">
							<CopyButton value={sharedUrl(asset)} label="Copy link" copiedLabel="Link copied" textVisible>Link</CopyButton>
							<CopyButton value={markdown(asset)} label="Copy Markdown" copiedLabel="Markdown copied" textVisible>Markdown</CopyButton>
							<Button variant="ghost-danger" iconOnly aria-label="Delete" onclick={() => (pendingDelete = [asset.key])}>
								<Trash2 class="cinder-icon-sm" />
							</Button>
						</div>
					</div>
				</Card>
			</li>
		{/each}
	</ul>

	<LoadMore
		hasMore={cursor !== null}
		{loading}
		onLoadMore={loadMore}
		itemLabel="files"
		loadedCount={assets.length}
		totalCount={kind === 'all' ? counts.total : kind === 'image' ? counts.images : counts.videos}
		countNoun="files"
	/>
{/if}

{#if selected.size > 0}
	<div class="docked">
		<DockedActionBar label="Selection">
			{selected.size} selected
			{#snippet actions()}
				<Button label="Select all" onclick={() => assets.forEach((asset) => selected.add(asset.key))} />
				<Button label="Clear" variant="ghost" onclick={() => selected.clear()} />
				<Button label={`Delete ${selected.size}`} variant="danger" onclick={() => (pendingDelete = [...selected])} />
			{/snippet}
		</DockedActionBar>
	</div>
{/if}

<ConfirmDialog
	open={pendingDelete.length > 0}
	title={pendingDelete.length === 1 ? 'Delete this file?' : `Delete ${pendingDelete.length} files?`}
	description="This removes the file, its resized copies and its view history. Links to it stop working."
	confirmLabel="Delete"
	busyLabel="Deleting…"
	destructive
	busy={deleting}
	closeOnConfirm={false}
	error={deleteError}
	onConfirm={confirmDelete}
	onCancel={() => {
		pendingDelete = [];
		deleteError = undefined;
	}}
/>

{#if dragging}
	<div class="dropzone" aria-hidden="true">Drop to upload</div>
{/if}

<style>
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		justify-content: space-between;
		gap: var(--cinder-space-4);
		margin-block: var(--cinder-space-5) var(--cinder-space-4);
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
		gap: var(--cinder-space-4);
		margin: 0 0 var(--cinder-space-6);
		padding: 0;
		list-style: none;
	}

	.grid li {
		border-radius: var(--cinder-radius-lg);
		transition: box-shadow 200ms;
	}

	.grid li.fresh {
		box-shadow: 0 0 0 2px var(--cinder-border-contrast);
	}

	.grid li.selected {
		box-shadow: 0 0 0 2px var(--cinder-border-strong);
	}

	.preview {
		display: block;
		aspect-ratio: 16 / 10;
		background: var(--cinder-surface-inset);
		overflow: hidden;
	}

	.preview img,
	.preview video {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.placeholder {
		display: grid;
		place-items: center;
		height: 100%;
		color: var(--cinder-text-muted);
		font-size: var(--cinder-text-sm);
	}

	.body {
		display: grid;
		min-width: 0;
		gap: var(--cinder-space-2);
		padding: var(--cinder-space-3);
	}

	.meta {
		display: grid;
		gap: var(--cinder-space-1);
		min-width: 0;
	}

	.name {
		color: inherit;
		font-weight: var(--cinder-font-semibold);
		text-decoration: none;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.name:hover {
		text-decoration: underline;
	}

	.detail {
		color: var(--cinder-text-muted);
		font-size: var(--cinder-text-sm);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.actions {
		display: flex;
		flex-wrap: nowrap;
		align-items: center;
		justify-content: flex-end;
		gap: var(--cinder-space-1);
	}

	.actions > :global(:last-child) {
		margin-inline-start: auto;
	}

	.width {
		width: 11rem;
	}

	.media {
		position: relative;
	}

	.select {
		position: absolute;
		inset-block-start: var(--cinder-space-2);
		inset-inline-start: var(--cinder-space-2);
		display: grid;
		place-items: center;
		padding: var(--cinder-space-1);
		border-radius: var(--cinder-radius-sm);
		background: var(--cinder-surface-raised);
		box-shadow: var(--cinder-shadow-sm);
		opacity: 0;
		transition: opacity 150ms;
	}

	.grid li:hover .select,
	.grid li:focus-within .select,
	.grid:has(li.selected) .select {
		opacity: 1;
	}

	.docked {
		position: fixed;
		inset: auto 0 0;
		z-index: 10;
	}

	.dropzone {
		position: fixed;
		inset: var(--cinder-space-4);
		display: grid;
		place-items: center;
		border: 2px dashed var(--cinder-border-strong);
		border-radius: var(--cinder-radius-lg);
		background: var(--cinder-surface-translucent);
		font-size: var(--cinder-text-xl);
		pointer-events: none;
	}
</style>
