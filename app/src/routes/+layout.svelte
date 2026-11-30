<script lang="ts">
	import { guardThemeTransitions, ToastRegion, trackInputModality } from '@lostgradient/cinder';
	import { onMount } from 'svelte';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	onMount(() => {
		const stopGuarding = guardThemeTransitions();
		const stopTracking = trackInputModality();
		return () => {
			stopGuarding();
			stopTracking();
		};
	});
</script>

<svelte:head>
	<title>Bucket Brigade</title>
	<meta name="description" content="Screenshots and recordings with shareable links and view counts." />
</svelte:head>

<ToastRegion position="bottom-right">
	<main class="shell">
		{@render children()}
	</main>
</ToastRegion>

<style>
	:global(html) {
		color-scheme: light dark;
	}

	:global(body) {
		margin: 0;
		background: var(--cinder-surface-canvas);
		color: var(--cinder-text-default);
	}

	.shell {
		box-sizing: border-box;
		max-width: 1440px;
		margin-inline: auto;
		padding: var(--cinder-space-6) var(--cinder-space-4) 120px;
	}
</style>
