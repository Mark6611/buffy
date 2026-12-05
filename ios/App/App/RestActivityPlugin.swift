import ActivityKit
import Capacitor
import Foundation

// Bridges the JS workout store to the ActivityKit Live Activity that keeps the workout
// on the Lock Screen + Dynamic Island. JS calls:
//   RestActivity.sync({sessionId, resting, startTime, endTime, label, queue})
//     — show or refresh it, and hand over the rest of the workout in logging order
//   RestActivity.end()            — the workout is over
//   RestActivity.consumeEvents()  — what was tapped on the Lock Screen since last time
// See Shared/WorkoutLiveStore.swift for why the queue and the event log exist.
@objc(RestActivityPlugin)
public class RestActivityPlugin: CAPPlugin, CAPBridgedPlugin {
	public let identifier = "RestActivityPlugin"
	public let jsName = "RestActivity"
	public let pluginMethods: [CAPPluginMethod] = [
		CAPPluginMethod(name: "sync", returnType: CAPPluginReturnPromise),
		CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
		CAPPluginMethod(name: "consumeEvents", returnType: CAPPluginReturnPromise)
	]

	/// A tap was logged (WorkoutLiveStore.announce, from an intent — in this process, or
	/// another): tell JS, which replays it now rather than at the next lock and unlock.
	override public func load() {
		CFNotificationCenterAddObserver(
			CFNotificationCenterGetDarwinNotifyCenter(),
			Unmanaged.passUnretained(self).toOpaque(),
			{ _, observer, _, _, _ in
				guard let observer else { return }
				let plugin = Unmanaged<RestActivityPlugin>.fromOpaque(observer).takeUnretainedValue()
				plugin.notifyListeners("liveEvents", data: [:])
			},
			WorkoutLiveStore.tapNote,
			nil,
			.deliverImmediately
		)
	}

	deinit {
		CFNotificationCenterRemoveObserver(
			CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque(), nil, nil
		)
	}

	@objc func sync(_ call: CAPPluginCall) {
		guard #available(iOS 16.2, *) else { call.resolve(); return }
		let startMs = call.getDouble("startTime") ?? (Date().timeIntervalSince1970 * 1000)
		let endMs = call.getDouble("endTime") ?? startMs
		let label = call.getString("label") ?? ""
		let wantsRest = call.getBool("resting") ?? false
		let queue = WorkoutQueue(
			sessionId: call.getString("sessionId") ?? "",
			items: (call.getArray("queue", JSObject.self) ?? []).compactMap { raw in
				guard let ex = raw["ex"] as? Int, let set = raw["set"] as? Int else { return nil }
				return WorkoutQueueItem(
					ex: ex,
					set: set,
					exerciseId: raw["exerciseId"] as? String,
					title: raw["title"] as? String ?? "",
					detail: raw["detail"] as? String ?? "",
					restSec: (raw["restSec"] as? NSNumber)?.doubleValue ?? 0
				)
			}
		)

		LiveSerial.run {
			let now = Date()
			// The queue is written BEFORE the activity shows it: a Done tap must never find
			// a button on screen with nothing behind it.
			WorkoutLiveStore.writeQueue(queue)
			let existing = WorkoutLiveActivity.all

			// Taps JS has not taken yet: what it sent was worked out without them. The card
			// must not go back on them — the next set and the count come from the queue
			// minus those taps, and the rest shown is the one the last tap started.
			let open = WorkoutLiveStore.openItems(queue, pending: WorkoutLiveStore.pending())
			let tapsAhead = open.count < queue.items.count
			var state: RestActivityAttributes.ContentState
			if tapsAhead, let shown = existing.first?.content.state {
				state = shown
			} else {
				let start = Date(timeIntervalSince1970: startMs / 1000.0)
				let end = max(start, Date(timeIntervalSince1970: endMs / 1000.0))
				state = .init(
					startDate: start, endDate: end, label: label, resting: wantsRest && end > now,
					nextTitle: "", nextDetail: "", remaining: 0
				)
			}
			state.nextTitle = open.first?.title ?? ""
			state.nextDetail = open.first?.detail ?? ""
			state.remaining = open.count

			if let current = existing.first {
				// One activity for the whole workout: update it in place. Requesting a new
				// one each time (as the rest-only activity did) re-presents it with a flash.
				await current.update(WorkoutLiveActivity.content(state))
				for extra in existing.dropFirst() {
					await extra.end(nil, dismissalPolicy: .immediate)
				}
				call.resolve()
				return
			}
			guard ActivityAuthorizationInfo().areActivitiesEnabled else { call.resolve(); return }
			do {
				let activity = try Activity.request(
					attributes: RestActivityAttributes(),
					content: WorkoutLiveActivity.content(state),
					pushType: nil
				)
				WorkoutLiveActivity.adopt(activity)
				call.resolve()
			} catch {
				call.reject("Live Activity start failed: \(error.localizedDescription)")
			}
		}
	}

	@objc func end(_ call: CAPPluginCall) {
		// nothing left to log and nothing to replay
		LiveSerial.run {
			WorkoutLiveStore.clear()
			if #available(iOS 16.2, *) {
				await WorkoutLiveActivity.endAll()
			}
			call.resolve()
		}
	}

	/// Takes (reads + clears) every tap made from the Live Activity since the last call,
	/// oldest first, so the JS store can replay them. In turn with the intents: a tap
	/// being performed right now finishes — card, alert and all — before it is handed over.
	@objc func consumeEvents(_ call: CAPPluginCall) {
		LiveSerial.run {
			let events: [[String: Any]] = WorkoutLiveStore.consume().map { event in
				var out: [String: Any] = ["type": event.type, "sessionId": event.sessionId, "atMs": event.atMs]
				if let ex = event.ex { out["ex"] = ex }
				if let set = event.set { out["set"] = set }
				if let id = event.exerciseId { out["exerciseId"] = id }
				if let endTimeMs = event.endTimeMs { out["endTimeMs"] = endTimeMs }
				return out
			}
			call.resolve(["events": events])
		}
	}
}
