import { describe, expect, it } from 'vitest';
import { elapsedClock, shortClock } from './format';
import {
	LOG_GRACE_MS,
	doneLabel,
	heldSeconds,
	holdLengthWords,
	holdTargetSec,
	holdWhich,
	isHoldExercise,
	pillButtons,
	pillMode,
	readoutLabel,
	readoutText,
	restFraction,
	restPhase,
	restSeedAfter,
	buttonName,
	setTally,
	skippedPast,
	namesExercise,
	startHoldLabel,
	stopHoldLabel,
	holdPoseLost,
	tileClock,
	pillHasTheRest,
	tapIgnored,
	timerPillShown,
	whichShort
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

describe('restSeedAfter — −15 and +15', () => {
	it('adds to a running rest, and to NOW once it has run out', () => {
		expect(restSeedAfter(90, 20, 15)).toBe(105);
		expect(restSeedAfter(90, 130.4, 15)).toBe(145);
		expect(restSeedAfter(90, 90, 15)).toBe(105);
	});
	it('takes off the length, never below five seconds', () => {
		expect(restSeedAfter(90, 20, -15)).toBe(75);
		expect(restSeedAfter(10, 2, -15)).toBe(5);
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

describe('tileClock — never wider than the tile', () => {
	it('is the usual clock up to ten hours, then whole hours', () => {
		expect(tileClock(724, elapsedClock)).toBe('12:04');
		expect(tileClock(35_999, elapsedClock)).toBe('9:59:59');
		expect(tileClock(36_000, elapsedClock)).toBe('10 h');
		expect(tileClock(911 * 3600 + 2992, elapsedClock)).toBe('911 h'); // seen on the simulator
		expect(tileClock(-20, shortClock)).toBe('0:20');
		expect(tileClock(-11 * 3600, shortClock)).toBe('11 h');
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
	it('where a tap does nothing, it promises nothing', () => {
		expect(readoutText({ mode: 'lifting', elapsedSec: 724, done: 3, total: 15 })).toBe('Elapsed 12:04, 3 of 15 sets logged');
		expect(readoutText({ mode: 'resting', phase: 'running', remainingSec: 72 })).toBe('Rest, 1:12 left');
	});
	it('Done starts with the word on the button and names the set it logs', () => {
		expect(doneLabel('Plank', 'set 2 of 3')).toBe('Done, Plank set 2 of 3');
		const sets = [W(), S(), S()];
		expect(whichShort(sets, 0)).toBe('warm-up');
		expect(whichShort(sets, 2)).toBe('set 2'); // numbered among the working sets
		expect(whichShort(sets, 9)).toBe('');
	});
});

describe('skippedPast — Done names the exercise when the workout has gone past it', () => {
	const at = (exercises: LoggedExercise[], ex: number, set = 0) => skippedPast(exercises, { ex, set });
	const inGroup = (...sets: LoggedSet[]) => ({ ...le(sets), groupId: 'g' });
	it('is off in the usual order: nothing after the next set is logged', () => {
		expect(at([le([S(true), S()]), le([S()])], 0, 1)).toBe(false);
		expect(at([le([S(true)]), le([S()])], 1)).toBe(false); // what is done lies before it
	});
	it('is on once a later exercise has a set logged', () => {
		expect(at([le([S(true), S()]), le([S(true), S()])], 0, 1)).toBe(true);
	});
	it('is off through a superset logged round by round', () => {
		expect(at([inGroup(S(true), S()), inGroup(S(), S())], 1, 0)).toBe(false); // A1 → B1
		expect(at([inGroup(S(true), S()), inGroup(S(true), S())], 0, 1)).toBe(false); // A1, B1 → A2
		expect(at([inGroup(W(true), S()), inGroup(W(), S())], 1, 0)).toBe(false); // warm-ups first
	});
	it('is on when one partner has gone ahead of the round, or the superset was left', () => {
		expect(at([inGroup(S(true), S(true)), inGroup(S(), S())], 1, 0)).toBe(true); // A1, A2 → B1
		expect(at([inGroup(S(), S()), inGroup(S(true), S())], 0, 0)).toBe(true); // B1 → A1
		expect(at([inGroup(S(true), S()), inGroup(W(), S())], 1, 0)).toBe(true); // A1 → B's warm-up
		expect(at([inGroup(S(true), S()), inGroup(S(true), S()), le([S(true)])], 0, 1)).toBe(true);
	});
	it('counts a partner\'s warm-ups: those come one exercise after the other', () => {
		expect(at([inGroup(W(), S()), inGroup(W(true), W(), S())], 0, 0)).toBe(true); // B's warm-up → A's
		expect(at([inGroup(W(true), W(), S()), inGroup(W(), S())], 0, 1)).toBe(false); // A's own
	});
});

describe('namesExercise — the name only where it tells the exercises apart', () => {
	const ex = (exerciseId: string, ...sets: LoggedSet[]) => ({ ...le(sets), exerciseId });
	it('names the one that was passed', () => {
		expect(namesExercise([ex('bench', S()), ex('row', S(true))], { ex: 0, set: 0 })).toBe(true);
		expect(namesExercise([ex('bench', S()), ex('row', S())], { ex: 0, set: 0 })).toBe(false);
	});
	it('keeps "set 3" once the same exercise is under way again further down', () => {
		const heavy = ex('bench', S(true), S(true), S());
		expect(namesExercise([heavy, ex('row', S(true)), ex('bench', S(true), S())], { ex: 0, set: 2 })).toBe(false);
		expect(namesExercise([heavy, ex('row', S(true)), ex('bench', S(), S())], { ex: 0, set: 2 })).toBe(true); // not yet
	});
});

describe('buttonName', () => {
	it('drops the equipment a name starts with, while two words are left', () => {
		expect(buttonName('Dumbbell Bicep Curl')).toBe('Bicep Curl');
		expect(buttonName('Cable Lateral Raise')).toBe('Lateral Raise');
		expect(buttonName('EZ-bar Skull Crusher')).toBe('Skull Crusher');
		expect(buttonName('Barbell Row')).toBe('Barbell Row');
		expect(buttonName('Plank')).toBe('Plank');
		expect(buttonName('Machine-assisted Pull Up')).toBe('Machine-assisted Pull Up');
	});
	it('keeps it when another exercise of the workout would read the same', () => {
		const both = ['Cable Lateral Raise', 'Dumbbell lateral raise'];
		expect(buttonName('Cable Lateral Raise', both)).toBe('Cable Lateral Raise');
		expect(buttonName('Cable Lateral Raise', ['Cable Lateral Raise', 'Plank'])).toBe('Lateral Raise'); // itself, or twice
	});
});

describe('pillButtons — every button keeps its place, and Done is always there', () => {
	const base = { phase: 'running' as const, next: 'set' as const, undo: false, canLog: true };
	it('lifting: Done; with Undo under it for a while after a Skip', () => {
		expect(pillButtons({ ...base, mode: 'lifting' })).toEqual({ main: 'done', side: null, end: null });
		expect(pillButtons({ ...base, mode: 'lifting', undo: true })).toEqual({ main: 'done', side: null, end: 'undo' });
	});
	it('resting: the next set can be logged without pressing Skip first', () => {
		expect(pillButtons({ ...base, mode: 'resting' })).toEqual({ main: 'done', side: 'add15', end: 'skip' });
		expect(pillButtons({ ...base, mode: 'resting', phase: 'over' })).toEqual({ main: 'done', side: 'add15', end: 'skip' });
		expect(pillButtons({ ...base, mode: 'resting', phase: 'paused' })).toEqual({ main: 'done', side: 'resume', end: 'skip' });
	});
	it('a timed hold next: Start in the same place; holding: Stop, then Cancel', () => {
		expect(pillButtons({ ...base, mode: 'hold-ready', next: 'hold' }).main).toBe('start');
		expect(pillButtons({ ...base, mode: 'resting', next: 'hold' })).toEqual({ main: 'start', side: 'add15', end: 'skip' });
		expect(pillButtons({ ...base, mode: 'holding', next: 'hold', undo: true })).toEqual({ main: 'stop', side: 'cancel', end: null });
	});
	it('nothing left to log: no Done', () => {
		expect(pillButtons({ ...base, mode: 'lifting', next: null }).main).toBeNull();
		expect(pillButtons({ ...base, mode: 'resting', next: null })).toEqual({ main: null, side: 'add15', end: 'skip' });
	});
	it('away from the set list nothing logs: only the rest\'s own controls', () => {
		expect(pillButtons({ ...base, mode: 'lifting', canLog: false }).main).toBeNull();
		expect(pillButtons({ ...base, mode: 'resting', canLog: false })).toEqual({ main: null, side: 'add15', end: 'skip' });
		expect(pillButtons({ ...base, mode: 'resting', next: 'hold', canLog: false }).main).toBeNull();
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
	it('for a second on Done: a slow double tap must not log two sets', () => {
		expect(tapIgnored(last, 1900, box, LOG_GRACE_MS)).toBe(true);
		expect(tapIgnored(last, 2000, box, LOG_GRACE_MS)).toBe(false);
	});
	it('lets through a tap on another button, and any tap with no pill tap before it', () => {
		expect(tapIgnored(last, 1100, { left: 386, top: 532, right: 430, bottom: 576 })).toBe(false); // above
		expect(tapIgnored(last, 1100, { left: 386, top: 628, right: 430, bottom: 672 })).toBe(false); // below
		expect(tapIgnored(last, 1100, { left: 330, top: 580, right: 374, bottom: 624 })).toBe(false); // left
		expect(tapIgnored(last, 1100, { left: 440, top: 580, right: 484, bottom: 624 })).toBe(false); // right
		expect(tapIgnored(null, 1100, box)).toBe(false);
	});
});
