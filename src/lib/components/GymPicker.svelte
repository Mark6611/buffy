<script lang="ts">
	// Choose the gym for a template or a workout: tap one you have used before, or type
	// a new name. A gym is only its name (see $lib/gyms) — there is nothing to create
	// first. `value` is the raw text; the owner normalizes it when it saves.
	import { GYM_NAME_MAX, sameGym, type KnownGym } from '$lib/gyms';

	let {
		value = $bindable(''),
		gyms = [],
		label = 'Gym',
		hint = '',
		id = 'gym-name',
		onenter
	}: {
		value?: string;
		/** gyms already in use, most recent first */
		gyms?: KnownGym[];
		label?: string;
		hint?: string;
		id?: string;
		/** Return on the keyboard — its key says "done", so it should finish the job */
		onenter?: () => void;
	} = $props();

	function keydown(e: KeyboardEvent) {
		if (e.key !== 'Enter') return;
		e.preventDefault();
		// commit what the keyboard may still be composing, then act (or just put it away)
		const input = e.currentTarget as HTMLInputElement;
		if (onenter) onenter();
		else input.blur();
	}
</script>

<div class="gympick">
	<label class="gym-field" for={id}>
		<span class="txt-sm">{label}</span>
		<input
			{id}
			class="inp gym-input"
			type="text"
			maxlength={GYM_NAME_MAX}
			autocapitalize="words"
			autocomplete="off"
			enterkeyhint="done"
			placeholder="No gym"
			bind:value
			onkeydown={keydown}
		/>
	</label>
	{#if gyms.length}
		<div class="gym-chips" role="group" aria-label="Gyms you have used">
			{#each gyms as gym (gym.name)}
				<button
					type="button"
					class="chip {sameGym(gym.name, value) ? 'solid' : ''}"
					aria-pressed={sameGym(gym.name, value)}
					onclick={() => (value = gym.name)}>{gym.name}</button
				>
			{/each}
			{#if value.trim() !== ''}
				<button type="button" class="chip" onclick={() => (value = '')}>No gym</button>
			{/if}
		</div>
	{/if}
	{#if hint}<p class="txt-sm gym-hint">{hint}</p>{/if}
</div>

<style>
	.gympick { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
	.gym-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
	/* a text field, not a set-table cell: full width, left-aligned, UI font, and the
	   16px floor that stops iOS zooming the page when it takes focus */
	/* .gym-field in the selector on purpose: app.css sizes set-table cells with
	   input.inp[type="text"], which outranks a lone class and squeezed this to 64px. */
	.gym-field .gym-input {
		width: 100%;
		min-width: 0;
		min-height: 46px;
		padding: 10px 12px;
		text-align: left;
		justify-content: flex-start;
		font-family: var(--font-ui);
		font-size: max(16px, var(--dt-base));
	}
	/* wrap, never scroll sideways: a gym name can be long and there are only a few */
	/* 14px between rows: each chip's tap area reaches 8px past its edge (app.css), and
	   two wrapped rows must not claim the same strip */
	.gym-chips { display: flex; flex-wrap: wrap; gap: 14px 8px; }
	.gym-chips .chip { white-space: normal; text-align: left; overflow-wrap: anywhere; }
	.gym-hint { margin: 0; }
</style>
