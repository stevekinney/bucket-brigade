<script lang="ts">
	import { Container, guardThemeTransitions, ToastRegion, trackInputModality } from '@lostgradient/cinder';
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
	<Container as="main" maxWidth="wide" class="shell">
		{@render children()}
	</Container>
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

	:global(.shell) {
		padding-block: var(--cinder-space-6);
	}
</style>
