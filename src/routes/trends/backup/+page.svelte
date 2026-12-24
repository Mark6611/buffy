<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { buildBackup, exportJSON, exportCSV, parseBackup, restoreBackup, replaceBackup, LAST_EXPORT_KEY, type BuffyBackup } from '$lib/data';
	import { isUntouched, mergedMessage, replacedMessage, switchesLeftOff, type RestoreMode } from '$lib/restore';
	import { autoFileInline, autoFileLabel, type AutoFile } from '$lib/backupFiles';
	import { countOf, relativeDayInline } from '$lib/format';
	import { backup as backups, listBackups, openBackup } from '$lib/stores/backup.svelte';
	import { today } from '$lib/stores/today.svelte';
	import { workout } from '$lib/stores/workout.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { isNative } from '$lib/native';
	import { sheetOut, backdropOut, sheetDrag, dialogFocus } from '$lib/sheet';
	import TopBar from '$lib/components/TopBar.svelte';
	import Button from '$lib/components/Button.svelte';
	import Icon from '$lib/components/Icon.svelte';

	// At large text these two can be taller than the screen: then they scroll, rather than
	// run their heading off the top (as app.css does for every sheet above the keyboard).
	const SHEET_FITS = 'max-height:calc(100% - env(safe-area-inset-top, 0px) - 8px);overflow-y:auto;overscroll-behavior:contain';

	let counts = $state({ sessions: 0, templates: 0 });
	let lastBackup = $state<string | null>(null);
	let untouched = $state(false);
	let message = $state('');
	let messageEl = $state<HTMLDivElement>();
	let replaceMessage = $state('');
	let busy = $state(false);

	let fileInput: HTMLInputElement;
	let mode: RestoreMode = 'merge';
	let pending = $state<{ backup: BuffyBackup; name: string } | null>(null);
	let exportFirst = $state(true);
	let backupDownloaded = $state(false);

	/** an automatic backup, read, waiting for "merge or replace?" */
	let chosen = $state<{ backup: BuffyBackup; file: AutoFile } | null>(null);
	function closeChosen() {
		if (busy) return;
		chosen = null;
	}

	/** What came of a restore, an export or a picked file: said at the top, where focus (and
	 *  the page) goes too. Below a week of backups the top is out of sight, and the button
	 *  that led here may be gone (the day's file is renamed as the log grows). */
	async function say(text: string) {
		message = text;
		await tick();
		messageEl?.focus();
	}

	/** Dismiss the replace sheet (Cancel, backdrop, drag, Escape) — refused while the
	 *  safety export or the replace itself is running. */
	function closeReplace() {
		if (busy) return;
		pending = null;
	}

	/** The first look at the log. The list of backups can be on screen before it is done. */
	let looked: Promise<void> | undefined;
	onMount(async () => {
		// the replace sheet has to say whether iCloud sync will undo the wipe
		looked = settings.load().then(refresh);
		await looked;
	});
	/** Never throws: it also runs after a restore that worked, which must not then be
	 *  reported as one that failed. */
	async function refresh() {
		lastBackup = localStorage.getItem(LAST_EXPORT_KEY);
		await listBackups().catch(() => {}); // the status line speaks of a folder that cannot be read
		try {
			const now = await buildBackup();
			counts = { sessions: now.sessions.length, templates: now.templates.length };
			untouched = isUntouched({ ...now, bodyweights: now.bodyweights ?? [] });
		} catch {
			untouched = false; // not known: the safety export stays on
		}
	}

	async function doExportJSON() {
		if (busy) return;
		busy = true;
		try {
			const result = await exportJSON();
			lastBackup = localStorage.getItem(LAST_EXPORT_KEY);
			await say(result.status === 'cancelled' ? 'Export canceled.'
				: result.status === 'download-started' ? 'Backup download started.' : 'Backup exported.');
		} catch (e) {
			await say(e instanceof Error ? `Export failed — ${e.message}` : 'Export failed.');
		} finally {
			busy = false;
		}
	}

	async function doExportCSV() {
		if (busy) return;
		busy = true;
		try {
			const result = await exportCSV();
			await say(result.status === 'cancelled' ? 'Export canceled.'
				: result.status === 'download-started' ? 'CSV download started.' : 'CSV exported.');
		} catch (e) {
			await say(e instanceof Error ? `Export failed — ${e.message}` : 'Export failed.');
		} finally {
			busy = false;
		}
	}

	function pick(m: RestoreMode) {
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
			await say(err instanceof Error ? err.message : 'Could not read that file.');
			return;
		}
		if (mode === 'merge') await merge(backup);
		else askReplace(backup, file.name);
	}
	async function merge(backup: BuffyBackup) {
		busy = true;
		try {
			const result = await restoreBackup(backup, 'merge');
			chosen = null;
			untouched = false;
			await say(mergedMessage(result));
			await refresh();
		} catch {
			chosen = null;
			await say('The merge failed. Nothing was changed.');
		} finally {
			busy = false;
		}
	}
	function askReplace(backup: BuffyBackup, name: string) {
		replaceMessage = '';
		backupDownloaded = false;
		exportFirst = !untouched; // a new install, or one that lost its storage: nothing to keep
		pending = { backup, name };
	}

	/** Restore one of the automatic backups. Onto an untouched log there is nothing to
	 *  merge with, and only a replace brings the settings back. */
	async function choose(file: AutoFile) {
		if (busy) return;
		busy = true;
		message = '';
		try {
			const backup = await openBackup(file);
			await looked?.catch(() => {}); // `untouched` below is not known until then
			if (untouched && !workout.active) askReplace(backup, autoFileInline(file, today.date));
			else chosen = { backup, file };
		} catch {
			// the day's file takes a new name as the log grows, and the Files app can delete any
			const left = await listBackups().catch(() => []);
			const gone = !left.some((f) => f.name === file.name);
			await say(gone ? 'That backup is no longer there. The list is up to date now.' : 'That backup could not be read. Nothing was changed.');
		} finally {
			busy = false;
		}
	}
	function replaceWithChosen() {
		if (!chosen) return;
		const { backup, file } = chosen;
		chosen = null;
		askReplace($state.snapshot(backup) as BuffyBackup, autoFileInline(file, today.date));
	}
	async function confirmReplace() {
		if (!pending || busy) return;
		busy = true;
		replaceMessage = '';
		try {
			const result = await replaceBackup($state.snapshot(pending.backup), exportFirst && !backupDownloaded);
			if (result.status === 'cancelled') {
				// the copy is written before the share sheet opens: closing that sheet does not
				// undo it, and asking again would only write one more
				backupDownloaded = true;
				replaceMessage = 'Nothing was replaced yet. A copy of your current data is in Files, in the Buffy folder.';
				return;
			}
			if (result.status === 'failed') {
				if (exportFirst) backupDownloaded = true; // it is still saved: a retry need not
				replaceMessage = 'The restore failed. Nothing was replaced.';
				return;
			}
			if (result.status === 'download-started') {
				backupDownloaded = true;
				replaceMessage = 'Save the downloaded backup before replacing your data.';
				return;
			}
			const switchesOff = isNative && switchesLeftOff(pending.backup.settings, settings.current);
			pending = null;
			untouched = false;
			await say(replacedMessage(result.result, switchesOff));
			await refresh();
		} catch (err) {
			replaceMessage = err instanceof Error ? err.message : 'The restore failed. Nothing was replaced.';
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
					{#if backups.status}
						<div class="txt-sm" data-backup-status style={backups.status.warn ? 'color:var(--warn)' : ''}>{backups.status.text}</div>
						<div class="txt-sm">Last exported {lastBackup ? relativeDayInline(lastBackup, today.date) : 'never'}</div>
					{:else}
						<div class="txt-sm">Export a copy to keep it safe</div>
					{/if}
				</div>
			</div>

			{#if message}
				<div bind:this={messageEl} class="card card-pad" role="status" tabindex="-1" style="background:var(--surface-2);border-color:transparent;outline:none">
					<span class="txt-sm" style="color:var(--ink)">{message}</span>
				</div>
			{/if}

			{#if backups.files?.length}
				<div>
					<div class="h-sec" style="margin-bottom:8px">Automatic backups</div>
					<div class="card">
						{#each backups.files as file, i (file.name)}
							{#if i > 0}<div class="divider"></div>{/if}
							<div class="row" style="justify-content:space-between">
								<div style="font-weight:500;min-width:0">{autoFileLabel(file, today.date)}</div>
								<Button size="medium" variant="bordered" onclick={() => choose(file)} disabled={busy} label="Restore {autoFileInline(file, today.date)}">Restore</Button>
							</div>
						{/each}
					</div>
					<p class="txt-sm" style="margin:8px 4px 0">Made after every change, one a day for a week. They are in Files, in the Buffy folder.</p>
				</div>
			{/if}

			<div>
				<div class="h-sec" style="margin-bottom:8px">Export</div>
				<div class="card">
					<div class="row" style="justify-content:space-between">
						<div style="display:flex;align-items:center;gap:11px;flex:1;min-width:0">
							<Icon name="doc" size={19} color="var(--ink-2)" />
							<div style="min-width:0"><div style="font-weight:500">Full backup · JSON</div><div class="txt-sm">everything — templates, workouts, body weight, settings</div></div>
						</div>
						<Button size="medium" variant="dark" onclick={doExportJSON} disabled={busy}><Icon name="download" size={16} color="#fff" />Export</Button>
					</div>
					<div class="divider"></div>
					<div class="row" style="justify-content:space-between">
						<div style="display:flex;align-items:center;gap:11px;flex:1;min-width:0">
							<Icon name="chart" size={19} color="var(--ink-2)" />
							<div style="min-width:0"><div style="font-weight:500">Workouts · CSV</div><div class="txt-sm">one row per logged set · for spreadsheets</div></div>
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
					<!-- side by side while both fit, one above the other at the largest text -->
					<div style="display:flex;flex-wrap:wrap;gap:9px">
						<Button size="medium" variant="bordered" style="flex:1 1 40%" onclick={() => pick('merge')} disabled={busy}><Icon name="swap" size={16} />Merge</Button>
						<Button size="medium" variant="bordered" style="flex:1 1 40%;border-color:var(--warn);color:var(--warn)" onclick={() => pick('replace')} disabled={busy || workout.active}><Icon name="upload" size={16} color="var(--warn)" />Replace</Button>
					</div>
				</div>
				<div class="txt-sm" style="display:flex;gap:7px;align-items:flex-start;padding-inline:2px">
					<Icon name="alert" size={14} color="var(--ink-3)" style="margin-top:1px;flex:0 0 auto" />
					<span><b style="color:var(--ink)">Merge</b> adds what is missing, except workouts and templates you deleted, and keeps the newer copy of the rest. <b style="color:var(--ink)">Replace</b> wipes current data first — it asks you to confirm.</span>
				</div>
				{#if workout.active}
					<p class="txt-sm" style="margin:8px 2px 0">To use Replace, finish or discard your workout first. Its sets are not in a backup yet.</p>
				{/if}
			</div>

			<div class="card card-pad" style="background:var(--surface-2);border-color:transparent;display:flex;gap:10px">
				<Icon name="alert" size={18} color="var(--ink-3)" style="flex:0 0 auto" />
				<!-- browsers and PWAs mean nothing to someone using the iPhone app -->
				{#if isNative}
					<div class="txt-sm" style="color:var(--ink-2)">Buffy keeps your data on this device. Deleting the app <b style="color:var(--ink)">erases it</b>, the automatic backups included — export a backup regularly to stay safe.</div>
				{:else}
					<div class="txt-sm" style="color:var(--ink-2)">Buffy keeps everything in your browser (IndexedDB). Clearing site data or uninstalling the PWA <b style="color:var(--ink)">erases it</b> — export regularly to stay safe.</div>
				{/if}
			</div>
		</div>
	</div>

	{#if chosen}
		<button class="sheet-backdrop" aria-label="Cancel" onclick={closeChosen} disabled={busy} out:backdropOut></button>
		<div
			class="sheet"
			style={SHEET_FITS}
			role="dialog"
			aria-modal="true"
			aria-labelledby="restore-title"
			tabindex="-1"
			use:dialogFocus={closeChosen}
			use:sheetDrag={closeChosen}
			out:sheetOut
		>
			<div class="sheet-grip" aria-hidden="true"></div>
			<div class="h-card" id="restore-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Restore {autoFileInline(chosen.file, today.date)}?</div>
			<div class="txt" style="margin-bottom:16px">
				<b style="color:var(--ink)">Merge</b> adds what is missing here, except workouts and templates you deleted, and keeps the newer copy of the rest.
				<b style="color:var(--ink)">Replace</b> wipes what is here first, and brings back your settings too, except iCloud sync and Apple Health.
				{#if workout.active}Replace needs your workout finished or discarded first.{/if}
			</div>
			<div style="display:flex;flex-direction:column;gap:10px">
				<Button full onclick={() => chosen && merge($state.snapshot(chosen.backup) as BuffyBackup)} disabled={busy}>{busy ? 'Working…' : 'Merge'}</Button>
				<Button full variant="bordered" style="border-color:var(--warn);color:var(--warn)" onclick={replaceWithChosen} disabled={busy || workout.active}>Replace…</Button>
				<Button full variant="bordered" onclick={closeChosen} disabled={busy}>Cancel</Button>
			</div>
		</div>
	{/if}

	{#if pending}
		<button class="sheet-backdrop" aria-label="Cancel" onclick={closeReplace} disabled={busy} out:backdropOut></button>
		<div
			class="sheet"
			style={SHEET_FITS}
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
				This wipes your current <b style="color:var(--ink)">{countOf(counts.sessions, 'workout')}</b> and
				<b style="color:var(--ink)">{countOf(counts.templates, 'template')}</b>{#if pending.backup.bodyweights}{' '}and your
					<b style="color:var(--ink)">body-weight log</b>{/if}, then loads
				<b style="color:var(--ink);overflow-wrap:anywhere">{pending.name}</b>.
			</div>
			<!-- Honest about SCOPE. The wipe is local: a replace removes the rows outright
			     rather than tombstoning them, so with iCloud sync on the next pull sees
			     every wiped id as "missing locally" and writes it back. We deliberately do
			     NOT propagate the wipe as deletes to other devices — restoring a backup is
			     a device-local repair, not a command to erase the user's other phones — so
			     the sheet says so instead of pretending otherwise. -->
			<div class="txt" style="margin-bottom:14px">
				{#if settings.current.cloudSyncEnabled}
					<b style="color:var(--warn)">iCloud sync is on.</b> This only replaces the data on
					<b style="color:var(--ink)">this device</b> — a later sync can pull the wiped workouts and templates
					back from your other devices. Turn iCloud sync off in Settings first if you want the replace to stick.
				{:else}
					This only replaces the data on <b style="color:var(--ink)">this device</b>, and it can't be undone.
				{/if}
				{#if isNative && !untouched}{' '}Today's automatic backup is then made again from the restored data.{/if}
			</div>
			<label style="display:flex;align-items:center;gap:10px;padding:11px 12px;background:var(--surface-2);border-radius:12px;margin-bottom:16px;cursor:pointer">
				<span class="setcheck {exportFirst ? 'done' : ''}" style="flex:0 0 auto;width:22px;height:22px" aria-hidden="true">
					{#if exportFirst}<Icon name="check" size={13} sw={2.6} color="#fff" />{/if}
				</span>
				<input type="checkbox" bind:checked={exportFirst} class="sr-only" disabled={busy} />
				<span class="txt-sm" style="color:var(--ink)">Export a backup of current data first</span>
			</label>
			{#if replaceMessage}
				<div class="txt-sm" role="status" style="color:var(--warn);margin-bottom:14px">{replaceMessage}</div>
			{/if}
			<div style="display:flex;flex-wrap:wrap;gap:10px">
				<Button variant="bordered" style="flex:1 1 35%" onclick={closeReplace} disabled={busy}>Cancel</Button>
				<Button style="flex:1.3 1 45%;background:var(--warn);color:#fff" onclick={confirmReplace} disabled={busy}>{busy ? 'Working…' : backupDownloaded ? 'Replace now' : 'Replace'}</Button>
			</div>
		</div>
	{/if}
</div>
