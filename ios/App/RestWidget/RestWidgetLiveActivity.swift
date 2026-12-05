import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

private let brand = Color(red: 0.243, green: 0.435, blue: 0.831) // #3E6FD4

private typealias LiveState = RestActivityAttributes.ContentState

/// The countdown. `Text(timerInterval:)` needs lower ≤ upper; the two are equal when
/// no rest is running, and nothing here should be able to crash the Lock Screen.
private func restInterval(_ state: LiveState) -> ClosedRange<Date> {
	min(state.startDate, state.endDate)...state.endDate
}

/// "Bench Press · set 2/3 · 82.5×8"
private func nextLine(_ state: LiveState) -> String {
	state.nextDetail.isEmpty ? state.nextTitle : "\(state.nextTitle) · \(state.nextDetail)"
}

/// Done, and — while a rest is running — +30 s and Skip. iOS 17: buttons in a Live
/// Activity run an intent without opening the app (RestActivityIntents.swift).
@available(iOS 17.0, *)
private struct WorkoutControls: View {
	let state: LiveState

	var body: some View {
		HStack(spacing: 10) {
			if state.resting {
				Button(intent: AddRestTimeIntent()) {
					Image(systemName: "plus.circle.fill").font(.title2)
				}
				.accessibilityLabel("Add 30 seconds of rest")
				Button(intent: SkipRestIntent()) {
					Image(systemName: "forward.end.circle.fill").font(.title2)
				}
				.accessibilityLabel("Skip rest")
			}
			if state.hasNext {
				Button(intent: LogSetIntent()) {
					Label("Done", systemImage: "checkmark")
						.font(.subheadline.weight(.semibold))
						.lineLimit(1)
						.padding(.horizontal, 12)
						.padding(.vertical, 8)
						.background(brand, in: Capsule())
						.foregroundStyle(.white)
				}
				.accessibilityLabel("Done: log \(nextLine(state))")
			}
		}
		.buttonStyle(.plain)
		.foregroundStyle(brand)
		// `Text(timerInterval:)` asks for all the width it is offered. Without this the
		// countdown beside the buttons took it, and "Done" wrapped one letter per line.
		.fixedSize()
	}
}

/// What the workout is doing right now, in words: the rest that is running, or the
/// next set, or that there is nothing left to log. While resting, what comes next is
/// NOT in here — beside three buttons there is no room for it (see WorkoutNextLine).
private struct WorkoutStatus: View {
	let state: LiveState

	var body: some View {
		VStack(alignment: .leading, spacing: 2) {
			if state.resting {
				Text(state.label.isEmpty ? "Rest" : "Rest · \(state.label)")
					.font(.caption)
					.foregroundStyle(.secondary)
					.lineLimit(1)
				Text(timerInterval: restInterval(state), countsDown: true)
					.font(.system(.title, design: .rounded))
					.monospacedDigit()
					.lineLimit(1)
			} else if state.hasNext {
				Text(state.remaining == 1 ? "Last set" : "Next set · \(state.remaining) to go")
					.font(.caption)
					.foregroundStyle(.secondary)
					.lineLimit(1)
				// beside Done there is room for about 20 characters of headline: a longer name
				// ("Dumbbell Shoulder Press") takes a second line rather than losing its end
				Text(state.nextTitle)
					.font(.headline)
					.lineLimit(2)
					.minimumScaleFactor(0.85)
				if !state.nextDetail.isEmpty {
					Text(state.nextDetail)
						.font(.subheadline)
						.monospacedDigit()
						.foregroundStyle(.secondary)
						.lineLimit(1)
				}
			} else {
				Text("Workout")
					.font(.caption)
					.foregroundStyle(.secondary)
				Text("All sets logged")
					.font(.headline)
				Text("Open Buffy to finish")
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
	}
}

/// "Next: Bench Press · set 2/3 · 82.5×8" under a running rest, the full width of the
/// activity: that is the set the Done button will log, so it has to be readable whole.
private struct WorkoutNextLine: View {
	let state: LiveState

	var body: some View {
		if state.resting && state.hasNext {
			Text("Next: \(nextLine(state))")
				.font(.caption)
				.monospacedDigit()
				.foregroundStyle(.secondary)
				.lineLimit(1)
				.minimumScaleFactor(0.8)
		}
	}
}

@available(iOS 16.2, *)
struct RestWidgetLiveActivity: Widget {
	var body: some WidgetConfiguration {
		ActivityConfiguration(for: RestActivityAttributes.self) { context in
			// Lock screen / notification-banner presentation
			VStack(alignment: .leading, spacing: 6) {
				HStack(spacing: 12) {
					Image(systemName: context.state.resting ? "timer" : "dumbbell.fill")
						.font(.title2)
						.foregroundStyle(brand)
						.accessibilityHidden(true)
					WorkoutStatus(state: context.state)
					Spacer(minLength: 8)
					if #available(iOS 17.0, *) {
						WorkoutControls(state: context.state)
					}
				}
				WorkoutNextLine(state: context.state)
			}
			.padding(16)
		} dynamicIsland: { context in
			DynamicIsland {
				DynamicIslandExpandedRegion(.leading) {
					Label(context.state.resting ? "Rest" : "Next", systemImage: context.state.resting ? "timer" : "dumbbell.fill")
						.foregroundStyle(brand)
				}
				DynamicIslandExpandedRegion(.trailing) {
					if context.state.resting {
						Text(timerInterval: restInterval(context.state), countsDown: true)
							.monospacedDigit()
							.multilineTextAlignment(.trailing)
							.frame(maxWidth: 64)
							.foregroundStyle(brand)
					} else if context.state.hasNext {
						Text("\(context.state.remaining) to go")
							.font(.caption)
							.foregroundStyle(.secondary)
					}
				}
				DynamicIslandExpandedRegion(.bottom) {
					VStack(spacing: 8) {
						Text(context.state.hasNext ? nextLine(context.state) : "All sets logged")
							.font(.caption)
							.foregroundStyle(.secondary)
							.lineLimit(1)
						if #available(iOS 17.0, *) {
							WorkoutControls(state: context.state)
						}
					}
				}
			} compactLeading: {
				Image(systemName: context.state.resting ? "timer" : "dumbbell.fill").foregroundStyle(brand)
			} compactTrailing: {
				if context.state.resting {
					Text(timerInterval: restInterval(context.state), countsDown: true)
						.monospacedDigit()
						.frame(maxWidth: 44)
						.foregroundStyle(brand)
				} else {
					Text("\(context.state.remaining)")
						.monospacedDigit()
						.foregroundStyle(brand)
				}
			} minimal: {
				Image(systemName: context.state.resting ? "timer" : "dumbbell.fill").foregroundStyle(brand)
			}
		}
	}
}
