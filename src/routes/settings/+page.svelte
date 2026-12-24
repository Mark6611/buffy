<script lang="ts">
	import { onMount } from 'svelte';
	import { backup } from '$lib/stores/backup.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { mmss, parsePadTime } from '$lib/format';
	import { selectAll } from '$lib/selectAll';
	import { isNative, requestHealthAuthorization, requestHealthReadAuthorization, cloudSyncIsAvailable } from '$lib/native';
	import { recovery } from '$lib/stores/recovery.svelte';
	import { whoop } from '$lib/stores/whoop.svelte';
	import { runCloudSync, LAST_CLOUD_SYNC_KEY } from '$lib/cloudSync';
	import { exportJSON } from '$lib/data';
	import { getRepository } from '$lib/db';
	import { DEFAULT_SETTINGS, isDemoSessionId } from '$lib/db/seed';
	import { isUsableStep, stepsInForce } from '$lib/weightStep';
	import type { ProgressionIncrements } from '$lib/types';
	import { relativeDay } from '$lib/format';
	import TopBar from '$lib/components/TopBar.svelte';
	import Button from '$lib/components/Button.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { loadKnownGyms } from '$lib/gymList';
	import { GYM_NAME_MAX, normalizeGym, sameGym, type KnownGym } from '$lib/gyms';
	import { workout } from '$lib/stores/workout.svelte';
	import { tick } from 'svelte';
	import { sheetOut, backdropOut, sheetDrag, dialogFocus } from '$lib/sheet';
	import { spotifyKind, spotifyLink } from '$lib/spotify';
	import { confirmSheet } from '$lib/stores/confirm.svelte';
	// ── Music: one Spotify link, opened by "Play on Spotify" on the workout screen.
	let spotifyError = $state('');
	let spotifyNote = $state(''); // read out by the status line: the change has no other voice
	let musicCard = $state<HTMLElement>();
	function saveSpotify(field: HTMLInputElement) {
		const typed = field.value.trim();
		if (!typed) {
			spotifyError = '';
			settings.save({ spotifyUrl: undefined });
			return;
		}
		const link = spotifyLink(typed);
		if (!link) {
			spotifyError = 'That isn’t a Spotify link. In Spotify, share the playlist and choose Copy link.';
			return;
		}
		spotifyError = '';
		spotifyNote = '';
		field.value = link; // the tidy form, even when it was already saved
		settings.save({ spotifyUrl: link });
	}
	function removeSpotify() {
		spotifyError = '';
		// Remove takes itself away: hand focus to the card first, or VoiceOver and Switch
		// Control are dropped at the top of the page. Not the field — that opens the keyboard.
		musicCard?.focus({ preventScroll: true });
		spotifyNote = 'Spotify link removed.';
		settings.save({ spotifyUrl: undefined });
	}
	let syncing = $state(false);
	let syncMessage = $state('');
	let lastSync = $state<string | null>(null);

	// ── Gyms: rename, merge or remove one. A gym is only a name on templates and
	// workouts ($lib/gyms), so each of these rewrites the records that carry it.
	let gyms = $state<KnownGym[]>([]);
	let gymEdit = $state<KnownGym | null>(null);
	let gymName = $state('');
	let gymBusy = $state(false);
	let gymError = $state('');
	async function refreshGyms() {
		try {
			gyms = await loadKnownGyms();
		} catch {
			/* the section simply stays as it was */
		}
	}
	let gymOpener: HTMLElement | null = null;
	function openGym(gym: KnownGym, e: MouseEvent) {
		gymOpener = e.currentTarget as HTMLElement;
		gymEdit = gym;
		gymName = gym.name;
		gymError = '';
	}
	/** Dismiss (Cancel, backdrop, drag, Escape) — refused while a rename is being written. */
	function dismissGym() {
		if (gymBusy) return;
		closeGym();
	}
	/** Close the sheet and hand focus back to the row that opened it (or its successor). */
	function closeGym() {
		gymEdit = null;
		const opener = gymOpener;
		gymOpener = null;
		void tick().then(() => { if (opener?.isConnected) opener.focus(); });
	}
	/** Another gym the typed name already belongs to — saving would merge into it. */
	const gymMergeTarget = $derived.by(() => {
		const editing = gymEdit;
		if (!editing) return null;
		for (const gym of gyms) {
			if (sameGym(gym.name, editing.name)) continue;
			if (sameGym(gym.name, gymName)) return gym;
		}
		return null;
	});
	function gymUse(gym: KnownGym): string {
		const parts: string[] = [];
		if (gym.sessions) parts.push(`${gym.sessions} ${gym.sessions === 1 ? 'workout' : 'workouts'}`);
		if (gym.templates) parts.push(`${gym.templates} ${gym.templates === 1 ? 'template' : 'templates'}`);
		return parts.join(' · ');
	}
	async function changeGym(to: string | undefined) {
		const editing = gymEdit;
		if (!editing || gymBusy) return;
		gymBusy = true;
		gymError = '';
		try {
			await getRepository().renameGym(editing.name, to);
			// a workout in progress still carries the old name and would save it back
			workout.relabelGym(editing.name, to);
			closeGym();
			await refreshGyms();
		} catch (e) {
			gymError = e instanceof Error ? e.message : 'Could not update this gym. Try again.';
		} finally {
			gymBusy = false;
		}
	}
	function saveGymName() {
		const next = normalizeGym(gymName);
		if (!next) {
			gymError = 'Give the gym a name, or remove it below.';
			return;
		}
		// merging takes the existing gym's spelling, not a second way of writing it
		void changeGym(gymMergeTarget ? gymMergeTarget.name : next);
	}
	async function removeGym() {
		const editing = gymEdit;
		if (!editing) return;
		const ok = await confirmSheet.ask({
			title: `Remove “${editing.name}”?`,
			message: `It comes off ${gymUse(editing)}. The workouts and templates stay; they just no longer name a gym.`,
			confirm: 'Remove gym',
			destructive: true
		});
		if (ok && gymEdit === editing) void changeGym(undefined);
	}

	onMount(() => {
		settings.load();
		void refreshGyms();
		lastSync = localStorage.getItem(LAST_CLOUD_SYNC_KEY);
		void countSampleSessions();
	});

	const s = $derived(settings.current);

	// ── Numbers that cannot be blank or zero. A blank Default rest was saved as 0 (a rest
	// that is over as it starts) and a step of 0 would never add any weight. The field goes
	// back to what is stored and a line under its card says why, until the next good entry.
	let restError = $state('');
	let stepError = $state('');
	function saveRest(field: HTMLInputElement) {
		const sec = parsePadTime(field.value);
		if (sec <= 0) {
			field.value = mmss(s.defaultRestSec);
			restError = 'Default rest has to be more than 00:00. It was not changed.';
			return;
		}
		restError = '';
		field.value = mmss(sec); // "90" → "01:30", also when that is what was stored already
		settings.save({ defaultRestSec: sec });
	}
	const steps = $derived(stepsInForce(s.increments, DEFAULT_SETTINGS.increments));
	const STEP_NAME: Record<keyof ProgressionIncrements, string> = {
		barbell: 'Barbell step',
		dumbbellPerSide: 'Dumbbell step',
		machinePin: 'Machine pin step'
	};
	function saveIncrement(key: keyof ProgressionIncrements, field: HTMLInputElement) {
		const n = parseFloat(field.value);
		if (!isUsableStep(n)) {
			field.value = String(steps[key]);
			stepError = `${STEP_NAME[key]} has to be more than 0 kg. It was not changed.`;
			return;
		}
		stepError = '';
		field.value = String(n);
		settings.save({ increments: { ...s.increments, [key]: n } });
	}

	async function toggleHealth() {
		const next = !s.writeToHealth;
		if (next) {
			const granted = await requestHealthAuthorization();
			if (!granted) return; // permission denied — leave the toggle off
		}
		settings.save({ writeToHealth: next });
	}

	function saveBirthYear(v: string) {
		const n = parseInt(v, 10);
		const y = new Date().getFullYear();
		settings.save({ birthYear: Number.isFinite(n) && n > 1900 && n <= y ? n : undefined });
	}
	function saveBodyWeight(v: string) {
		const n = parseFloat(v);
		settings.save({ bodyWeightKg: Number.isFinite(n) && n > 0 ? n : undefined });
	}
	function setSex(sex: 'male' | 'female') {
		// tapping the active chip clears it — profile stays fully optional
		settings.save({ sex: s.sex === sex ? undefined : sex });
	}

	function saveMaxHr(v: string) {
		const n = parseFloat(v);
		// blank (or nonsense) clears the override back to the estimate
		settings.save({ maxHr: Number.isFinite(n) && n > 0 ? n : undefined });
	}

	async function toggleRecovery() {
		const next = !s.readRecoveryFromHealth;
		if (next) {
			// iOS hides read-grant status — a completed sheet is the best signal we get.
			const ok = await requestHealthReadAuthorization();
			if (!ok) return;
		}
		await settings.save({ readRecoveryFromHealth: next });
		void recovery.refresh(true);
	}

	async function toggleCloudSync() {
		const next = !s.cloudSyncEnabled;
		if (next) {
			if (!(await cloudSyncIsAvailable())) {
				syncMessage =
					'iCloud isn’t available right now. Make sure you’re signed into iCloud in iOS Settings — if you are, this build may not have iCloud enabled yet.';
				return;
			}
			await settings.save({ cloudSyncEnabled: true });
			void syncNow(); // first sync right away
		} else {
			settings.save({ cloudSyncEnabled: false });
		}
	}

	async function syncNow() {
		if (syncing) return;
		syncing = true;
		syncMessage = '';
		const result = await runCloudSync();
		syncing = false;
		if (result.ok) {
			lastSync = localStorage.getItem(LAST_CLOUD_SYNC_KEY);
			syncMessage =
				result.pulled || result.pushed ? `Synced — ${result.pulled} pulled, ${result.pushed} pushed.` : 'Already up to date.';
		} else {
			syncMessage = result.reason ?? 'Sync failed.';
		}
	}

	const whoopTodayRow = $derived.by(() => {
		const t = whoop.today;
		if (!t) return null;
		const hasAny = typeof t.recoveryScore === 'number' || typeof t.dayStrain === 'number';
		return hasAny ? t : null;
	});

	// One export pipeline for the whole app ($lib/data): native-safe (an
	// <a download> click is a silent no-op inside a WebView) and produces the
	// envelope the importer on the Backup screen actually accepts.
	let exporting = $state(false);
	async function exportData() {
		if (exporting) return;
		exporting = true;
		try {
			const result = await exportJSON();
			dataMessage = result.status === 'cancelled' ? 'Export canceled.'
				: result.status === 'download-started' ? 'Backup download started.' : 'Backup exported.';
		} catch (error) {
			dataMessage = error instanceof Error ? `Export failed — ${error.message}` : 'Export failed.';
		} finally {
			exporting = false;
		}
	}

	// --- Sample data ---------------------------------------------------------
	// Early installs were seeded with 36 fabricated workouts (the seed no longer
	// writes them). They're welded into History and skew every stat, so offer a
	// one-tap purge — but ONLY for sessions whose id came from that generator, so a
	// real workout can never be caught by it. deleteSession tombstones, which means
	// the removal also propagates to the user's other devices and survives a
	// reinstall instead of being resurrected by the next iCloud pull.
	let sampleCount = $state(0);
	let confirmSample = $state(false);
	let purging = $state(false);
	let dataMessage = $state('');
	let sampleError = $state('');

	async function countSampleSessions() {
		try {
			sampleCount = (await getRepository().listSessions()).filter((s) => isDemoSessionId(s.id)).length;
		} catch {
			sampleCount = 0; // storage unavailable — just don't offer the action
		}
	}

	async function removeSampleData() {
		if (purging) return;
		purging = true;
		sampleError = '';
		try {
			const repo = getRepository();
			const ids = (await repo.listSessions()).filter((s) => isDemoSessionId(s.id)).map((s) => s.id);
			for (const id of ids) await repo.deleteSession(id);
			dataMessage = `Removed ${ids.length} sample ${ids.length === 1 ? 'workout' : 'workouts'}.`;
			await countSampleSessions();
			confirmSample = false;
		} catch (e) {
			// keep the sheet up so the failure is visible where the tap happened
			sampleError = e instanceof Error ? e.message : 'Could not remove the sample data.';
		} finally {
			purging = false;
		}
	}

	function closeSample() {
		if (purging) return;
		confirmSample = false;
	}
</script>

<div class="screen">
	<TopBar title="Settings" />
	<div class="screen-body">
		<div class="pad" style="display:flex;flex-direction:column;gap:18px;padding-bottom:28px">
			<div>
				<h2 class="h-sec" style="margin-bottom:8px">Units</h2>
				<div class="card">
					<div class="row" style="justify-content:space-between">
						<div style="font-weight:500">Weight</div>
						<span class="chip" style="font-size:calc(var(--dt-base)*12/17)">kg <span class="txt-sm" style="margin-left:4px">fixed</span></span>
					</div>
				</div>
			</div>

			<div>
				<h2 class="h-sec" style="margin-bottom:8px">Rest</h2>
				<div class="card">
					<div class="row" style="justify-content:space-between">
						<div><div style="font-weight:500">Default rest</div><div class="txt-sm">seeds the countdown</div></div>
						<input class="inp" type="text" inputmode="numeric" enterkeyhint="done" aria-label="Default rest, minutes and seconds" value={mmss(s.defaultRestSec)} onfocus={selectAll} onchange={(e) => saveRest(e.currentTarget)} />
					</div>
				</div>
				{#if restError}
					<div class="txt-sm" role="alert" style="color:var(--warn);margin-top:8px;padding-inline:4px">{restError}</div>
				{/if}
			</div>

			<div>
				<h2 class="h-sec" style="margin-bottom:8px">Auto-progression</h2>
				<div class="card">
					<div class="row" style="justify-content:space-between">
						<div><div style="font-weight:500">Enabled</div><div class="txt-sm">+1 step on hitting target reps</div></div>
						<button class="toggle {s.autoProgression ? 'on' : ''}" role="switch" aria-checked={s.autoProgression} aria-label="Enabled" onclick={() => settings.save({ autoProgression: !s.autoProgression })}><i></i></button>
					</div>
					<div class="divider"></div>
					<div class="row" style="justify-content:space-between">
						<div><div style="font-weight:500">Track RPE</div><div class="txt-sm">optional 6–10 effort column on sets</div></div>
						<button class="toggle {s.trackRpe ? 'on' : ''}" role="switch" aria-checked={s.trackRpe} aria-label="Track RPE" onclick={() => settings.save({ trackRpe: !s.trackRpe })}><i></i></button>
					</div>
					<div class="divider"></div>
					<div class="row" style="justify-content:space-between">
						<div style="font-weight:500">Barbell step</div>
						<input class="inp inp-kg" type="number" step="0.5" inputmode="decimal" enterkeyhint="done" aria-label="Barbell step in kilograms" value={steps.barbell} onfocus={selectAll} onchange={(e) => saveIncrement('barbell', e.currentTarget)} />
					</div>
					<div class="divider"></div>
					<div class="row" style="justify-content:space-between">
						<div style="font-weight:500">Dumbbell step <span class="txt-sm">per side</span></div>
						<input class="inp inp-kg" type="number" step="0.5" inputmode="decimal" enterkeyhint="done" aria-label="Dumbbell step per side in kilograms" value={steps.dumbbellPerSide} onfocus={selectAll} onchange={(e) => saveIncrement('dumbbellPerSide', e.currentTarget)} />
					</div>
					<div class="divider"></div>
					<div class="row" style="justify-content:space-between">
						<div style="font-weight:500">Machine pin step</div>
						<input class="inp inp-kg" type="number" step="1" inputmode="decimal" enterkeyhint="done" aria-label="Machine pin step in kilograms" value={steps.machinePin} onfocus={selectAll} onchange={(e) => saveIncrement('machinePin', e.currentTarget)} />
					</div>
				</div>
				{#if stepError}
					<div class="txt-sm" role="alert" style="color:var(--warn);margin-top:8px;padding-inline:4px">{stepError}</div>
				{/if}
				<div class="txt-sm" style="margin-top:8px;padding-inline:4px">These steps apply to every barbell, dumbbell and machine exercise. Cables and kettlebells keep their own.</div>
			</div>

			<div>
				<h2 class="h-sec" style="margin-bottom:8px">Alerts</h2>
				<div class="card">
					<div class="row" style="justify-content:space-between">
						<div><div style="font-weight:500">Haptic at rest end</div><div class="txt-sm">buzz when the timer hits zero</div></div>
						<button class="toggle {s.hapticAtRestEnd ? 'on' : ''}" role="switch" aria-checked={s.hapticAtRestEnd} aria-label="Haptic at rest end" onclick={() => settings.save({ hapticAtRestEnd: !s.hapticAtRestEnd })}><i></i></button>
					</div>
				</div>
				<!-- web only: in the app the buzz works, and "PWA" means nothing to its users.
				     data-web-only: scripts/gen-shots.mjs leaves it out of the App Store pictures -->
				{#if !isNative}
					<div class="card card-pad" data-web-only style="margin-top:8px;display:flex;gap:10px;background:var(--warn-tint);border-color:transparent">
						<Icon name="bolt" size={18} color="var(--warn)" />
						<div class="txt-sm" style="color:var(--ink-2)">
							<b style="color:var(--ink)">In the browser:</b> Safari can’t vibrate, so the buzz is in the iPhone app only. Here, watch for the on-screen “Rest over” cue — the in-app countdown is the source of truth.
						</div>
					</div>
				{/if}
			</div>

			<div>
				<h2 class="h-sec" style="margin-bottom:8px">Music</h2>
				<div class="card card-pad music-card" tabindex="-1" bind:this={musicCard}>
					<label for="spotify-link" style="display:block;font-weight:500">Spotify playlist</label>
					<div class="txt-sm" id="spotify-hint" style="margin-bottom:8px">In Spotify, share the playlist, choose Copy link and paste it here.</div>
					<input
						id="spotify-link"
						class="inp music-inp"
						type="url"
						inputmode="url"
						autocomplete="off"
						autocapitalize="off"
						spellcheck="false"
						enterkeyhint="done"
						placeholder="https://open.spotify.com/playlist/…"
						aria-describedby={spotifyError ? 'spotify-hint spotify-error' : 'spotify-hint'}
						aria-invalid={spotifyError ? 'true' : undefined}
						value={s.spotifyUrl ?? ''}
						onchange={(e) => saveSpotify(e.currentTarget)}
						onkeydown={(e) => {
							if (e.key === 'Enter') e.currentTarget.blur();
						}}
					/>
					{#if spotifyError}
						<div id="spotify-error" class="txt-sm" role="alert" style="color:var(--warn);margin-top:6px">{spotifyError}</div>
					{:else if s.spotifyUrl}
						<div class="music-set">
							<span class="txt-sm">The workout screen’s “Play on Spotify” opens this {spotifyKind(s.spotifyUrl)}.</span>
							<Button size="small" variant="plain" onclick={removeSpotify}>Remove</Button>
						</div>
					{/if}
					<span class="sr-only" role="status">{spotifyNote}</span>
				</div>
				<div class="txt-sm" style="margin-top:8px;padding-inline:4px">Buffy only opens the link. It doesn’t sign in to Spotify or see what you play — the music is yours to control from the Lock Screen or your headphones.</div>
			</div>

			{#if isNative}
				<div>
					<h2 class="h-sec" style="margin-bottom:8px">Profile</h2>
					<div class="card">
						<div class="row" style="justify-content:space-between">
							<div><div style="font-weight:500">Sex</div><div class="txt-sm">for the heart-rate calorie formula</div></div>
							<span role="group" aria-label="Sex" style="display:inline-flex;gap:6px">
								<button class="chip {s.sex === 'male' ? 'accent' : ''}" style="padding:5px 10px" aria-pressed={s.sex === 'male'} onclick={() => setSex('male')}>male</button>
								<button class="chip {s.sex === 'female' ? 'accent' : ''}" style="padding:5px 10px" aria-pressed={s.sex === 'female'} onclick={() => setSex('female')}>female</button>
							</span>
						</div>
						<div class="divider"></div>
						<div class="row" style="justify-content:space-between">
							<div style="font-weight:500">Birth year</div>
							<input
								class="inp inp-kg"
								type="number"
								aria-label="Birth year"
								placeholder="1995"
								value={s.birthYear ?? ''}
								onchange={(e) => {
									saveBirthYear(e.currentTarget.value);
									e.currentTarget.value = String(s.birthYear ?? '');
								}}
							/>
						</div>
						<div class="divider"></div>
						<div class="row" style="justify-content:space-between">
							<div><div style="font-weight:500">Body weight <span class="txt-sm">kg</span></div><div class="txt-sm">blank uses your latest Health entry</div></div>
							<input class="inp inp-kg" type="number" step="0.5" aria-label="Body weight in kilograms" placeholder="auto" value={s.bodyWeightKg ?? ''} onchange={(e) => saveBodyWeight(e.currentTarget.value)} />
						</div>
					</div>
					<div class="txt-sm" style="margin-top:8px;padding-inline:4px">Used only to estimate workout calories — stays on this device.</div>
				</div>

				<div>
					<h2 class="h-sec" style="margin-bottom:8px">Apple Health</h2>
					<div class="card">
						<div class="row" style="justify-content:space-between">
							<div><div style="font-weight:500">Write workouts to Health</div><div class="txt-sm">saves duration to Apple Health on finish</div></div>
							<button class="toggle {s.writeToHealth ? 'on' : ''}" role="switch" aria-checked={s.writeToHealth} aria-label="Write workouts to Health" onclick={toggleHealth}><i></i></button>
						</div>
						<div class="divider"></div>
						<div class="row" style="justify-content:space-between">
							<div>
								<div style="font-weight:500">Read recovery from Health</div>
								<div class="txt-sm">readiness &amp; workout intensity from HRV, resting HR, sleep and heart rate (e.g. from Whoop) — on strained days, auto-progression holds the bump</div>
							</div>
							<button class="toggle {s.readRecoveryFromHealth ? 'on' : ''}" role="switch" aria-checked={s.readRecoveryFromHealth} aria-label="Read recovery from Health" onclick={toggleRecovery}><i></i></button>
						</div>
						{#if s.readRecoveryFromHealth}
							<div class="divider"></div>
							<div class="row" style="justify-content:space-between">
								<div style="font-weight:500">Today's readiness</div>
								{#if recovery.current}
									<span style="display:inline-flex;align-items:center;gap:6px">
										<span class="txt-sm">via {recovery.source === 'whoop' ? 'Whoop' : 'Health'}</span>
										<span class="chip {recovery.current.band === 'fresh' ? 'accent' : recovery.current.band === 'strained' ? 'warn' : ''}" style="font-size:calc(var(--dt-base)*12/17);text-transform:capitalize">{recovery.current.band} · {recovery.current.score}</span>
									</span>
								{:else}
									<span class="txt-sm">no data yet — check Health → Sharing → Apps → Buffy, or wait for your wearable to sync</span>
								{/if}
							</div>
							<div class="divider"></div>
							<div class="row" style="justify-content:space-between">
								<div><div style="font-weight:500">Max heart rate</div><div class="txt-sm">for intensity zones — blank uses an estimate</div></div>
								<input class="inp inp-kg" type="number" step="1" aria-label="Max heart rate" placeholder="190" value={s.maxHr ?? ''} onchange={(e) => saveMaxHr(e.currentTarget.value)} />
							</div>
						{/if}
					</div>
				</div>

				<div>
					<h2 class="h-sec" style="margin-bottom:8px">Whoop</h2>
					<div class="card">
						<div class="row" style="justify-content:space-between">
							<div>
								<div style="font-weight:500">Connect Whoop</div>
								<div class="txt-sm">your real Recovery % and workout Strain, straight from Whoop</div>
							</div>
							{#if whoop.connected}
								<span class="chip accent" style="font-size:calc(var(--dt-base)*12/17)">Connected</span>
							{:else}
								<Button size="regular" variant="bordered" onclick={() => whoop.connect()} disabled={whoop.connecting}>
									{whoop.connecting ? 'Connecting…' : 'Connect'}
								</Button>
							{/if}
						</div>
						{#if whoop.connected}
							{#if whoopTodayRow}
								<div class="divider"></div>
								<div class="row" style="justify-content:space-between">
									<div style="font-weight:500">Today</div>
									<span class="txt-sm mono">
										{whoopTodayRow.recoveryScore != null ? `recovery ${whoopTodayRow.recoveryScore}` : 'recovery pending'}{whoopTodayRow.dayStrain != null ? ` · strain ${whoopTodayRow.dayStrain.toFixed(1)}` : ''}{whoopTodayRow.sleepPerformancePct != null ? ` · sleep ${whoopTodayRow.sleepPerformancePct}%` : ''}
									</span>
								</div>
							{/if}
							<div class="divider"></div>
							<button
								class="row"
								style="justify-content:space-between;width:100%;background:transparent;border:none;text-align:left"
								onclick={async () => {
									await whoop.disconnect();
									void recovery.refresh(true);
								}}
							>
								<div style="font-weight:500;color:var(--warn)">Disconnect</div>
							</button>
						{/if}
					</div>
					{#if whoop.unconfigured}
						<!-- this section is native-only: the person reading it uses the app and cannot
						     fix a server setting, so no env-var names or doc paths here -->
						<div class="txt-sm" style="margin-top:8px;padding-inline:4px;color:var(--ink-2)">
							Connecting Whoop isn’t available right now. Please try again later.
						</div>
					{:else if whoop.lastError}
						<div class="txt-sm" style="margin-top:8px;padding-inline:4px;color:var(--warn)">{whoop.lastError}</div>
					{/if}
				</div>

				<div>
					<h2 class="h-sec" style="margin-bottom:8px">iCloud Sync</h2>
					<div class="card">
						<div class="row" style="justify-content:space-between">
							<div><div style="font-weight:500">Sync with iCloud</div><div class="txt-sm">your data, mirrored to your other devices</div></div>
							<button class="toggle {s.cloudSyncEnabled ? 'on' : ''}" role="switch" aria-checked={s.cloudSyncEnabled} aria-label="Sync with iCloud" onclick={toggleCloudSync}><i></i></button>
						</div>
						{#if s.cloudSyncEnabled}
							<div class="divider"></div>
							<div class="row" style="justify-content:space-between">
								<div>
									<div style="font-weight:500">Last synced</div>
									<div class="txt-sm mono">{lastSync ? relativeDay(lastSync) : 'never'}</div>
								</div>
								<Button size="regular" variant="bordered" onclick={syncNow} disabled={syncing}>
									{syncing ? 'Syncing…' : 'Sync now'}
								</Button>
							</div>
						{/if}
					</div>
					{#if syncMessage}
						<div class="txt-sm" style="margin-top:8px;padding-inline:4px;color:var(--ink-2)">{syncMessage}</div>
					{/if}
				</div>
			{/if}

			{#if gyms.length}
				<div>
					<h2 class="h-sec" style="margin-bottom:8px">Gyms</h2>
					<div class="card">
						{#each gyms as gym, i (gym.name)}
							{#if i > 0}<div class="divider"></div>{/if}
							<button class="row gym-manage" type="button" style="justify-content:space-between;width:100%;text-align:left;gap:12px" onclick={(e) => openGym(gym, e)} aria-label={`${gym.name}, ${gymUse(gym)}. Rename or remove`}>
								<span style="min-width:0"><span style="display:block;font-weight:500;overflow-wrap:anywhere">{gym.name}</span><span class="txt-sm">{gymUse(gym)}</span></span>
								<Icon name="chevR" size={18} color="var(--ink-3)" />
							</button>
						{/each}
					</div>
					<p class="txt-sm" style="margin:8px 4px 0">Machine and cable exercises keep a separate history at each gym. Set a gym on a template, or from the workout screen.</p>
				</div>
			{/if}

			<div>
				<h2 class="h-sec" style="margin-bottom:8px">Data</h2>
				<div class="card">
					<div class="row" style="justify-content:space-between">
						<div><div style="font-weight:500">Storage</div><div class="txt-sm">local-first · on this device</div></div>
						<span class="chip" style="font-size:calc(var(--dt-base)*11/17)">IndexedDB</span>
					</div>
					<div class="divider"></div>
					<button class="row" style="justify-content:space-between;width:100%;background:transparent;border:none;text-align:left" onclick={exportData}>
						<div style="font-weight:500">Export data</div>
						<Icon name="share" size={18} color="var(--ink-3)" />
					</button>
					<div class="divider"></div>
					<!-- the only way in to RESTORE: a new or reinstalled install has no workouts,
					     and Trends only showed its Backup card from three sessions on -->
					<a class="row" href="/trends/backup" style="justify-content:space-between;width:100%;text-decoration:none;color:inherit">
						<div><div style="font-weight:500">Backup &amp; restore</div><div class="txt-sm" style={backup.status?.warn ? 'color:var(--warn)' : ''}>{backup.status?.text ?? 'export, or restore from a backup file'}</div></div>
						<Icon name="chevR" size={16} color="var(--ink-3)" />
					</a>
					{#if sampleCount > 0}
						<div class="divider"></div>
						<button
							class="row"
							style="justify-content:space-between;width:100%;background:transparent;border:none;text-align:left"
							onclick={() => (confirmSample = true)}
						>
							<div>
								<div style="font-weight:500;color:var(--warn)">Remove sample data</div>
								<div class="txt-sm">{sampleCount} demo {sampleCount === 1 ? 'workout' : 'workouts'} from the first launch</div>
							</div>
							<Icon name="trash" size={18} color="var(--warn)" />
						</button>
					{/if}
					<div class="divider"></div>
					<a class="row" href="/privacy" style="justify-content:space-between;width:100%;text-decoration:none;color:inherit">
						<div style="font-weight:500">Privacy Policy</div>
						<Icon name="chevR" size={16} color="var(--ink-3)" />
					</a>
				</div>
				{#if dataMessage}
					<div class="txt-sm" style="margin-top:8px;padding-inline:4px;color:var(--ink-2)">{dataMessage}</div>
				{/if}
			</div>
		</div>
	</div>

	{#if gymEdit}
		<button class="sheet-backdrop" aria-label="Cancel" onclick={dismissGym} disabled={gymBusy} out:backdropOut></button>
		<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="gym-edit-title" tabindex="-1" use:dialogFocus={dismissGym} use:sheetDrag={dismissGym} out:sheetOut>
			<div class="sheet-grip" aria-hidden="true"></div>
			<div class="h-card" id="gym-edit-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Edit gym</div>
			<div class="txt" style="margin-bottom:14px">Used by {gymUse(gymEdit)}. Renaming updates all of them.</div>
			<label for="gym-edit-name" class="txt-sm" style="display:block;margin-bottom:6px">Name</label>
			<input id="gym-edit-name" class="inp" type="text" maxlength={GYM_NAME_MAX} autocapitalize="words" autocomplete="off" enterkeyhint="done" style="width:100%;min-height:46px;padding:10px 12px;text-align:left;font-family:var(--font-ui);font-size:max(16px,var(--dt-base))" bind:value={gymName} onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveGymName(); } }} />
			{#if gymMergeTarget}
				<div class="txt-sm" role="status" style="margin-top:8px">You already have “{gymMergeTarget.name}”. Saving merges this gym into it.</div>
			{/if}
			{#if gymError}
				<div class="txt-sm" role="alert" style="margin-top:8px;color:var(--warn)">{gymError}</div>
			{/if}
			<div style="display:flex;gap:10px;margin-top:16px">
				<Button variant="bordered" style="flex:1" onclick={dismissGym} disabled={gymBusy}>Cancel</Button>
				<Button style="flex:1.3" onclick={saveGymName} disabled={gymBusy}>{gymBusy ? 'Saving…' : gymMergeTarget ? 'Merge' : 'Save'}</Button>
			</div>
			<Button variant="plain" full style="margin-top:10px;color:var(--warn)" onclick={removeGym} disabled={gymBusy}>Remove this gym</Button>
		</div>
	{/if}

	{#if confirmSample}
		<button class="sheet-backdrop" aria-label="Cancel" onclick={closeSample} disabled={purging} out:backdropOut></button>
		<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sample-title" tabindex="-1" use:dialogFocus={closeSample} use:sheetDrag={closeSample} out:sheetOut>
			<div class="sheet-grip" aria-hidden="true"></div>
			<span class="stat-ic" style="width:46px;height:46px;background:var(--warn-tint);margin-bottom:14px"><Icon name="trash" size={22} color="var(--warn)" /></span>
			<div class="h-card" id="sample-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Remove sample data?</div>
			<div class="txt" style="margin-bottom:16px">
				Deletes the <b style="color:var(--ink)">{sampleCount} demo {sampleCount === 1 ? 'workout' : 'workouts'}</b>
				Buffy generated on its first launch. Your own workouts, templates and exercises are untouched — only sessions
				created by that generator are matched.
			</div>
			<div style="display:flex;gap:10px">
				<Button variant="bordered" style="flex:1" onclick={closeSample} disabled={purging}>Cancel</Button>
				<Button style="flex:1.3;background:var(--warn);color:#fff" onclick={removeSampleData} disabled={purging}>
					{purging ? 'Removing…' : 'Remove'}
				</Button>
			</div>
			{#if sampleError}
				<div class="txt-sm" style="margin-top:10px;padding-inline:4px;color:var(--warn)">{sampleError}</div>
			{/if}
		</div>
	{/if}
</div>
