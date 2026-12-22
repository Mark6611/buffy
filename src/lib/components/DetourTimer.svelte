<script lang="ts">
	// The workout's timer on the screens a live workout is left for and come back to:
	// Add Exercise (/picker) and Custom Exercise (/exercise/new). They have no rail either
	// ($lib/statusRail NO_RAIL — forms), so on the folded Duo the column under the camera
	// went blank mid-workout and the running rest went out of sight (the user, 2026-12-22).
	//
	// The same pill, without what needs the set list: its read-out is plain text (a tap
	// must not throw away the form by going back), and there is no Done and no hold. The
	// rest's +15, Skip and Undo work as on the workout screen.
	import { onMount } from 'svelte';
	import WorkoutTimer from './WorkoutTimer.svelte';
	import { workout } from '$lib/stores/workout.svelte';
	import { statusRail } from '$lib/statusRail.svelte';
	import { watchHingeClosed } from '$lib/hinge';
	import { watchSplit } from '$lib/split';
	import { timerPillShown } from '$lib/workoutTimer';

	let split = $state(false);
	let hingeClosed = $state(false);
	onMount(() => watchSplit((v) => (split = v)));
	onMount(() => watchHingeClosed((v) => (hingeClosed = v)));
	const shown = $derived(
		timerPillShown({ railOn: statusRail.on, hingeClosed, split, paneShown: false, live: workout.session != null, finishing: false })
	);
</script>

{#if shown}
	<WorkoutTimer />
{/if}
