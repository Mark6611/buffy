import { describe, expect, it } from 'vitest';
import {
	heldSeconds,
	holdLengthWords,
	holdTargetSec,
	holdWhich,
	isHoldExercise,
	pillMode,
	readoutLabel,
	restFraction,
	restPhase,
	setTally,
	startHoldLabel,
	stopHoldLabel,
	holdPoseLost,
	pillHasTheRest,
	tapIgnored,
	timerPillShown
} from '$lib/workoutTimer';
import type { LoggedExercise, LoggedSet } from '$lib/types';

const S = (completed = false, durationSec?: number): LoggedSet => ({ index: 0, completed, ...(durationSec != null ? { durationSec } : {}) });
const W = (completed = false): LoggedSet => ({ ...S(completed), kind: 'warmup' });
const le = (sets: LoggedSet[]): LoggedExercise => ({ exerciseId: 'x', groupId: null, sets: sets.map((s, index) => ({ ...s, index })) });

describe('timerPillShown', () => {
	const on = { railOn: true, hingeClosed: true, split: false, paneShown: false, live: true, finishing: false };
	it('is up on the folded Duo in a live workout', () => {
		expect(timerPillShown(on)).toBe(true);
	});
	it('is down without the status column on the right, unfolded, beside a pane, with no workout, or finishing', () => {
		expect(timerPillShown({ ...on, railOn: false })).toBe(false);
		// the open display turned upright, a Split View half, or no hinge report yet
		expect(timerPillShown({ ...on, hingeClosed: false })).toBe(false);
		expect(timerPillShown({ ...on, split: true })).toBe(false);
		expect(timerPillShown({ ...on, paneShown: true })).toBe(false);
		expect(timerPillShown({ ...on, live: false })).toBe(false);
		expect(timerPillShown({ ...on, finishing: true })).toBe(false);
	});
});

describe('setTally', () => {
	it('counts ticked sets out of every set in play', () => {
		expect(setTally([le([S(true), S(), S()]), le([S(true)])])).toEqual({ done: 2, total: 4 });
		expect(setTally([])).toEqual({ done: 0, total: 0 });
	});
	it('leaves out warm-ups skipped for the working weight, but counts open and done ones', () => {
		// warm-up 1 skipped (set 1 is done after it); warm-up 2 done
		expect(setTally([le([W(), S(true), S()])])).toEqual({ done: 1, total: 2 });
		expect(setTally([le([W(true), W(), S(), S()])])).toEqual({ done: 1, total: 4 });
	});
});

describe('pillMode and restPhase', () => {
	it('a running hold beats a rest, a rest beats a hold waiting, else the workout clock', () => {
		expect(pillMode({ holding: true, resting: true, nextIsHold: true })).toBe('holding');
		expect(pillMode({ holding: false, resting: true, nextIsHold: true })).toBe('resting');
		expect(pillMode({ holding: false, resting: false, nextIsHold: true })).toBe('hold-ready');
		expect(pillMode({ holding: false, resting: false, nextIsHold: false })).toBe('lifting');
	});
	it('a rest is running, over (counting up) or paused', () => {
		expect(restPhase({ running: true, remainingSec: 12 })).toBe('running');
		expect(restPhase({ running: true, remainingSec: 0 })).toBe('running');
		expect(restPhase({ running: true, remainingSec: -3 })).toBe('over');
		expect(restPhase({ running: false, remainingSec: -3 })).toBe('paused');
		expect(restPhase({ running: false, remainingSec: 30 })).toBe('paused');
	});
	it('the bar drains the way RestBanner\'s does', () => {
		expect(restFraction(45, 90)).toBe(0.5);
		expect(restFraction(-5, 90)).toBe(0);
		expect(restFraction(120, 90)).toBe(1);
		expect(restFraction(10, 0)).toBe(0);
	});
});

describe('holds', () => {
	it('knows a hold exercise, and aims at the set\'s Hold cell, else the exercise default, else nothing', () => {
		expect(isHoldExercise({ trackingType: 'time_hold' })).toBe(true);
		expect(isHoldExercise({ trackingType: 'weight_reps' })).toBe(false);
		expect(isHoldExercise(undefined)).toBe(false);
		expect(holdTargetSec({ durationSec: 45 }, { defaultTargetDurationSec: 60 })).toBe(45);
		expect(holdTargetSec({}, { defaultTargetDurationSec: 60 })).toBe(60);
		expect(holdTargetSec({ durationSec: 0 }, {})).toBe(0);
		expect(holdTargetSec(undefined, undefined)).toBe(0);
	});
	it('logs whole seconds held, never rounded up past what the digits showed', () => {
		expect(heldSeconds(1000, 1000 + 46_900)).toBe(46);
		expect(heldSeconds(1000, 1000 + 47_000)).toBe(47);
		expect(heldSeconds(5000, 1000)).toBe(0);
	});
	it('names the set the way the screen does', () => {
		const sets = le([W(), S(), S(), S()]).sets;
		expect(holdWhich(sets, 0)).toBe('warm-up 1');
		expect(holdWhich(sets, 2)).toBe('set 2 of 3');
		expect(holdWhich(sets, 9)).toBe('');
	});
});

describe('VoiceOver labels', () => {
	it('start and stop say the length, the exercise, the set and the number logged', () => {
		expect(startHoldLabel(45, 'Plank', 'set 2 of 3')).toBe('Start 45-second hold, Plank set 2 of 3');
		expect(startHoldLabel(60, 'Plank', 'set 1 of 3')).toBe('Start 1-minute hold, Plank set 1 of 3');
		expect(startHoldLabel(0, 'Plank', 'set 1 of 3')).toBe('Start hold, Plank set 1 of 3');
		expect(holdLengthWords(90)).toBe('90-second');
		expect(stopHoldLabel(47)).toBe('Stop hold and log 0:47');
	});
	it('the read-out says what it shows and what a tap does', () => {
		expect(readoutLabel({ mode: 'lifting', elapsedSec: 724, done: 3, total: 15 })).toBe('Elapsed 12:04, 3 of 15 sets logged. Show current set');
		expect(readoutLabel({ mode: 'resting', phase: 'running', remainingSec: 72 })).toBe('Rest, 1:12 left. Show rest controls');
		expect(readoutLabel({ mode: 'resting', phase: 'over', remainingSec: -20 })).toBe('Rest over by 0:20. Show rest controls');
		expect(readoutLabel({ mode: 'resting', phase: 'paused', remainingSec: 72 })).toBe('Rest paused, 1:12 left. Show rest controls');
		expect(readoutLabel({ mode: 'holding', heldSec: 32, targetSec: 45 })).toBe('Holding 0:32 of 0:45. Show current set');
		expect(readoutLabel({ mode: 'holding', heldSec: 32, targetSec: 0 })).toBe('Holding 0:32. Show current set');
	});
});

describe('holdPoseLost and pillHasTheRest', () => {
	it('a hold is dropped when the folded pose goes — not on the rail flag', () => {
		expect(holdPoseLost({ hingeClosed: true, split: false, paneShown: false })).toBe(false);
		expect(holdPoseLost({ hingeClosed: false, split: false, paneShown: false })).toBe(true);
		expect(holdPoseLost({ hingeClosed: true, split: true, paneShown: false })).toBe(true);
		expect(holdPoseLost({ hingeClosed: true, split: false, paneShown: true })).toBe(true);
	});
	it('the top bar leaves the rest digits to the pill only while the pill is showing the rest', () => {
		expect(pillHasTheRest({ pillShown: true, sheetUp: false, holding: false })).toBe(true);
		expect(pillHasTheRest({ pillShown: false, sheetUp: false, holding: false })).toBe(false);
		expect(pillHasTheRest({ pillShown: true, sheetUp: true, holding: false })).toBe(false);
		expect(pillHasTheRest({ pillShown: true, sheetUp: false, holding: true })).toBe(false);
	});
});

describe('tapIgnored — a double tap never presses the button that took the first one\'s place', () => {
	const box = { left: 386, top: 580, right: 430, bottom: 624 };
	const last = { atMs: 1000, box };
	it('ignores a tap on the same spot within half a second', () => {
		expect(tapIgnored(last, 1400, box)).toBe(true);
		expect(tapIgnored(last, 1500, box)).toBe(false);
	});
	it('lets through a tap on another button, and any tap with no pill tap before it', () => {
		expect(tapIgnored(last, 1100, { left: 386, top: 532, right: 430, bottom: 576 })).toBe(false); // above
		expect(tapIgnored(last, 1100, { left: 386, top: 628, right: 430, bottom: 672 })).toBe(false); // below
		expect(tapIgnored(last, 1100, { left: 330, top: 580, right: 374, bottom: 624 })).toBe(false); // left
		expect(tapIgnored(last, 1100, { left: 440, top: 580, right: 484, bottom: 624 })).toBe(false); // right
		expect(tapIgnored(null, 1100, box)).toBe(false);
	});
});
