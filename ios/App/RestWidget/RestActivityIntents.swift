import ActivityKit
import AppIntents
import Foundation

// The Lock Screen / Dynamic Island buttons. A LiveActivityIntent is performed by the
// system without bringing the app to the front — in the app's process when the type is
// in the app target (it is, as well as in the widget extension), which may mean
// launching the app in the background. The web layer is usually suspended (or not
// started yet), so each intent does it all itself:
//   1. appends an event to the App Group log, for the web layer to replay
//      (WorkoutLiveStore);
//   2. updates the Activity, so the Lock Screen reflects the tap at once;
//   3. moves the "rest complete" notification to match;
//   4. announces the tap, so a web layer that IS running (the app in front, the card
//      tapped in the pulled-down Notification Centre) replays it at once.

private func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

// Each perform runs WHOLE inside LiveSerial: read the card and the log, decide, write,
// update — with nothing else in between. Two taps performed together (both queued while
// a killed app relaunched) otherwise both read the same state, and the later update put
// the card back.

/// "Done": log the next set as planned and start the rest that follows it.
@available(iOS 17.0, *)
struct LogSetIntent: LiveActivityIntent {
	static var title: LocalizedStringResource = "Log this set"

	func perform() async throws -> some IntentResult {
		await LiveSerial.run { await Self.logNextSet() }.value
		return .result()
	}

	private static func logNextSet() async {
		guard let queue = WorkoutLiveStore.readQueue() else { return }
		let now = Date()
		let stamp = now.timeIntervalSince1970 * 1000
		// Two taps in quick succession are one set — nobody does a set in two seconds,
		// and a second tap that lands before the first one redraws must not log the next.
		if stamp - WorkoutLiveStore.lastDoneAtMs < 2000 { return }
		// What is still to do: the queue, minus every set a tap has logged that the app
		// has not taken yet — matched by SET, never by counting taps (the app rewrites
		// the queue whenever it wakes, possibly while a tap is still in the log).
		let open = WorkoutLiveStore.openItems(queue, pending: WorkoutLiveStore.pending())
		guard let item = open.first else { return }
		let next = open.dropFirst().first

		WorkoutLiveStore.append(
			WorkoutLiveEvent(
				type: "done", sessionId: queue.sessionId, atMs: stamp, ex: item.ex, set: item.set, endTimeMs: nil,
				exerciseId: item.exerciseId
			)
		)
		WorkoutLiveStore.lastDoneAtMs = stamp

		let resting = item.restSec > 0
		let end = resting ? now.addingTimeInterval(item.restSec) : now
		await WorkoutLiveActivity.apply(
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
		WorkoutLiveStore.announce()
	}
}

/// "+30 s": push the end of the running rest out by thirty seconds — from now, when
/// the countdown has already reached zero.
@available(iOS 17.0, *)
struct AddRestTimeIntent: LiveActivityIntent {
	static var title: LocalizedStringResource = "Add 30 seconds"

	func perform() async throws -> some IntentResult {
		await LiveSerial.run { await Self.addRest() }.value
		return .result()
	}

	private static func addRest() async {
		guard var state = WorkoutLiveActivity.currentState, state.resting else { return }
		let newEnd = max(state.endDate, Date()).addingTimeInterval(30)
		state.endDate = newEnd
		let queue = WorkoutLiveStore.readQueue()
		WorkoutLiveStore.append(
			WorkoutLiveEvent(
				type: "addRest", sessionId: queue?.sessionId ?? "", atMs: nowMs(), ex: nil, set: nil,
				endTimeMs: newEnd.timeIntervalSince1970 * 1000
			)
		)
		await WorkoutLiveActivity.apply(state)
		RestEndAlert.schedule(at: newEnd, label: state.label)
		WorkoutLiveStore.announce()
	}
}

/// "Skip": end the rest now. The activity stays — it still shows the next set.
@available(iOS 17.0, *)
struct SkipRestIntent: LiveActivityIntent {
	static var title: LocalizedStringResource = "Skip rest"

	func perform() async throws -> some IntentResult {
		await LiveSerial.run { await Self.skipRest() }.value
		return .result()
	}

	private static func skipRest() async {
		guard var state = WorkoutLiveActivity.currentState, state.resting else { return }
		let now = Date()
		state.resting = false
		state.label = ""
		state.startDate = now
		state.endDate = now
		let queue = WorkoutLiveStore.readQueue()
		WorkoutLiveStore.append(
			WorkoutLiveEvent(type: "skipRest", sessionId: queue?.sessionId ?? "", atMs: nowMs(), ex: nil, set: nil, endTimeMs: nil)
		)
		await WorkoutLiveActivity.apply(state)
		RestEndAlert.cancel()
		WorkoutLiveStore.announce()
	}
}
