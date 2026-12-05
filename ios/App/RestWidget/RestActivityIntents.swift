import ActivityKit
import AppIntents
import Foundation

// The Lock Screen / Dynamic Island buttons. A LiveActivityIntent is performed by the
// system without bringing the app to the front — in the app's process when the type is
// in the app target (it is, as well as in the widget extension), which may mean
// launching the app in the background. Either way the web layer is not running, so
// each intent does three things itself:
//   1. updates the Activity, so the Lock Screen reflects the tap at once;
//   2. appends an event to the App Group log, for the web layer to replay when the
//      app is next in front (WorkoutLiveStore);
//   3. moves the "rest complete" notification to match.

private func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

/// "Done": log the next set as planned and start the rest that follows it.
@available(iOS 17.0, *)
struct LogSetIntent: LiveActivityIntent {
	static var title: LocalizedStringResource = "Log this set"

	func perform() async throws -> some IntentResult {
		guard let queue = WorkoutLiveStore.readQueue() else { return .result() }
		let logged = WorkoutLiveStore.pending().filter { $0.type == "done" && $0.sessionId == queue.sessionId }
		let now = Date()
		let stamp = now.timeIntervalSince1970 * 1000
		// Two taps in quick succession are one set — nobody does a set in two seconds,
		// and a second tap that lands before the first one redraws must not log the next.
		if let last = logged.last, stamp - last.atMs < 2000 { return .result() }
		// What is still to do: the queue, minus every set a tap has logged since the app
		// last took the log. Matched by SET, not by counting taps — the app may rewrite
		// the queue (it does whenever it wakes) while a tap is still waiting in the log,
		// and a count against the new queue would log that same set a second time.
		let done = Set(logged.compactMap { event -> String? in
			guard let ex = event.ex, let set = event.set else { return nil }
			return "\(ex):\(set)"
		})
		let open = queue.items.filter { !done.contains("\($0.ex):\($0.set)") }
		guard let item = open.first else { return .result() }
		let next = open.dropFirst().first

		WorkoutLiveStore.append(
			WorkoutLiveEvent(type: "done", sessionId: queue.sessionId, atMs: stamp, ex: item.ex, set: item.set, endTimeMs: nil)
		)

		let resting = item.restSec > 0
		let end = resting ? now.addingTimeInterval(item.restSec) : now
		await WorkoutLiveActivity.update(
			.init(
				startDate: now,
				endDate: end,
				label: resting ? item.title : "",
				resting: resting,
				nextTitle: next?.title ?? "",
				nextDetail: next?.detail ?? "",
				remaining: open.count - 1
			)
		)
		if resting {
			RestEndAlert.schedule(at: end, label: item.title)
		} else {
			RestEndAlert.cancel()
		}
		return .result()
	}
}

/// "+30 s": push the end of the running rest out by thirty seconds — from now, when
/// the countdown has already reached zero.
@available(iOS 17.0, *)
struct AddRestTimeIntent: LiveActivityIntent {
	static var title: LocalizedStringResource = "Add 30 seconds"

	func perform() async throws -> some IntentResult {
		guard var state = WorkoutLiveActivity.currentState, state.resting else { return .result() }
		let newEnd = max(state.endDate, Date()).addingTimeInterval(30)
		state.endDate = newEnd
		await WorkoutLiveActivity.update(state)
		let queue = WorkoutLiveStore.readQueue()
		WorkoutLiveStore.append(
			WorkoutLiveEvent(
				type: "addRest", sessionId: queue?.sessionId ?? "", atMs: nowMs(), ex: nil, set: nil,
				endTimeMs: newEnd.timeIntervalSince1970 * 1000
			)
		)
		RestEndAlert.schedule(at: newEnd, label: state.label)
		return .result()
	}
}

/// "Skip": end the rest now. The activity stays — it still shows the next set.
@available(iOS 17.0, *)
struct SkipRestIntent: LiveActivityIntent {
	static var title: LocalizedStringResource = "Skip rest"

	func perform() async throws -> some IntentResult {
		guard var state = WorkoutLiveActivity.currentState, state.resting else { return .result() }
		let now = Date()
		state.resting = false
		state.label = ""
		state.startDate = now
		state.endDate = now
		await WorkoutLiveActivity.update(state)
		let queue = WorkoutLiveStore.readQueue()
		WorkoutLiveStore.append(
			WorkoutLiveEvent(type: "skipRest", sessionId: queue?.sessionId ?? "", atMs: nowMs(), ex: nil, set: nil, endTimeMs: nil)
		)
		RestEndAlert.cancel()
		return .result()
	}
}
