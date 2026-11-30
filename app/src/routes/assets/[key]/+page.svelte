<script lang="ts">
	import { goto } from '$app/navigation';
	import {
		BarChart,
		Breadcrumbs,
		Button,
		Card,
		ConfirmDialog,
		CopyButton,
		DescriptionList,
		EmptyState,
		PageHeader,
		RelativeTime,
		Statistic,
		StatisticGroup,
		Table,
		TableBody,
		TableCell,
		TableHeader,
		TableHeaderCell,
		TableRow,
		useToast,
	} from '@lostgradient/cinder';
	import { formatSize, isImage, isVideo, srcset, variantUrl } from '#lib/assets.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const toast = useToast();

	const asset = $derived(data.asset);
	const stats = $derived(data.stats);
	const url = $derived(`${data.publicUrl}/${asset.key}`);
	const lastWeek = $derived(stats.daily.slice(-7).reduce((sum, day) => sum + day.views, 0));

	let confirming = $state(false);
	let deleting = $state(false);
	let deleteError = $state<string>();

	async function remove() {
		deleting = true;
		deleteError = undefined;
		const response = await fetch(`/api/assets/${encodeURIComponent(asset.key)}`, { method: 'DELETE' });
		deleting = false;
		if (!response.ok) {
			deleteError = `The server answered ${response.status}.`;
			return;
		}
		toast.show('Deleted the file', { variant: 'success' });
		await goto('/');
	}

	const place = (view: { city: string | null; region: string | null; country: string | null }) =>
		[view.city, view.region, view.country].filter(Boolean).join(', ') || 'Unknown';

	const referrerLabel = (referrer: string | null) => {
		if (!referrer) return 'Direct or hidden';
		try {
			const parsed = new URL(referrer);
			return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
		} catch {
			return referrer;
		}
	};
</script>

<svelte:head>
	<title>{asset.name ?? asset.key}, Bucket Brigade</title>
</svelte:head>

<PageHeader title={asset.name ?? asset.key} titleLines={1}>
	{#snippet breadcrumbs()}
		<Breadcrumbs label="Breadcrumb" items={[{ label: 'All files', href: '/' }, { label: asset.name ?? asset.key }]} />
	{/snippet}
	{#snippet actions()}
		<CopyButton value={url} label="Copy link" copiedLabel="Link copied" textVisible>Copy link</CopyButton>
		<Button label="Open" href={url} target="_blank" rel="noopener" />
		<Button label="Delete" variant="soft-danger" onclick={() => (confirming = true)} />
	{/snippet}
</PageHeader>

<div class="layout">
	<div class="preview">
		{#if isImage(asset)}
			<img
				src={variantUrl(data.publicUrl, asset.key, { width: 1280 })}
				srcset={srcset(data.publicUrl, asset.key, [640, 960, 1280, 1920, 2560])}
				sizes="(max-width: 800px) 100vw, 66vw"
				alt={asset.name ?? ''}
			/>
		{:else if isVideo(asset)}
			<video src={url} controls playsinline preload="metadata"></video>
		{/if}
	</div>

	<Card title="Details">
		<DescriptionList
			items={[
				{ term: 'Key', definition: { type: 'identifier', value: asset.key } },
				{ term: 'Type', definition: asset.contentType },
				{ term: 'Size', definition: formatSize(asset.size) },
				{ term: 'Uploaded', definition: new Date(asset.uploadedAt).toLocaleString() },
				{ term: 'Last viewed', definition: asset.lastViewedAt ? new Date(asset.lastViewedAt).toLocaleString() : 'Never' },
			]}
		/>
	</Card>
</div>

<section class="section">
	<StatisticGroup columns={3} label="Views">
		<Statistic label="Total views" value={asset.viewCount} />
		<Statistic label="Last 7 days" value={lastWeek} />
		<Statistic label="Last 30 days" value={stats.daily.reduce((sum, day) => sum + day.views, 0)} />
	</StatisticGroup>
</section>

{#if stats.recent.length === 0}
	<section class="section">
		<EmptyState kind="first-use" title="No views yet" description="Views appear here once someone opens the link." headingLevel={2} />
	</section>
{:else}
	<section class="section">
		<Card title="Views per day" description="The last 30 days, in UTC">
			<BarChart
				label="Views per day"
				data={stats.daily}
				categoryKey="day"
				series={[{ id: 'views', label: 'Views', valueKey: 'views' }]}
				legendPosition="none"
				height={220}
				tooltip
			/>
		</Card>
	</section>

	<section class="section split">
		<Card title="Top referrers">
			<Table caption="Top referrers" fit frameless>
				<TableHeader>
					<TableRow>
						<TableHeaderCell>Referrer</TableHeaderCell>
						<TableHeaderCell align="right">Views</TableHeaderCell>
					</TableRow>
				</TableHeader>
				<TableBody>
					{#each stats.referrers as row (row.label)}
						<TableRow>
							<TableCell truncate>{referrerLabel(row.label || null)}</TableCell>
							<TableCell align="right">{row.views}</TableCell>
						</TableRow>
					{/each}
				</TableBody>
			</Table>
		</Card>
		<Card title="Top countries">
			<Table caption="Top countries" fit frameless>
				<TableHeader>
					<TableRow>
						<TableHeaderCell>Country</TableHeaderCell>
						<TableHeaderCell align="right">Views</TableHeaderCell>
					</TableRow>
				</TableHeader>
				<TableBody>
					{#each stats.countries as row (row.label)}
						<TableRow>
							<TableCell>{row.label || 'Unknown'}</TableCell>
							<TableCell align="right">{row.views}</TableCell>
						</TableRow>
					{/each}
				</TableBody>
			</Table>
		</Card>
	</section>

	<section class="section">
		<Card title="Recent views" description="The latest 100. Images embedded on GitHub load through its image proxy, so those views show GitHub's location and user agent.">
			<Table caption="Recent views" fit frameless stickyHeader>
				<TableHeader>
					<TableRow>
						<TableHeaderCell>When</TableHeaderCell>
						<TableHeaderCell>Referrer</TableHeaderCell>
						<TableHeaderCell>Location</TableHeaderCell>
						<TableHeaderCell>User agent</TableHeaderCell>
						<TableHeaderCell>Size</TableHeaderCell>
					</TableRow>
				</TableHeader>
				<TableBody>
					{#each stats.recent as view (view.id)}
						<TableRow>
							<TableCell><RelativeTime date={view.viewedAt} /></TableCell>
							<TableCell truncate>{referrerLabel(view.referrer)}</TableCell>
							<TableCell truncate>
								{place(view)}
								{#snippet detail()}{view.asOrganization ?? ''}{view.colo ? `, ${view.colo}` : ''}{/snippet}
							</TableCell>
							<TableCell truncate>{view.userAgent ?? 'None'}</TableCell>
							<TableCell>{view.variant ?? 'Original'}</TableCell>
						</TableRow>
					{/each}
				</TableBody>
			</Table>
		</Card>
	</section>
{/if}

<ConfirmDialog
	bind:open={confirming}
	title="Delete this file?"
	description="This removes the file, its resized copies and its view history. Links to it stop working."
	confirmLabel="Delete"
	busyLabel="Deleting…"
	destructive
	busy={deleting}
	closeOnConfirm={false}
	error={deleteError}
	onConfirm={remove}
/>

<style>
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr);
		gap: var(--cinder-space-4);
		margin-block-start: var(--cinder-space-5);
		align-items: start;
	}

	@media (max-width: 800px) {
		.layout {
			grid-template-columns: 1fr;
		}
	}

	.preview {
		border-radius: var(--cinder-radius-lg);
		background: var(--cinder-surface-inset);
		overflow: hidden;
		display: grid;
		place-items: center;
	}

	.preview img,
	.preview video {
		max-width: 100%;
		max-height: 70vh;
		display: block;
	}

	.section {
		margin-block-start: var(--cinder-space-5);
	}

	.split {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
		gap: var(--cinder-space-4);
	}
</style>
