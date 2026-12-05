import ActivityKit
import Foundation
import UserNotifications

// What the Lock Screen needs to log a set without the app.
//
// The web layer is suspended while the Lock Screen is up, so the Done button cannot
// ask it what comes next. Two things live in the App Group instead:
//
//   • the QUEUE — every set still to do, in logging order, written by the app each
//     time the workout changes (RestActivityPlugin.sync). The web layer computes it
//     with the same function that moves its own "next set" pointer, so the two agree.
//   • the EVENT LOG — one small file per tap (Done, +30 s, Skip), written by the
//     intents and replayed in order by the web layer when the app is next in front
//     (RestActivityPlugin.consumeEvents → workout.applyLiveEvents).
//
// One file per event, named by its timestamp: appending is an atomic create, so two
// writers never read-modify-write the same file. The queue is written only by the app
// (sync, and consume trimming what it has taken). Which set Done logs is WORKED OUT —
// the queue minus the sets that pending events name (`openItems`) — never stored.
//
// Everything that reads or writes this state, or the activity, runs through
// `LiveSerial.run`, one at a time: the intents, the plugin's sync / end / consume.

struct WorkoutQueueItem: Codable {
	/// position in the session's exercises / that exercise's sets
	var ex: Int
	var set: Int
	/// the exercise at `ex` when this was listed (nil in a queue from an older build)
	var exerciseId: String?
	/// the exercise's name
	var title: String
	/// "set 2/3 · 82.5×8"
	var detail: String
	/// the rest that follows it, seconds; 0 = none
	var restSec: Double
}

struct WorkoutQueue: Codable {
	var sessionId: String
	var items: [WorkoutQueueItem]
}

struct WorkoutLiveEvent: Codable {
	/// "done" | "addRest" | "skipRest"
	var type: String
	var sessionId: String
	/// when it was tapped, ms since epoch
	var atMs: Double
	var ex: Int?
	var set: Int?
	/// addRest: when the rest now ends
	var endTimeMs: Double?
	/// done: the exercise at `ex` when tapped — replay drops the tap if that has changed
	var exerciseId: String? = nil
}

/// One thing at a time. Showing, updating and ending the activity are asynchronous, and
/// they are asked for from several places at once: the web layer syncs twice within a
/// tenth of a second as it starts up, an intent may be running at the same moment, and
/// two taps queued while a killed app relaunches are performed together. Run side by
/// side, two syncs each saw "no activity yet" and each started one, and a +30 s that
/// read the card before a Done's update put the card back a set. Each piece of work
/// runs only after the ones asked for before it have finished.
///
/// Never wait on `run(...).value` from INSIDE a piece of work: it would wait on itself.
enum LiveSerial {
	private static let lock = NSLock()
	private static var tail: Task<Void, Never>?

	@discardableResult
	static func run(_ work: @escaping () async -> Void) -> Task<Void, Never> {
		lock.lock()
		defer { lock.unlock() }
		let previous = tail
		let task = Task {
			await previous?.value
			await work()
		}
		tail = task
		return task
	}
}

enum WorkoutLiveStore {
	private static var container: URL? {
		FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: buffyAppGroupId)
	}
	private static var queueURL: URL? { container?.appendingPathComponent("workout-queue.json") }
	private static var eventsDir: URL? { container?.appendingPathComponent("workout-events", isDirectory: true) }
	/// the rest-only activity's file (build 24 and before); nothing reads it any more
	private static var legacyURL: URL? { container?.appendingPathComponent("rest-adjustment.json") }
	private static let defaults = UserDefaults(suiteName: buffyAppGroupId)
	private static let lastDoneKey = "workout.lastDoneAtMs"

	/// Posted (Darwin, so across processes) whenever a tap has been logged: the app
	/// replays it at once if its web layer is running (RestActivityPlugin.load).
	static let tapNote = "com.mark.buffy.workout-tap" as CFString

	// MARK: queue

	static func writeQueue(_ queue: WorkoutQueue) {
		guard let url = queueURL, let data = try? JSONEncoder().encode(queue) else { return }
		try? data.write(to: url, options: .atomic)
	}

	static func readQueue() -> WorkoutQueue? {
		guard let url = queueURL, let data = try? Data(contentsOf: url) else { return nil }
		return try? JSONDecoder().decode(WorkoutQueue.self, from: data)
	}

	/// Whether a "done" event names this queued set (same position, and the same exercise
	/// when both say which).
	private static func names(_ event: WorkoutLiveEvent, _ item: WorkoutQueueItem) -> Bool {
		guard event.type == "done", event.ex == item.ex, event.set == item.set else { return false }
		if let a = event.exerciseId, let b = item.exerciseId { return a == b }
		return true
	}

	/// The sets still to do: the queue minus every set a tap has logged that the app has
	/// not taken yet. What the card shows next, and what Done logs, both come from here.
	static func openItems(_ queue: WorkoutQueue, pending: [WorkoutLiveEvent]) -> [WorkoutQueueItem] {
		let done = pending.filter { $0.type == "done" && $0.sessionId == queue.sessionId }
		return queue.items.filter { item in !done.contains { names($0, item) } }
	}

	// MARK: events

	static func append(_ event: WorkoutLiveEvent) {
		guard let dir = eventsDir, let data = try? JSONEncoder().encode(event) else { return }
		try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
		// zero-padded ms first, so the names sort in the order the taps happened
		let name = String(format: "%015.0f-%@.json", event.atMs, UUID().uuidString)
		try? data.write(to: dir.appendingPathComponent(name), options: .atomic)
	}

	/// Tell the app a tap was logged. Call last, when the card and the alert are done.
	static func announce() {
		CFNotificationCenterPostNotification(
			CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(tapNote), nil, nil, true
		)
	}

	/// When Done last logged a set. Kept apart from the log, which the app empties: a
	/// double tap whose second half lands just after the app took the first is still one.
	static var lastDoneAtMs: Double {
		get { defaults?.double(forKey: lastDoneKey) ?? 0 }
		set { defaults?.set(newValue, forKey: lastDoneKey) }
	}

	private static func eventFiles() -> [URL] {
		guard let dir = eventsDir,
			let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
		else { return [] }
		return files.filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
	}

	/// Everything tapped and not yet taken by the app, oldest first.
	static func pending() -> [WorkoutLiveEvent] {
		eventFiles().compactMap { url in
			guard let data = try? Data(contentsOf: url) else { return nil }
			return try? JSONDecoder().decode(WorkoutLiveEvent.self, from: data)
		}
	}

	/// Hand the app everything tapped so far, and forget it here. Run inside LiveSerial.
	///
	/// The queue is trimmed of the sets these taps logged BEFORE their files go: once
	/// the files are gone nothing else says those sets are done, and until the app's next
	/// sync a Done would read the old queue and log the same set again.
	static func consume() -> [WorkoutLiveEvent] {
		let files = eventFiles()
		var out: [WorkoutLiveEvent] = []
		for url in files {
			if let data = try? Data(contentsOf: url), let event = try? JSONDecoder().decode(WorkoutLiveEvent.self, from: data) {
				out.append(event)
			}
		}
		if var queue = readQueue(), !out.isEmpty {
			queue.items = openItems(queue, pending: out)
			writeQueue(queue)
		}
		for url in files {
			try? FileManager.default.removeItem(at: url)
		}
		return out
	}

	/// The workout is over (or there is none): nothing left to log, nothing to replay.
	static func clear() {
		for url in [queueURL, legacyURL].compactMap({ $0 }) {
			try? FileManager.default.removeItem(at: url)
		}
		if let dir = eventsDir { try? FileManager.default.removeItem(at: dir) }
		defaults?.removeObject(forKey: lastDoneKey)
	}
}

// MARK: - the activity

@available(iOS 16.2, *)
enum WorkoutLiveActivity {
	/// A workout nobody came back to should not sit on the Lock Screen as if it were
	/// live: four hours after the last thing that happened, the system marks it stale.
	static func content(_ state: RestActivityAttributes.ContentState) -> ActivityContent<RestActivityAttributes.ContentState> {
		let quiet = max(state.endDate, Date()).addingTimeInterval(4 * 3600)
		return ActivityContent(state: state, staleDate: quiet)
	}

	/// The activity this process started. `Activity.activities` is not guaranteed to
	/// list it the instant `request` returns, so it is remembered here as well.
	/// Read and written only inside LiveSerial.
	private static var started: Activity<RestActivityAttributes>?

	private static func live(_ activity: Activity<RestActivityAttributes>) -> Bool {
		activity.activityState != .ended && activity.activityState != .dismissed
	}

	/// Every activity of ours that is still up — one, unless something went wrong.
	/// Inside LiveSerial only, like everything below.
	static var all: [Activity<RestActivityAttributes>] {
		var list = Activity<RestActivityAttributes>.activities.filter(live)
		if let mine = started, live(mine), !list.contains(where: { $0.id == mine.id }) {
			list.insert(mine, at: 0)
		}
		return list
	}

	/// With what `Activity.request` returned.
	static func adopt(_ activity: Activity<RestActivityAttributes>) {
		started = activity
	}

	static var currentState: RestActivityAttributes.ContentState? {
		all.first?.content.state
	}

	static func apply(_ state: RestActivityAttributes.ContentState) async {
		for activity in all {
			await activity.update(content(state))
		}
	}

	static func endAll() async {
		for activity in all {
			await activity.end(nil, dismissalPolicy: .immediate)
		}
		started = nil
	}
}

// MARK: - the "rest complete" alert

/// The same local notification the web layer schedules when the app goes to the
/// background mid-rest (native.ts scheduleRestEndAlert) — same identifier, so each
/// side replaces or cancels the other's. A rest started, extended or skipped from the
/// Lock Screen has to move it here: the web layer is asleep.
enum RestEndAlert {
	/// "\(REST_NOTIF_ID)" as @capacitor/local-notifications names its requests
	static let identifier = "1001"

	static func schedule(at date: Date, label: String) {
		let center = UNUserNotificationCenter.current()
		center.removePendingNotificationRequests(withIdentifiers: [identifier])
		let interval = date.timeIntervalSinceNow
		guard interval > 0.75 else { return } // already over / too soon to matter
		let content = UNMutableNotificationContent()
		content.title = "Rest complete"
		content.body = label.isEmpty ? "Time for your next set" : "\(label) — time for your next set"
		content.sound = .default
		let trigger = UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)
		center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: trigger))
	}

	static func cancel() {
		UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [identifier])
	}
}
