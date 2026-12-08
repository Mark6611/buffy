<script lang="ts">
	import { onMount } from 'svelte';
	import { getRepository } from '$lib/db';
	import { exportJSON, exportCSV, parseBackup, importBackup, replaceBackup, ReplaceIncompleteError, type BuffyBackup, type ImportMode } from '$lib/data';
	import { countOf, relativeDay } from '$lib/format';
	import { settings } from '$lib/stores/settings.svelte';
	import { isNative } from '$lib/native';
	import { sheetOut, backdropOut, sheetDrag, dialogFocus } from '$lib/sheet';
	import TopBar from '$lib/components/TopBar.svelte';
	import Button from '$lib/components/Button.svelte';
	import Icon from '$lib/components/Icon.svelte';

	let counts = $state({ sessions: 0, templates: 0 });
	let lastBackup = $state<string | null>(null);
	let lastAuto = $state<string | null>(null);
	let message = $state('');
	let replaceMessage = $state('');
	let busy = $state(false);

	let fileInput: HTMLInputElement;
	let mode: ImportMode = 'merge';
	let pending = $state<{ backup: BuffyBackup; name: string } | null>(null);
	let exportFirst = $state(true);
	let backupDownloaded = $state(false);

	/** Dismiss the replace sheet (Cancel, backdrop, drag, Escape) — refused while the
	 *  safety export or the replace itself is running. */
	function closeReplace() {
		if (busy) return;
		pending = null;
	}

	onMount(async () => {
		// the replace sheet has to say whether iCloud sync will undo the wipe
		await settings.load();
		await refresh();
	});
	async function refresh() {
		const repo = getRepository();
		const [s, t] = await Promise.all([repo.listSessions(), repo.listTemplates()]);
		counts = { sessions: s.length, templates: t.length };
		lastBackup = localStorage.getItem('buffy:lastBackup');
		lastAuto = localStorage.getItem('buffy:lastAutoBackup');
	}

	async function doExportJSON() {
		if (busy) return;
		busy = true;
		try {
			const result = await exportJSON();
			lastBackup = localStorage.getItem('buffy:lastBackup');
			message = result.status === 'cancelled' ? 'Export canceled.'
				: result.status === 'download-started' ? 'Backup download started.' : 'Backup exported.';
		} catch (e) {
			message = e instanceof Error ? `Export failed — ${e.message}` : 'Export failed.';
		} finally {
			busy = false;
		}
	}

	async function doExportCSV() {
		if (busy) return;
		busy = true;
		try {
			const result = await exportCSV();
			message = result.status === 'cancelled' ? 'Export canceled.'
				: result.status === 'download-started' ? 'CSV download started.' : 'CSV exported.';
		} catch (e) {
			message = e instanceof Error ? `Export failed — ${e.message}` : 'Export failed.';
		} finally {
			busy = false;
		}
	}

	function pick(m: ImportMode) {
		if (busy) return;
		mode = m;
		message = '';
		fileInput.click();
	}
	async function onFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = ''; // allow re-picking the same file
		if (!file) return;
		let backup: BuffyBackup;
		try {
			backup = parseBackup(await file.text());
		} catch (err) {
			message = err instanceof Error ? err.message : 'Could not read that file.';
			return;
		}
		if (mode === 'merge') {
			busy = true;
			try {
				const r = await importBackup(backup, 'merge');
				message =
					`Merged — added ${countOf(r.sessions, 'session')}, ${countOf(r.templates, 'template')}, ${countOf(r.exercises, 'exercise')}` +
					(r.bodyweights ? `, ${countOf(r.bodyweights, 'body-weight entry', 'body-weight entries')}.` : '.');
				await refresh();
			} catch (err) {
				message = err instanceof Error ? `Import failed — ${err.message}` : 'Import failed.';
			} finally {
				busy = false;
			}
		} else {
			replaceMessage = '';
			backupDownloaded = false;
			pending = { backup, name: file.name };
		}
	}
	async function confirmReplace() {
		if (!pending || busy) return;
		busy = true;
		replaceMessage = '';
		try {
			const result = await replaceBackup($state.snapshot(pending.backup), exportFirst && !backupDownloaded);
			if (result.status === 'cancelled') {
				replaceMessage = 'Backup export canceled. Nothing was replaced.';
				return;
			}
			if (result.status === 'download-started') {
				backupDownloaded = true;
				replaceMessage = 'Save the downloaded backup before replacing your data.';
				return;
			}
			const r = result.imported;
			pending = null;
			message =
				`Replaced — loaded ${countOf(r.sessions, 'session')}, ${countOf(r.templates, 'template')}` +
				(r.bodyweights ? `, ${countOf(r.bodyweights, 'body-weight entry', 'body-weight entries')}.` : '.');
			await refresh();
		} catch (err) {
			if (err instanceof ReplaceIncompleteError) {
				// The old data is already cleared. A retry must not run the safety export again:
				// it would save the half-restored database as if it were the data to protect.
				backupDownloaded = true;
				replaceMessage = err.message;
			} else {
				replaceMessage = err instanceof Error ? `Replace stopped — ${err.message}` : 'Replace stopped. Please try again.';
			}
			await refresh();
		} finally {
			busy = false;
		}
	}
</script>

<input bind:this={fileInput} type="file" accept=".json,application/json" onchange={onFile} style="display:none" />

<div class="screen">
	<TopBar title="Backup & restore" />
	<div class="screen-body">
		<div class="pad" style="display:flex;flex-direction:column;gap:18px;padding-bottom:28px">
			<div class="card card-pad" style="display:flex;align-items:center;gap:13px">
				<span class="stat-ic" style="width:42px;height:42px;background:var(--accent-tint)"><Icon name="shield" size={22} color="var(--accent-ink)" /></span>
				<div style="flex:1">
					<div style="font-weight:600">Stored on this device</div>
					<div class="txt-sm">
						Last backup
						<span class="mono">{lastBackup ? relativeDay(lastBackup) : 'never'}</span>
					</div>
					{#if lastAuto}
						<div class="txt-sm" style="color:var(--ink-3)">
							Auto-backup <span class="mono">{relativeDay(lastAuto)}</span> · saved to Files
						</div>
					{/if}
				</div>
			</div>

			{#if message}
				<div class="card card-pad" role="status" style="background:var(--surface-2);border-color:transparent">
					<span class="txt-sm" style="color:var(--ink)">{message}</span>
				</div>
			{/if}

			<div>
				<div class="h-sec" style="margin-bottom:8px">Export</div>
				<div class="card">
					<div class="row" style="justify-content:space-between">
						<div style="display:flex;align-items:center;gap:11px">
							<Icon name="doc" size={19} color="var(--ink-2)" />
							<div><div style="font-weight:500">Full backup · JSON</div><div class="txt-sm">everything — templates, sessions, body weight, settings</div></div>
						</div>
						<Button size="medium" variant="dark" onclick={doExportJSON} disabled={busy}><Icon name="download" size={16} color="#fff" />Export</Button>
					</div>
					<div class="divider"></div>
					<div class="row" style="justify-content:space-between">
						<div style="display:flex;align-items:center;gap:11px">
							<Icon name="chart" size={19} color="var(--ink-2)" />
							<div><div style="font-weight:500">Sessions · CSV</div><div class="txt-sm">one row per logged set · for spreadsheets</div></div>
						</div>
						<Button size="medium" variant="bordered" onclick={doExportCSV} disabled={busy}><Icon name="download" size={16} />CSV</Button>
					</div>
				</div>
			</div>

			<div>
				<div class="h-sec" style="margin-bottom:8px">Import / restore</div>
				<div class="card card-pad" style="margin-bottom:10px">
					<div style="display:flex;align-items:center;gap:11px;margin-bottom:12px">
						<Icon name="upload" size={19} color="var(--ink-2)" />
						<div style="flex:1"><div style="font-weight:500">Restore from file</div><div class="txt-sm">choose a Buffy .json backup</div></div>
					</div>
					<div style="display:flex;gap:9px">
						<Button size="medium" variant="bordered" style="flex:1" onclick={() => pick('merge')} disabled={busy}><Icon name="swap" size={16} />Merge</Button>
						<Button size="medium" variant="bordered" style="flex:1;border-color:var(--warn);color:var(--warn)" onclick={() => pick('replace')} disabled={busy}><Icon name="upload" size={16} color="var(--warn)" />Replace</Button>
					</div>
				</div>
				<div class="txt-sm" style="display:flex;gap:7px;align-items:flex-start;padding-inline:2px">
					<Icon name="alert" size={14} color="var(--ink-3)" style="margin-top:1px;flex:0 0 auto" />
					<span><b style="color:var(--ink)">Merge</b> adds missing sessions & templates. <b style="color:var(--ink)">Replace</b> wipes current data first — it asks you to confirm.</span>
				</div>
			</div>

			<div class="card card-pad" style="background:var(--surface-2);border-color:transparent;display:flex;gap:10px">
				<Icon name="alert" size={18} color="var(--ink-3)" style="flex:0 0 auto" />
				<!-- browsers and PWAs mean nothing to someone using the iPhone app -->
				{#if isNative}
					<div class="txt-sm" style="color:var(--ink-2)">Buffy keeps your data on this device. Deleting the app <b style="color:var(--ink)">erases it</b> — export a backup regularly to stay safe.</div>
				{:else}
					<div class="txt-sm" style="color:var(--ink-2)">Buffy keeps everything in your browser (IndexedDB). Clearing site data or uninstalling the PWA <b style="color:var(--ink)">erases it</b> — export regularly to stay safe.</div>
				{/if}
			</div>
		</div>
	</div>

	{#if pending}
		<button class="sheet-backdrop" aria-label="Cancel" onclick={closeReplace} disabled={busy} out:backdropOut></button>
		<div
			class="sheet"
			role="dialog"
			aria-modal="true"
			aria-labelledby="replace-title"
			tabindex="-1"
			use:dialogFocus={closeReplace}
			use:sheetDrag={closeReplace}
			out:sheetOut
		>
			<div class="sheet-grip" aria-hidden="true"></div>
			<span class="stat-ic" style="width:46px;height:46px;background:var(--warn-tint);margin-bottom:14px"><Icon name="alert" size={24} color="var(--warn)" /></span>
			<div class="h-card" id="replace-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Replace all data?</div>
			<div class="txt" style="margin-bottom:14px">
				This wipes your current <b style="color:var(--ink)">{countOf(counts.sessions, 'session')}</b> and
				<b style="color:var(--ink)">{countOf(counts.templates, 'template')}</b>{#if pending.backup.bodyweights}{' '}and your
					<b style="color:var(--ink)">body-weight log</b>{/if}, then loads
				<span class="mono">{pending.name}</span>.
			</div>
			<!-- Honest about SCOPE. The wipe is local: clearAll() removes the rows outright
			     rather than tombstoning them, so with iCloud sync on the next pull sees
			     every wiped id as "missing locally" and writes it back. We deliberately do
			     NOT propagate the wipe as deletes to other devices — restoring a backup is
			     a device-local repair, not a command to erase the user's other phones — so
			     the sheet says so instead of pretending otherwise. -->
			<div class="txt" style="margin-bottom:14px">
				{#if settings.current.cloudSyncEnabled}
					<b style="color:var(--warn)">iCloud sync is on.</b> This only replaces the data on
					<b style="color:var(--ink)">this device</b> — a later sync can pull the wiped sessions and templates
					back from your other devices. Turn iCloud sync off in Settings first if you want the replace to stick.
				{:else}
					This only replaces the data on <b style="color:var(--ink)">this device</b>, and it can't be undone.
				{/if}
			</div>
			<label style="display:flex;align-items:center;gap:10px;padding:11px 12px;background:var(--surface-2);border-radius:12px;margin-bottom:16px;cursor:pointer">
				<span class="setcheck {exportFirst ? 'done' : ''}" style="width:22px;height:22px" aria-hidden="true">
					{#if exportFirst}<Icon name="check" size={13} sw={2.6} color="#fff" />{/if}
				</span>
				<input type="checkbox" bind:checked={exportFirst} class="sr-only" disabled={busy} />
				<span class="txt-sm" style="color:var(--ink)">Export a backup of current data first</span>
			</label>
			{#if replaceMessage}
				<div class="txt-sm" role="status" style="color:var(--warn);margin-bottom:14px">{replaceMessage}</div>
			{/if}
			<div style="display:flex;gap:10px">
				<Button variant="bordered" style="flex:1" onclick={closeReplace} disabled={busy}>Cancel</Button>
				<Button style="flex:1.3;background:var(--warn);color:#fff" onclick={confirmReplace} disabled={busy}>{busy ? 'Working…' : backupDownloaded ? 'Backup saved — replace' : 'Replace'}</Button>
			</div>
		</div>
	{/if}
</div>
