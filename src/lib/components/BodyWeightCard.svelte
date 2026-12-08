<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { getRepository } from '$lib/db';
	import { readLatestBodyWeightKg } from '$lib/native';
	import { newId } from '$lib/id';
	import { kg, relativeDay } from '$lib/format';
	import type { BodyWeightEntry } from '$lib/types';
	import LineChart from '$lib/components/charts/LineChart.svelte';
	import Button from '$lib/components/Button.svelte';
	import LoadFailed from '$lib/components/LoadFailed.svelte';

	// Body weight is HEALTH DATA: this series is stored LOCAL-ONLY (never iCloud, per
	// 5.1.3(ii)) via the repository. It can prefill from the latest Apple Health sample.
	let entries = $state<BodyWeightEntry[]>([]);
	let input = $state<string | number | null>('');
	let adding = $state(false);
	let removing = $state(false);
	/** The entry just removed, until the next change — a hard delete gets an Undo. */
	// raw, not a deep $state proxy: Undo hands this object straight to IndexedDB, which
	// cannot clone a proxy (every Undo failed, and the entry was gone for good)
	let removed = $state.raw<BodyWeightEntry | null>(null);
	let loaded = $state(false);
	// a failed read is not "no entries yet" — say so, with a retry
	let failed = $state(false);
	let error = $state('');

	// Anything outside this range is a typo, not a body weight: 780 for 78.0 used to go
	// straight into the series and flatten the chart for good, with no way to take it out.
	const MIN_KG = 20;
	const MAX_KG = 400;

	onMount(load);
	async function load() {
		failed = false;
		try {
			entries = await getRepository().listBodyWeights();
		} catch {
			failed = true;
			return;
		} finally {
			loaded = true;
		}
		if (!input) {
			const last = entries.length ? entries[entries.length - 1].kg : await readLatestBodyWeightKg();
			if (last != null) input = kg(last);
		}
	}

	function monthDay(iso: string): string {
		const d = new Date(iso);
		return `${d.getMonth() + 1}/${d.getDate()}`;
	}

	const latest = $derived(entries.length ? entries[entries.length - 1] : null);
	const delta = $derived(entries.length >= 2 ? entries[entries.length - 1].kg - entries[0].kg : null);
	const series = $derived([{ data: entries.map((e) => e.kg), color: 'var(--accent)' }]);
	const labels = $derived(entries.map((e) => monthDay(e.at)));

	async function log() {
		if (adding) return;
		const v = parseFloat(String(input ?? ''));
		if (!Number.isFinite(v)) {
			error = 'Enter your weight in kg.';
			return;
		}
		if (v < MIN_KG) {
			error = `That’s below ${MIN_KG} kg — enter your weight in kg.`;
			return;
		}
		if (v > MAX_KG) {
			error = `That’s above ${MAX_KG} kg — check the decimal point.`;
			return;
		}
		error = '';
		removed = null;
		adding = true;
		try {
			await getRepository().addBodyWeight({
				id: newId(),
				at: new Date().toISOString(),
				kg: Math.round(v * 10) / 10
			});
			await load();
		} catch {
			error = 'Could not save this entry. Try again.';
		} finally {
			adding = false;
		}
	}

	/** Take back the latest entry — a typo, or a reading logged twice. Body weight is
	 *  local-only and hard-deleted (never synced), so there is no tombstone to keep. */
	async function removeLatest() {
		const entry = latest;
		if (!entry || removing) return;
		removing = true;
		error = '';
		try {
			await getRepository().deleteBodyWeight(entry.id);
			removed = $state.snapshot(entry);
			await load();
			focusAction('Undo');
		} catch {
			error = 'Could not remove that entry. Try again.';
		} finally {
			removing = false;
		}
	}

	// The button just used is gone or renamed once the list changes, and focus fell to
	// <body> — VoiceOver jumped to the top of the screen. Put it on the natural next one.
	let cardEl = $state<HTMLElement>();
	async function focusAction(prefix: 'Undo' | 'Remove') {
		await tick();
		cardEl?.querySelector<HTMLElement>(`[aria-label^="${prefix}"]`)?.focus();
	}

	/** Put the removed entry back as it was (same id, same time). */
	async function undoRemove() {
		const entry = removed;
		if (!entry || removing) return;
		removing = true;
		error = '';
		try {
			await getRepository().addBodyWeight(entry);
			removed = null;
			await load();
			focusAction('Remove');
		} catch {
			error = 'Could not restore that entry. Try again.';
		} finally {
			removing = false;
		}
	}
</script>

<div class="card card-pad" bind:this={cardEl}>
	{#if failed}
		<div class="h-sec">Body weight</div>
		<LoadFailed noun="body-weight entries" onretry={load} />
	{:else}
		<div class="row" style="justify-content:space-between;align-items:flex-start">
			<div>
				<div class="h-sec">Body weight</div>
				{#if latest}
					<div style="font-size:calc(var(--dt-base)*24/17);font-weight:700;margin-top:2px">
						{kg(latest.kg)} <span class="txt-sm" style="font-weight:500">kg</span>
					</div>
					{#if delta != null}
						<div class="txt-sm" style="color:{delta <= 0 ? 'var(--accent-ink)' : 'var(--ink-2)'}">
							{delta >= 0 ? '+' : ''}{kg(delta)} kg since {monthDay(entries[0].at)}
						</div>
					{/if}
				{:else if loaded}
					<div class="txt-sm" style="margin-top:2px">Log your weight to start the trend.</div>
				{/if}
			</div>
		</div>

		{#if entries.length >= 2}
			<div style="margin-top:10px"><LineChart {series} {labels} h={140} label="Body weight trend" /></div>
		{/if}

		<div style="display:flex;gap:8px;margin-top:12px">
			<input
				class="inp"
				type="number"
				step="0.1"
				min={MIN_KG}
				max={MAX_KG}
				inputmode="decimal"
				placeholder="kg"
				aria-label="Body weight in kilograms"
				aria-invalid={error ? true : undefined}
				aria-describedby={error ? 'bw-error' : undefined}
				bind:value={input}
				oninput={() => (error = '')}
				style="flex:1;height:40px;text-align:left;padding-inline:12px"
			/>
			<Button size="medium" onclick={log} disabled={adding}>Log</Button>
		</div>
		{#if error}
			<div id="bw-error" class="txt-sm" role="alert" style="margin-top:8px;color:var(--warn)">{error}</div>
		{/if}
		{#if removed}
			<div class="row" role="status" style="justify-content:space-between;gap:10px;margin-top:6px;padding:0">
				<span class="txt-sm">Removed the {kg(removed.kg)} kg entry.</span>
				<Button
					size="regular"
					variant="plain"
					label={`Undo: put back the ${kg(removed.kg)} kg entry`}
					onclick={undoRemove}
					disabled={removing}>Undo</Button
				>
			</div>
		{/if}
		{#if latest}
			<div class="row" style="justify-content:space-between;gap:10px;margin-top:6px;padding:0">
				<span class="txt-sm">Last entry {kg(latest.kg)} kg · {relativeDay(latest.at)}</span>
				<Button
					size="regular"
					variant="plain"
					label={`Remove the ${kg(latest.kg)} kg entry from ${relativeDay(latest.at)}`}
					onclick={removeLatest}
					disabled={removing}>{removing ? 'Removing…' : 'Remove'}</Button
				>
			</div>
		{/if}
	{/if}
</div>
