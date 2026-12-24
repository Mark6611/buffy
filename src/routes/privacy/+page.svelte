<script lang="ts">
	// Privacy policy — required by App Review 5.1.1 (a URL in App Store Connect AND
	// an in-app link) and 5.1.3 (health apps must name the specific health data).
	// Reachable at buffy-six.vercel.app/privacy and from Settings inside the app.
	import TopBar from '$lib/components/TopBar.svelte';

	// In the app it is always opened from Settings. As the public policy URL (App Store
	// Connect, App Review) it opens in a fresh tab, where history.back() goes nowhere.
	const canGoBack = history.length > 1;

	const updated = 'December 2026';
	const CONTACT = 'kornkranmarwin@gmail.com';
</script>

<svelte:head><title>Buffy — Privacy Policy</title></svelte:head>

<!-- A screen like any other: it used to be a bare article, which in the app (.app is
     the viewport and never scrolls) could not scroll and had no way back, and ran
     under the iPhone Duo's status column. -->
<div class="screen">
<TopBar title="Privacy" back={canGoBack} />
<div class="screen-body">
<article class="policy">
	<h1>Buffy — Privacy Policy</h1>
	<p class="muted">Last updated: {updated}</p>

	<p>
		Buffy is a personal strength-training tracker. It is built to be private by default: your
		data lives on your device, and — only if you turn it on — in your own iCloud account. The
		developer of Buffy cannot see your data.
	</p>

	<h2>What Buffy stores, and where</h2>
	<ul>
		<li>
			<strong>Your workouts</strong> (exercises, sets, reps, weights, durations, notes, dates)
			and app <strong>settings</strong> are stored on your device.
		</li>
		<li>
			<strong>iCloud sync (optional, off by default):</strong> if you enable it in Settings,
			your workouts are mirrored to your <em>private</em> iCloud (CloudKit) database so your own
			devices stay in sync. This uses your Apple ID; the developer has no access to it.
			<strong>Health data is deliberately excluded from iCloud sync</strong>: Buffy never sends
			it to iCloud.
		</li>
		<li>
			<strong>Your iPhone's own backup:</strong> if you back up your iPhone with iCloud Backup or
			to a computer, iOS copies what the apps on it keep, Buffy included: your log, Buffy's
			automatic backup files (one a day for about a week), the last few backups you exported, and the health measurements saved with them (heart-rate summaries,
			calories, WHOOP strain and body weight) and, if you connected it, your WHOOP sign-in. That backup is made by iOS, not by Buffy, and the
			developer cannot see it. You can leave Buffy out of it in your iPhone's iCloud Backup
			settings.
		</li>
	</ul>

	<h2>Health &amp; fitness data</h2>
	<p>With your explicit permission, Buffy reads and writes Apple Health data:</p>
	<ul>
		<li><strong>Reads:</strong> heart rate, heart-rate variability, resting heart rate, sleep, and body weight — used only to show your readiness, to hold back weight increases on strained days, to estimate a workout's intensity and calories, and to fill in your body-weight log.</li>
		<li><strong>Writes:</strong> your finished workouts (as Strength Training) and their estimated active energy, so they appear in Apple Health and count toward your Activity rings.</li>
	</ul>
	<p>
		If you connect <strong>WHOOP</strong>, Buffy reads your recovery, day strain, sleep, and
		per-workout data from WHOOP's official API to display them. The connection uses WHOOP's
		secure sign-in; access tokens are kept on your device, never on Buffy's server, and you can
		disconnect at any time in Settings. Buffy runs a small sign-in helper (on Vercel) that only relays WHOOP's
		sign-in — it stores none of your data.
	</p>
	<p>
		Buffy <strong>never</strong> uses your health or fitness data for advertising, marketing, or
		data mining, and never shares it with third parties for those purposes. Buffy keeps health
		data on your device and never sends it to iCloud itself. A copy can leave your device only
		in your iPhone's own backup, described above, in a backup file you export and choose
		where to save or share, or, for the workouts and calories you let Buffy write to Apple
		Health, through Apple Health's own iCloud sync.
	</p>

	<h2>Analytics &amp; tracking</h2>
	<p>Buffy contains no third-party analytics, advertising, or tracking SDKs. It does not collect a device identifier or profile you.</p>

	<h2>Your control &amp; data deletion</h2>
	<ul>
		<li>Delete any workout inside the app; deletions propagate to your other devices if sync is on. Copies stay in Buffy's automatic backup files until newer ones take their place, and in the last few backups you exported. You can delete all of them yourself in the Files app, in the Buffy folder.</li>
		<li>Export a full backup of your data, health measurements included, at any time from Settings.</li>
		<li>Disconnect WHOOP in Settings to revoke Buffy's access to your WHOOP data.</li>
		<li>Deleting the app removes all on-device data. Turning off Apple Health permissions (iOS Settings → Privacy &amp; Security → Health) revokes Buffy's access immediately.</li>
	</ul>

	<h2>Children</h2>
	<p>Buffy is not directed at children and does not knowingly collect data from children.</p>

	<h2>Contact</h2>
	<p>Questions about this policy or your data: <a href="mailto:{CONTACT}">{CONTACT}</a></p>
</article>
</div>
</div>

<style>
	.policy {
		max-width: 680px;
		margin: 0 auto;
		padding: 8px 20px 56px;
		font-family: var(--font-ui, system-ui, sans-serif);
		color: var(--ink, #1a1a1a);
		line-height: 1.55;
	}
	.policy h1 { font-size:calc(var(--dt-base)*24/17); margin: 0 0 4px; }
	.policy h2 { font-size:calc(var(--dt-base)*16/17); margin: 26px 0 8px; }
	.policy p, .policy li { font-size:calc(var(--dt-base)*14.5/17); }
	.policy ul { padding-left: 20px; }
	.policy li { margin-bottom: 6px; }
	.muted { color: var(--ink-3, #888); font-size:calc(var(--dt-base)*13/17); margin-bottom: 20px; }
</style>
