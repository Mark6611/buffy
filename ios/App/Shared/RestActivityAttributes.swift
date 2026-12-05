import ActivityKit
import Foundation

// Shared between the app (which starts/ends the activity) and the widget
// extension (which renders it). Lives in both targets.
//
// ONE activity lasts the whole workout. It always says what the next set is, and
// while a rest is running it shows the countdown too. Everything the Lock Screen
// draws is in this state: the widget extension has no other way to know.
struct RestActivityAttributes: ActivityAttributes {
	public struct ContentState: Codable, Hashable {
		/// The rest window. Equal when no rest is running.
		var startDate: Date
		var endDate: Date
		/// The exercise being rested for; "" when not resting.
		var label: String
		/// A rest countdown is running (it stays true after the countdown reaches zero —
		/// nothing can update the activity at that instant while the app is suspended).
		var resting: Bool
		/// The next set to do: its exercise, and which set with its target
		/// ("set 2/3 · 82.5×8"). Both "" when every set is logged.
		var nextTitle: String
		var nextDetail: String
		/// Sets still to log, including the next one.
		var remaining: Int

		init(startDate: Date, endDate: Date, label: String, resting: Bool, nextTitle: String, nextDetail: String, remaining: Int) {
			self.startDate = startDate
			self.endDate = endDate
			self.label = label
			self.resting = resting
			self.nextTitle = nextTitle
			self.nextDetail = nextDetail
			self.remaining = remaining
		}

		// Decoded by hand so an activity started by an OLDER build (three fields only)
		// still renders after an update instead of failing to decode: the synthesized
		// decoder throws on a missing key even when the property has a default.
		public init(from decoder: Decoder) throws {
			let c = try decoder.container(keyedBy: CodingKeys.self)
			startDate = try c.decode(Date.self, forKey: .startDate)
			endDate = try c.decode(Date.self, forKey: .endDate)
			label = try c.decodeIfPresent(String.self, forKey: .label) ?? ""
			resting = try c.decodeIfPresent(Bool.self, forKey: .resting) ?? true
			nextTitle = try c.decodeIfPresent(String.self, forKey: .nextTitle) ?? ""
			nextDetail = try c.decodeIfPresent(String.self, forKey: .nextDetail) ?? ""
			remaining = try c.decodeIfPresent(Int.self, forKey: .remaining) ?? 0
		}

		var hasNext: Bool { !nextTitle.isEmpty }
	}
}
