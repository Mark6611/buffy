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

	@objc func sync(_ call: CAPPluginCall) {
		guard #available(iOS 16.2, *) else { call.resolve(); return }
		let now = Date()
		let startMs = call.getDouble("startTime") ?? (now.timeIntervalSince1970 * 1000)
		let endMs = call.getDouble("endTime") ?? startMs
		let start = Date(timeIntervalSince1970: startMs / 1000.0)
		let end = max(start, Date(timeIntervalSince1970: endMs / 1000.0))

		let items: [WorkoutQueueItem] = (call.getArray("queue", JSObject.self) ?? []).compactMap { raw in
			guard let ex = raw["ex"] as? Int, let set = raw["set"] as? Int else { return nil }
			return WorkoutQueueItem(
				ex: ex,
				set: set,
				title: raw["title"] as? String ?? "",
				detail: raw["detail"] as? String ?? "",
				restSec: (raw["restSec"] as? NSNumber)?.doubleValue ?? 0
			)
		}
		// The queue is written BEFORE the activity shows it: a Done tap must never find a
		// button on screen with nothing behind it.
		WorkoutLiveStore.writeQueue(WorkoutQueue(sessionId: call.getString("sessionId") ?? "", items: items))

		let state = RestActivityAttributes.ContentState(
			startDate: start,
			endDate: end,
			label: call.getString("label") ?? "",
			resting: (call.getBool("resting") ?? false) && end > now,
			nextTitle: items.first?.title ?? "",
			nextDetail: items.first?.detail ?? "",
			remaining: items.count
		)

		// In turn, after whatever was asked for before this (WorkoutLiveActivity.serially).
		WorkoutLiveActivity.serially {
			let existing = WorkoutLiveActivity.all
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
		// nothing left to log and nothing to replay: a tap that raced the end is dropped
		WorkoutLiveStore.clear()
		RestActivityPlugin.endAllActivities()
		call.resolve()
	}

	/// Takes (reads + clears) every tap made from the Live Activity since the last call,
	/// oldest first, so the JS store can replay them.
	@objc func consumeEvents(_ call: CAPPluginCall) {
		let events: [[String: Any]] = WorkoutLiveStore.consume().map { event in
			var out: [String: Any] = ["type": event.type, "sessionId": event.sessionId, "atMs": event.atMs]
			if let ex = event.ex { out["ex"] = ex }
			if let set = event.set { out["set"] = set }
			if let endTimeMs = event.endTimeMs { out["endTimeMs"] = endTimeMs }
			return out
		}
		call.resolve(["events": events])
	}

	static func endAllActivities() {
		guard #available(iOS 16.2, *) else { return }
		WorkoutLiveActivity.endAll()
	}
}
