// Thin native bridge. On iOS (Capacitor) these use native plugins; on the web they
// fall back gracefully (or no-op), so the same code runs in the PWA and the app.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { parseHingeState, type HingeState } from './hinge';

export const isNative = Capacitor.isNativePlatform();

/** Haptic feedback — native impact on iOS/Android; Web Vibration fallback (no-op on iOS Safari). */
export async function haptic(style: 'light' | 'medium' | 'heavy' = 'medium'): Promise<void> {
	try {
		if (isNative) {
			const { Haptics, ImpactStyle } = await import('@capacitor/haptics');
			const map = { light: ImpactStyle.Light, medium: ImpactStyle.Medium, heavy: ImpactStyle.Heavy };
			await Haptics.impact({ style: map[style] });
		} else if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
			navigator.vibrate(style === 'heavy' ? 60 : style === 'medium' ? 35 : 15);
		}
	} catch {
		/* haptics are best-effort */
	}
}

/** Ask the OS to keep our IndexedDB from being evicted (iOS 17+, modern browsers). */
export async function ensurePersistentStorage(): Promise<void> {
	try {
		if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
			if (!(await navigator.storage.persisted())) await navigator.storage.persist();
		}
	} catch {
		/* best-effort */
	}
}

/** Native status-bar styling (no-op on web). */
export async function setupNativeChrome(): Promise<void> {
	if (!isNative) return;
	try {
		const { StatusBar, Style } = await import('@capacitor/status-bar');
		// Capacitor names the style after the BACKGROUND it suits, not the text colour:
		// Style.Light = dark glyphs for light backgrounds. Style.Dark rendered the clock,
		// Wi-Fi and battery white on Buffy's #faf8f4 paper — invisible on every screen.
		await StatusBar.setStyle({ style: Style.Light });
	} catch {
		/* plugin may be absent */
	}
}

export type TextFileSaveResult = { status: 'shared' | 'download-started' | 'cancelled' };

export interface SaveTextFileOptions {
	/**
	 * Where the native copy lives. 'durable' (default) is the app's Documents folder:
	 * visible in Files, included in device backups, and still there if the share sheet
	 * is cancelled — what a pre-restore safety backup needs. 'temporary' is the cache,
	 * for a file that only exists to be handed to the share sheet (a CSV export).
	 */
	keep?: 'durable' | 'temporary';
	/**
	 * With 'durable': after writing, keep only the newest `keepCount` files whose name
	 * starts with this prefix and delete the older ones. Without it nothing is ever
	 * removed — and every export, cancelled ones included, would leave another full
	 * copy of the user's data in Files for good.
	 */
	prunePrefix?: string;
	keepCount?: number;
}

/** Newest first: by modification time, then by name (the names carry a timestamp). */
export function filesToPrune(
	files: { name: string; type?: string; mtime?: number }[],
	prefix: string,
	keepCount: number,
	justWritten: string
): string[] {
	const mine = files.filter((f) => f.type !== 'directory' && f.name.startsWith(prefix));
	mine.sort((x, y) => (y.mtime ?? 0) - (x.mtime ?? 0) || (x.name < y.name ? 1 : x.name > y.name ? -1 : 0));
	// the file just written is always kept, whatever the clock or the listing says
	const ordered = [...mine.filter((f) => f.name === justWritten), ...mine.filter((f) => f.name !== justWritten)];
	return ordered.slice(Math.max(1, keepCount)).map((f) => f.name);
}

/**
 * Save a text file. On native (iOS) we keep a copy in Files and open the share sheet
 * (Save to Files, AirDrop, Mail…); on the web we trigger a normal download. The
 * `<a download>` trick is a no-op inside a WebView, which is why this has to branch.
 */
export async function saveTextFile(
	filename: string,
	content: string,
	mimeType: string,
	options: SaveTextFileOptions = {}
): Promise<TextFileSaveResult> {
	if (isNative) {
		const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
		const { Share } = await import('@capacitor/share');
		const durable = options.keep !== 'temporary';
		const { uri } = await Filesystem.writeFile({
			path: filename,
			data: content,
			// Documents survives cache eviction and remains available in Files even if
			// sharing is canceled. In particular, a pre-restore backup must be durable.
			directory: durable ? Directory.Documents : Directory.Cache,
			encoding: Encoding.UTF8
		});
		if (durable && options.prunePrefix) {
			// Best-effort housekeeping: a failure here must never fail the export itself.
			try {
				const { files } = await Filesystem.readdir({ path: '', directory: Directory.Documents });
				for (const name of filesToPrune(files, options.prunePrefix, options.keepCount ?? 5, filename)) {
					await Filesystem.deleteFile({ path: name, directory: Directory.Documents });
				}
			} catch {
				/* older copies stay; the new one is written */
			}
		}
		try {
			await Share.share({ title: filename, files: [uri], dialogTitle: 'Save or share your Buffy backup' });
		} catch (error) {
			// Capacitor Share's iOS/Android implementations reject cancellation with
			// this exact message. A successful share may have an EMPTY activityType,
			// so do not infer cancellation from the resolved result.
			if (typeof error === 'object' && error !== null && 'message' in error && error.message === 'Share canceled') {
				return { status: 'cancelled' };
			}
			throw error;
		}
		return { status: 'shared' };
	}
	// Web: blob + anchor download.
	const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	a.click();
	URL.revokeObjectURL(url);
	return { status: 'download-started' };
}

// ─────────────────────────────────────────────────────────── rest-end alert
// A single scheduled local notification so the rest-over cue reaches you even
// when the app is backgrounded or the phone is locked (the in-app haptic only
// fires in the foreground). Fixed id → scheduling replaces, cancel removes.
const REST_NOTIF_ID = 1001;

/** Ask for notification permission (native only; called once at launch). */
export async function requestNotificationPermission(): Promise<void> {
	if (!isNative) return;
	try {
		const { LocalNotifications } = await import('@capacitor/local-notifications');
		const perm = await LocalNotifications.checkPermissions();
		if (perm.display !== 'granted') await LocalNotifications.requestPermissions();
	} catch {
		/* best-effort */
	}
}

/** Schedule the rest-over alert for `atMs` (native only). */
export async function scheduleRestEndAlert(atMs: number, label?: string): Promise<void> {
	if (!isNative) return;
	try {
		const { LocalNotifications } = await import('@capacitor/local-notifications');
		await LocalNotifications.cancel({ notifications: [{ id: REST_NOTIF_ID }] });
		if (atMs <= Date.now() + 750) return; // already over / too soon to matter
		await LocalNotifications.schedule({
			notifications: [
				{
					id: REST_NOTIF_ID,
					title: 'Rest complete',
					body: label ? `${label} — time for your next set` : 'Time for your next set',
					schedule: { at: new Date(atMs), allowWhileIdle: true },
					sound: 'default'
				}
			]
		});
	} catch {
		/* best-effort */
	}
}

/** Cancel any pending rest-over alert. */
export async function cancelRestEndAlert(): Promise<void> {
	if (!isNative) return;
	try {
		const { LocalNotifications } = await import('@capacitor/local-notifications');
		await LocalNotifications.cancel({ notifications: [{ id: REST_NOTIF_ID }] });
	} catch {
		/* best-effort */
	}
}

// ─────────────────────────────────────────────────────────── keep-awake
// Web Wake Lock API — works inside the iOS WebView (16.4+) and the PWA, so the
// screen stays on mid-workout without a native plugin. The OS drops the lock
// when the page hides, so it must be re-acquired on return to the foreground.
let wakeLock: { release: () => Promise<void> } | null = null;
let wantWake = false;
let wakeReq: Promise<{ release: () => Promise<void> } | null> | null = null; // single-flight guard

/** Keep the screen on (call when a workout becomes active). */
export async function keepAwake(): Promise<void> {
	wantWake = true;
	try {
		const nav = navigator as unknown as { wakeLock?: { request: (t: string) => Promise<typeof wakeLock> } };
		// single-flight: a second call while a request is in flight must not fire another
		// (the first sentinel would be orphaned, held forever)
		if (nav.wakeLock && document.visibilityState === 'visible' && !wakeLock && !wakeReq) {
			wakeReq = nav.wakeLock.request('screen');
			const sentinel = await wakeReq;
			wakeReq = null;
			// allowSleep() may have run while the request was in flight (workout ended).
			// Don't leak the just-acquired lock — release it and stay released.
			if (!wantWake) {
				try {
					await sentinel?.release();
				} catch {
					/* ignore */
				}
				wakeLock = null;
			} else {
				wakeLock = sentinel;
			}
		}
	} catch {
		wakeReq = null;
		/* unavailable / denied */
	}
}

/** Let the screen sleep again (call when the workout ends). */
export async function allowSleep(): Promise<void> {
	wantWake = false;
	try {
		await wakeLock?.release();
	} catch {
		/* ignore */
	}
	wakeLock = null;
}

/** Re-acquire the wake lock after returning to the foreground. */
export async function reacquireWakeLock(): Promise<void> {
	wakeLock = null; // the OS already released it on hide
	if (wantWake) await keepAwake();
}

// ─────────────────────────────────────────────────────────── splash
/** Hide the native splash once the app has painted (kills the cold-launch black gap). */
export async function hideSplash(): Promise<void> {
	if (!isNative) return;
	try {
		const { SplashScreen } = await import('@capacitor/splash-screen');
		await SplashScreen.hide({ fadeOutDuration: 200 });
	} catch {
		/* plugin may be absent */
	}
}

// ───────────────────────────────────────── Live Activity (Dynamic Island)
// Bridges to the native RestActivityPlugin (ActivityKit). The countdown is
// driven by SwiftUI's Text(timerInterval:) — we just hand it the end time, so
// no per-second IPC is needed.
interface PendingRestAdjustment {
	present: boolean;
	endTimeMs?: number;
	skipped?: boolean;
}
interface RestActivityBridge {
	start(opts: { startTime: number; endTime: number; label: string }): Promise<void>;
	end(): Promise<void>;
	readPendingAdjustment(): Promise<PendingRestAdjustment>;
}
const RestActivity = registerPlugin<RestActivityBridge>('RestActivity');

/** Show the rest countdown on the Lock Screen + Dynamic Island (native only). */
export async function startRestLiveActivity(startMs: number, endMs: number, label: string): Promise<void> {
	if (!isNative) return;
	try {
		await RestActivity.start({ startTime: startMs, endTime: endMs, label: label || 'Rest' });
	} catch {
		/* best-effort */
	}
}

/** End the rest Live Activity. */
export async function endRestLiveActivity(): Promise<void> {
	if (!isNative) return;
	try {
		await RestActivity.end();
	} catch {
		/* best-effort */
	}
}

/**
 * Consume a pending +30s / skip event left by a Live Activity button tap while
 * the app was backgrounded (iOS 17+ interactive Live Activity). Returns null
 * if there's nothing to reconcile.
 */
export async function readPendingRestAdjustment(): Promise<{ endTimeMs: number; skipped: boolean } | null> {
	if (!isNative) return null;
	try {
		const res = await RestActivity.readPendingAdjustment();
		if (!res.present || res.endTimeMs == null) return null;
		return { endTimeMs: res.endTimeMs, skipped: !!res.skipped };
	} catch {
		return null;
	}
}

// ───────────────────────────────────────────────── automatic backup
/**
 * Write an automatic backup to the app's Documents (native only). Documents is
 * included in the device's iCloud backup and — with UIFileSharingEnabled — is
 * visible in the Files app, so data survives device loss/restore. No entitlement.
 */
// ───────────────────────────────────────────────────────── home-screen widget
interface WidgetDataBridge {
	write(snapshot: {
		streakDays: number;
		volumeThisWeekKg: number;
		sessionsThisWeek: number;
		nextOrLastTitle: string;
		isNext: boolean;
	}): Promise<void>;
}
const WidgetData = registerPlugin<WidgetDataBridge>('WidgetData');

/** Push a fresh summary to the home-screen widget (native only). */
export async function writeWidgetSnapshot(snapshot: {
	streakDays: number;
	volumeThisWeekKg: number;
	sessionsThisWeek: number;
	nextOrLastTitle: string;
	isNext: boolean;
}): Promise<void> {
	if (!isNative) return;
	try {
		await WidgetData.write(snapshot);
	} catch {
		/* best-effort */
	}
}

// ─────────────────────────────────────────────────────────────── Apple Health
interface HealthBridge {
	readBodyWeight(): Promise<{ kg?: number }>;
	isAvailable(): Promise<{ available: boolean }>;
	requestAuthorization(): Promise<{ granted: boolean }>;
	writeWorkout(opts: { startTime: number; endTime: number; kcal?: number }): Promise<void>;
	requestReadAuthorization(): Promise<{ granted: boolean }>;
	readRecoverySignals(): Promise<RecoverySignals>;
	readHeartRateSamples(opts: { startTime: number; endTime: number }): Promise<{ samplesJson: string }>;
}
const Health = registerPlugin<HealthBridge>('Health');

/** The recovery signals a wearable wrote into Health — every key optional;
 *  shape matches $lib/readiness's ReadinessInput on purpose. */
export interface RecoverySignals {
	hrvMs?: number;
	hrvBaselineMs?: number;
	restingHr?: number;
	restingHrBaseline?: number;
	sleepHours?: number;
}

/** Prompt the standard iOS Health permission sheet (native only). */
export async function requestHealthAuthorization(): Promise<boolean> {
	if (!isNative) return false;
	try {
		const { available } = await Health.isAvailable();
		if (!available) return false;
		const { granted } = await Health.requestAuthorization();
		return granted;
	} catch {
		return false;
	}
}

/** Write a finished workout to Apple Health as strength training (native only).
 *  `kcal` (when known) becomes the workout's active energy — closes the Move ring. */
export async function writeHealthWorkout(startMs: number, endMs: number, kcal?: number): Promise<void> {
	if (!isNative) return;
	try {
		await Health.writeWorkout({ startTime: startMs, endTime: endMs, kcal });
	} catch {
		/* best-effort — permission may have been denied */
	}
}

/** Prompt the Health READ permission sheet (HRV / resting HR / heart rate / sleep).
 *  iOS hides read-grant status by design: true only means the flow completed —
 *  denied types just return no data later. */
export async function requestHealthReadAuthorization(): Promise<boolean> {
	if (!isNative) return false;
	try {
		const { available } = await Health.isAvailable();
		if (!available) return false;
		const { granted } = await Health.requestReadAuthorization();
		return granted;
	} catch {
		return false;
	}
}

/** Today's recovery signals vs their baselines. {} when nothing is available. */
export async function readRecoverySignals(): Promise<RecoverySignals> {
	if (!isNative) return {};
	try {
		return await Health.readRecoverySignals();
	} catch {
		return {};
	}
}

/** Heart-rate samples inside a workout window (native only, [] elsewhere/on error). */
export async function readWorkoutHeartRate(
	startMs: number,
	endMs: number
): Promise<{ bpm: number; atMs: number }[]> {
	if (!isNative) return [];
	try {
		const { samplesJson } = await Health.readHeartRateSamples({ startTime: startMs, endTime: endMs });
		return JSON.parse(samplesJson);
	} catch {
		return [];
	}
}

export async function writeAutoBackup(content: string): Promise<boolean> {
	if (!isNative) return false;
	try {
		const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
		await Filesystem.writeFile({
			path: 'buffy-auto-backup.json',
			data: content,
			directory: Directory.Documents,
			encoding: Encoding.UTF8
		});
		return true;
	} catch {
		return false;
	}
}

// ───────────────────────────────────────────────────────────── iCloud sync
// CloudKit private-database mirror (native only — no web equivalent; there's
// no separate login, it rides the device's signed-in iCloud account).
export interface CloudRecord {
	id: string;
	updatedAt: string;
	json: string;
}
interface CloudSyncBridge {
	isAvailable(): Promise<{ available: boolean }>;
	pull(opts: { type: string }): Promise<{ recordsJson: string }>;
	push(opts: { type: string; recordsJson: string }): Promise<void>;
}
const CloudSync = registerPlugin<CloudSyncBridge>('CloudSync');

/** Is iCloud available (device signed in, capability enabled)? False on web. */
export async function cloudSyncIsAvailable(): Promise<boolean> {
	if (!isNative) return false;
	try {
		return (await CloudSync.isAvailable()).available;
	} catch {
		return false;
	}
}

/** Latest body weight in Health (any source), kg — or null. */
export async function readLatestBodyWeightKg(): Promise<number | null> {
	if (!isNative) return null;
	try {
		const { kg } = await Health.readBodyWeight();
		return typeof kg === 'number' && kg > 0 ? kg : null;
	} catch {
		return null;
	}
}

/** Fetch every CloudKit record of `type` from the private database.
 *  THROWS on failure — deliberately. A swallowed error here would be
 *  indistinguishable from a genuinely empty cloud, and the sync pass would
 *  respond to "empty" by force-pushing the entire local set over whatever
 *  newer data the failure was hiding. The caller aborts the type instead. */
export async function cloudSyncPull(type: string): Promise<CloudRecord[]> {
	if (!isNative) return [];
	const { recordsJson } = await CloudSync.pull({ type });
	return JSON.parse(recordsJson) as CloudRecord[];
}

/** Upsert records of `type` to CloudKit — overwrites the server copy (the merge
 *  decision already happened on the JS side before this is called). Throws on failure. */
export async function cloudSyncPush(type: string, records: CloudRecord[]): Promise<void> {
	if (!isNative || records.length === 0) return;
	await CloudSync.push({ type, recordsJson: JSON.stringify(records) });
}

// ─────────────────────────────────────────────────────── OAuth / external HTTP
/** Fires `handler` whenever the app is opened via its buffy:// URL scheme
 *  (registered in Info.plist) — e.g. the Whoop OAuth callback relay. */
export function onAppUrlOpen(handler: (url: string) => void): void {
	if (!isNative) return;
	void import('@capacitor/app').then(({ App }) => {
		void App.addListener('appUrlOpen', ({ url }) => handler(url));
	});
}

/** Open an auth page in the in-app browser sheet (SFSafariViewController). */
export async function openAuthBrowser(url: string): Promise<void> {
	if (!isNative) return;
	const { Browser } = await import('@capacitor/browser');
	await Browser.open({ url });
}

/** Dismiss the in-app browser (call after the deep-link callback lands). */
export async function closeAuthBrowser(): Promise<void> {
	if (!isNative) return;
	try {
		const { Browser } = await import('@capacitor/browser');
		await Browser.close();
	} catch {
		/* already closed */
	}
}

/** GET a cross-origin API via the native HTTP layer — the WebView's fetch is
 *  CORS-bound and third-party APIs (Whoop) don't serve CORS headers. */
export async function nativeHttpGet(
	url: string,
	headers: Record<string, string>
): Promise<{ status: number; data: unknown }> {
	const { CapacitorHttp } = await import('@capacitor/core');
	const r = await CapacitorHttp.get({ url, headers });
	return { status: r.status, data: r.data };
}

// ───────────────────────────────────────────────────────── iPhone Duo hinge
// Native side: ios/App/App/HingePlugin.swift. Why the layout needs it: src/lib/hinge.ts.
interface HingeBridge {
	getState(): Promise<{ state: string }>;
	addListener(event: 'change', cb: (e: { state: string }) => void): Promise<PluginListenerHandle>;
}
const Hinge = registerPlugin<HingeBridge>('Hinge');

/** Follow the iPhone Duo's hinge. Web, and devices without a hinge, never call back
 *  with anything but 'none' — and on the web not at all. */
export async function watchHinge(onChange: (state: HingeState) => void): Promise<void> {
	if (!isNative) return;
	try {
		// Subscribe first, then read the current state — and drop that read if a change
		// event has already landed while it was in flight, or a stale state could
		// overwrite a newer one mid-fold.
		let events = 0;
		await Hinge.addListener('change', (e) => {
			events++;
			onChange(parseHingeState(e.state));
		});
		const before = events;
		const { state } = await Hinge.getState();
		if (events === before) onChange(parseHingeState(state));
	} catch {
		/* native shell without the plugin: width-only layout, as before */
	}
}
