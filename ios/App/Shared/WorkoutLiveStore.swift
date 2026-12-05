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
// writers (an intent and the web layer's bridge call, on different threads) never
// read-modify-write the same file. For the same reason the queue is only ever written
// by the app; how far the taps have got is WORKED OUT from the log — the queue minus
// the sets the pending events name (LogSetIntent) — never stored.

struct WorkoutQueueItem: Codable {
	/// position in the session's exercises / that exercise's sets
	var ex: Int
	var set: Int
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
}

enum WorkoutLiveStore {
	private static var container: URL? {
		FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: buffyAppGroupId)
	}
	private static var queueURL: URL? { container?.appendingPathComponent("workout-queue.json") }
	private static var eventsDir: URL? { container?.appendingPathComponent("workout-events", isDirectory: true) }

	// MARK: queue

	static func writeQueue(_ queue: WorkoutQueue) {
		guard let url = queueURL, let data = try? JSONEncoder().encode(queue) else { return }
		try? data.write(to: url, options: .atomic)
	}

	static func readQueue() -> WorkoutQueue? {
		guard let url = queueURL, let data = try? Data(contentsOf: url) else { return nil }
		return try? JSONDecoder().decode(WorkoutQueue.self, from: data)
	}

	// MARK: events

	static func append(_ event: WorkoutLiveEvent) {
		guard let dir = eventsDir, let data = try? JSONEncoder().encode(event) else { return }
		try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
		// zero-padded ms first, so the names sort in the order the taps happened
		let name = String(format: "%015.0f-%@.json", event.atMs, UUID().uuidString)
		try? data.write(to: dir.appendingPathComponent(name), options: .atomic)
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

	/// Read + delete, file by file: only what was actually read is removed, so a tap
	/// landing during the call is kept for the next one rather than lost.
	static func consume() -> [WorkoutLiveEvent] {
		var out: [WorkoutLiveEvent] = []
		for url in eventFiles() {
			if let data = try? Data(contentsOf: url), let event = try? JSONDecoder().decode(WorkoutLiveEvent.self, from: data) {
				out.append(event)
			}
			try? FileManager.default.removeItem(at: url)
		}
		return out
	}

	/// The workout is over (or there is none): nothing left to log, nothing to replay.
	static func clear() {
		if let url = queueURL { try? FileManager.default.removeItem(at: url) }
		if let dir = eventsDir { try? FileManager.default.removeItem(at: dir) }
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

	// MARK: one thing at a time

	// Showing, updating and ending the activity are all asynchronous, and they are asked
	// for from several places at once: the web layer syncs twice within a tenth of a
	// second as it starts up, and an intent may be running at the same moment. Left to
	// run side by side, two syncs each saw "no activity yet" and each started one — two
	// cards on the Lock Screen. So every operation goes through `serially`, and runs
	// only after the ones asked for before it have finished.
	private static let lock = NSLock()
	private static var tail: Task<Void, Never>?
	/// The activity this process started. `Activity.activities` is not guaranteed to
	/// list it the instant `request` returns, so it is remembered here as well.
	private static var started: Activity<RestActivityAttributes>?

	@discardableResult
	static func serially(_ work: @escaping () async -> Void) -> Task<Void, Never> {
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

	private static func live(_ activity: Activity<RestActivityAttributes>) -> Bool {
		activity.activityState != .ended && activity.activityState != .dismissed
	}

	/// Every activity of ours that is still up — one, unless something went wrong.
	/// Call from inside `serially`.
	static var all: [Activity<RestActivityAttributes>] {
		var list = Activity<RestActivityAttributes>.activities.filter(live)
		if let mine = started, live(mine), !list.contains(where: { $0.id == mine.id }) {
			list.insert(mine, at: 0)
		}
		return list
	}

	/// Call from inside `serially`, with what `Activity.request` returned.
	static func adopt(_ activity: Activity<RestActivityAttributes>) {
		started = activity
	}

	static var currentState: RestActivityAttributes.ContentState? {
		all.first?.content.state
	}

	static func update(_ state: RestActivityAttributes.ContentState) async {
		await serially {
			for activity in all {
				await activity.update(content(state))
			}
		}.value
	}

	static func endAll() {
		serially {
			for activity in all {
				await activity.end(nil, dismissalPolicy: .immediate)
			}
			started = nil
		}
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
