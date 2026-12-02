<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		AspectRatio,
		Button,
		Checkbox,
		ConfirmDialog,
		Code,
		DockedActionBar,
		EmptyState,
		GridList,
		GridListItem,
		Image,
		LinkIcon,
		LoadMore,
		PageHeader,
		Plus,
		RelativeTime,
		Segment,
		SegmentedControl,
		Select,
		Stack,
		Text,
		Tooltip,
		Trash2,
		useToast,
	} from '@lostgradient/cinder';
	import { onMount } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { type Asset, type AssetKind, type AssetPage, isImage, isVideo, SIZES, srcset, variantUrl } from '#lib/assets.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const toast = useToast();

	async function copy(text: string, message: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.show(message, { variant: 'success' });
		} catch {
			toast.show('Could not copy to the clipboard', { variant: 'danger' });
		}
	}

	// Writable deriveds: local edits stick until `data` reloads.
	let assets = $derived<Asset[]>(data.page.assets);
	let cursor = $derived<string | null>(data.page.cursor);
	let counts = $derived(data.counts);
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
		const response = await fetch(`${resolve('/api/assets')}?${params}`);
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
			const response = await fetch(resolve('/api/assets'), { method: 'POST', body });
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
			const response = await fetch(resolve('/api/assets/[key]', { key }), { method: 'DELETE' });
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

	function playOnHover(video: HTMLVideoElement) {
		const item = video.closest('li');
		if (!item) return;
		const play = () => video.play().catch(() => {});
		const pause = () => video.pause();
		item.addEventListener('mouseenter', play);
		item.addEventListener('mouseleave', pause);
		return () => {
			item.removeEventListener('mouseenter', play);
			item.removeEventListener('mouseleave', pause);
		};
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

<Stack gap="var(--cinder-space-5)">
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

	<Stack direction="row" justify="between" align="end" wrap gap="var(--cinder-space-4)">
		<SegmentedControl id="kind" label="Show" labelVisible={false} value={kind} onValueChange={changeKind}>
			<Segment value="all" count={counts.total}>All</Segment>
			<Segment value="image" count={counts.images}>Images</Segment>
			<Segment value="video" count={counts.videos}>Videos</Segment>
		</SegmentedControl>
		<Select id="default-width" class="width" label="Link width" size="sm" options={widthOptions} value={width} onValueChange={rememberWidth} />
	</Stack>

	{#if assets.length === 0}
		<EmptyState kind="first-use" title="No files yet" description="Upload a screenshot or recording to get a link you can share." />
	{:else}
		<GridList minColumnWidth="16rem" aria-label="Files">
			{#each assets as asset (asset.key)}
				<GridListItem
					href={resolve('/assets/[key]', { key: asset.key })}
					class={[fresh.has(asset.key) && 'fresh', selected.has(asset.key) && 'selected'].filter(Boolean).join(' ')}
				>
					{#snippet image()}
						<AspectRatio ratio="16 / 10" class="thumbnail">
							{#if isImage(asset)}
								<Image
									src={variantUrl(data.publicUrl, asset.key, { width: 640 })}
									srcset={srcset(data.publicUrl, asset.key, [320, 640, 960, 1280])}
									sizes="auto, (max-width: 600px) 100vw, 520px"
									alt=""
									fit="cover"
									ratio="16 / 10"
								/>
							{:else if isVideo(asset)}
								<video src={`${publicUrl(asset)}#t=1`} muted loop playsinline preload="metadata" {@attach playOnHover}></video>
							{/if}
						</AspectRatio>
						<div class="select" data-cinder-stretched-link-escape>
							<Checkbox
								aria-label={`Select ${asset.name ?? asset.key}`}
								checked={selected.has(asset.key)}
								onValueChange={(checked) => (checked ? selected.add(asset.key) : selected.delete(asset.key))}
							/>
						</div>
					{/snippet}
					{#snippet title()}<Text truncate="middle" tailLength={12} text={asset.name ?? asset.key} />{/snippet}
					{#snippet subtitle()}
						{asset.viewCount} {asset.viewCount === 1 ? 'view' : 'views'}, uploaded <RelativeTime date={asset.uploadedAt} />
					{/snippet}
					{#snippet actions()}
						<Tooltip text="Copy link" describe={false}>
							<Button variant="ghost" iconOnly aria-label="Copy link" onclick={() => copy(sharedUrl(asset), 'Link copied')}>
								<LinkIcon class="cinder-icon-sm" />
							</Button>
						</Tooltip>
						<Tooltip text="Copy Markdown" describe={false}>
							<Button variant="ghost" iconOnly aria-label="Copy Markdown" onclick={() => copy(markdown(asset), 'Markdown copied')}>
								<Code class="cinder-icon-sm" />
							</Button>
						</Tooltip>
						<Button class="delete" variant="ghost-danger" iconOnly aria-label="Delete" onclick={() => (pendingDelete = [asset.key])}>
							<Trash2 class="cinder-icon-sm" />
						</Button>
					{/snippet}
				</GridListItem>
			{/each}
		</GridList>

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
		<DockedActionBar label="Selection">
			{selected.size} selected
			{#snippet actions()}
				<Button label="Select all" onclick={() => assets.forEach((asset) => selected.add(asset.key))} />
				<Button label="Clear" variant="ghost" onclick={() => selected.clear()} />
				<Button label={`Delete ${selected.size}`} variant="danger" onclick={() => (pendingDelete = [...selected])} />
			{/snippet}
		</DockedActionBar>
	{/if}
</Stack>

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
	/* Cinder has no page-wide drop target; FileUpload's dropzone is an inline box. */
	.dropzone {
		position: fixed;
		inset: var(--cinder-space-4);
		display: grid;
		place-items: center;
		border: var(--cinder-border-width) dashed var(--cinder-border-strong);
		border-radius: var(--cinder-radius-lg);
		background: var(--cinder-surface-translucent);
		font-size: var(--cinder-text-xl);
		pointer-events: none;
	}

	:global(.width) {
		inline-size: 11rem;
	}

	/* Bleeds the thumbnail to the card's edges, past GridListItem's padding. */
	:global(.cinder-grid-list__item .cinder-grid-list__image) {
		margin-block-start: calc(-1 * var(--cinder-space-4));
		margin-inline: calc(-1 * var(--cinder-space-4));
	}

	:global(.thumbnail) {
		overflow: hidden;
		border-start-start-radius: calc(var(--cinder-radius-lg) - var(--cinder-border-width));
		border-start-end-radius: calc(var(--cinder-radius-lg) - var(--cinder-border-width));
		background: var(--cinder-surface-inset);
	}

	:global(.thumbnail) video {
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		display: block;
	}

	:global(.cinder-grid-list__image) {
		position: relative;
	}

	.select {
		position: absolute;
		inset-block-start: var(--cinder-space-2);
		inset-inline-start: var(--cinder-space-2);
		padding: var(--cinder-space-1);
		border-radius: var(--cinder-radius-sm);
		background: var(--cinder-surface-raised);
		box-shadow: var(--cinder-shadow-sm);
		opacity: 0;
		transition: opacity 150ms;
	}

	:global(.cinder-grid-list__item:hover) .select,
	:global(.cinder-grid-list__item:focus-within) .select,
	:global(.cinder-grid-list:has(.selected)) .select {
		opacity: 1;
	}

	:global(.cinder-grid-list__item.fresh) {
		border-color: var(--cinder-border-contrast);
	}

	:global(.cinder-grid-list__item.selected) {
		border-color: var(--cinder-border-strong);
		box-shadow: var(--cinder-shadow-md);
	}

	:global(.cinder-grid-list__actions .delete) {
		margin-inline-start: auto;
	}
</style>
