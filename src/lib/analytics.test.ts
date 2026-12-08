import { describe, it, expect } from 'vitest';
import { streakDays, weeklyVolume, heatmap, progression, recentPRs, sessionsThisWeek, kpis, HEATMAP_MAX_WEEKS } from './analytics';
import type { Exercise, WorkoutSession } from '$lib/types';

// Fixed reference point; fixtures are positioned relative to it via calendar steps
// (setDate), so these hold in any timezone. The DST-boundary cases the calendar-math
// fix targets need a TZ-pinned runner (TZ=America/New_York) to reproduce; these pin
// the everyday behaviour and the bodyweight-day regression.
const now = new Date(2026, 5, 15, 9, 0, 0);
function daysAgo(n: number, hour = 8): string {
	const d = new Date(now);
	d.setDate(d.getDate() - n);
	d.setHours(hour, 0, 0, 0);
	return d.toISOString();
}
function sess(startedAt: string, sets: Array<{ reps?: number; weight?: number }>): WorkoutSession {
	return {
		id: 'sess-' + startedAt,
		startedAt,
		endedAt: startedAt,
		exercises: [{ exerciseId: 'x', groupId: null, sets: sets.map((s, i) => ({ index: i, completed: true, ...s })) }]
	} as WorkoutSession;
}

describe('streakDays', () => {
	it('counts consecutive training days ending today', () => {
		const s = [0, 1, 2].map((n) => sess(daysAgo(n), [{ reps: 5, weight: 10 }]));
		expect(streakDays(s, now)).toBe(3);
	});
	it('counts a streak ending yesterday when today is a rest day', () => {
		const s = [1, 2].map((n) => sess(daysAgo(n), [{ reps: 5, weight: 10 }]));
		expect(streakDays(s, now)).toBe(2);
	});
	it('breaks on a gap', () => {
		const s = [sess(daysAgo(0), [{ reps: 5, weight: 10 }]), sess(daysAgo(2), [{ reps: 5, weight: 10 }])];
		expect(streakDays(s, now)).toBe(1);
	});
});

describe('weeklyVolume', () => {
	it('buckets this week into the most recent bucket', () => {
		const wv = weeklyVolume([sess(daysAgo(0), [{ reps: 10, weight: 20 }])], '4w', now); // 200 kg
		expect(wv.weeks.length).toBe(4);
		expect(wv.weeks[3].v).toBeCloseTo(0.2, 5);
		expect(wv.weeks[0].v).toBe(0);
	});
});

describe('heatmap', () => {
	it('marks a bodyweight-only day (zero volume) as trained, not a rest day', () => {
		const h = heatmap([sess(daysAgo(0), [{ reps: 10 }])], '4w', now); // no weight → volume 0
		expect(h.sessions).toBe(1);
		expect(h.weeks.flat().filter((c) => c >= 1).length).toBe(1);
	});
	it('leaves genuinely untrained days at 0', () => {
		const h = heatmap([sess(daysAgo(0), [{ reps: 10, weight: 20 }])], '4w', now);
		// 4 weeks × 7 days = 28 cells, exactly one trained
		expect(h.weeks.flat().filter((c) => c === 0).length).toBe(27);
	});
	it('draws at most the most recent 52 weeks on "All", and says it was capped', () => {
		// three years of history: 157 columns of 1.6px cells before the cap
		const s = [sess(daysAgo(3 * 365), [{ reps: 5, weight: 50 }]), sess(daysAgo(400), [{ reps: 5, weight: 50 }]), sess(daysAgo(0), [{ reps: 5, weight: 50 }])];
		const h = heatmap(s, 'all', now);
		expect(h.weeks).toHaveLength(HEATMAP_MAX_WEEKS);
		expect(h.capped).toBe(true);
		// the header counts what the grid shows, not the sessions cut off the left
		expect(h.sessions).toBe(1);
		expect(h.weeks.flat().filter((c) => c > 0)).toHaveLength(1);
	});
	it('is not capped when the window fits', () => {
		const h = heatmap([sess(daysAgo(0), [{ reps: 5, weight: 50 }])], '12w', now);
		expect(h.weeks).toHaveLength(12);
		expect(h.capped).toBe(false);
		const all = heatmap([sess(daysAgo(100), [{ reps: 5, weight: 50 }])], 'all', now);
		expect(all.capped).toBe(false);
		expect(all.sessions).toBe(1);
	});
});

// "This week" is the calendar week from Monday everywhere. History used to count the
// last 7 days, so it disagreed with Trends (and the widget) on every day but Sunday.
describe('sessionsThisWeek', () => {
	it('counts from Monday 00:00, not the last seven days', () => {
		expect(now.getDay()).toBe(1); // the fixture's "now" is a Monday morning
		const s = [sess(daysAgo(0, 7), []), sess(daysAgo(1), []), sess(daysAgo(6), [])];
		// Sunday and the Tuesday before are inside "the last 7 days" but last week
		expect(sessionsThisWeek(s, now)).toBe(1);
	});
	it('counts the whole week by Sunday evening', () => {
		const sunday = new Date(2026, 5, 21, 20, 0, 0);
		const s = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => {
			const d = new Date(sunday);
			d.setDate(d.getDate() - n);
			d.setHours(8, 0, 0, 0);
			return sess(d.toISOString(), []);
		});
		// Mon 15th … Sun 21st; Sun 14th is last week's
		expect(sessionsThisWeek(s, sunday)).toBe(7);
	});
	it('agrees with the Trends KPI', () => {
		const s = [0, 1, 2, 8, 9].map((n) => sess(daysAgo(n), [{ reps: 5, weight: 10 }]));
		expect(sessionsThisWeek(s, now)).toBe(kpis(s, now).sessionsThisWeek);
	});
});

// A "personal record" that changes when you flip the window control isn't a record.
// The chart stays windowed; the PR block reports all-time and says so in its labels.
const bench: Exercise = {
	id: 'x',
	name: 'Bench',
	equipment: 'barbell',
	primaryMuscles: ['Chest'],
	secondaryMuscles: [],
	trackingType: 'weight_reps',
	loadType: 'total'
};

describe('progression PRs', () => {
	// peaked at 100 kg six months ago, back to 60 kg last week — the heavy lift is
	// outside every window except 'all'
	const sessions = [
		sess(daysAgo(180), [{ reps: 3, weight: 80 }]),
		sess(daysAgo(170), [{ reps: 3, weight: 100 }]),
		sess(daysAgo(5), [{ reps: 5, weight: 60 }])
	];

	it('reports the same heaviest lift in every window', () => {
		for (const win of ['4w', '12w', 'all'] as const) {
			const heaviest = progression(sessions, bench, win, now).prs.find((p) => p.l.includes('heaviest'));
			expect(heaviest?.v).toBe('100 kg');
		}
	});

	it('labels the records all-time so they do not read as claims about the chart', () => {
		const p = progression(sessions, bench, '4w', now);
		expect(p.prs.length).toBeGreaterThan(0);
		for (const pr of p.prs) expect(pr.l.startsWith('All-time')).toBe(true);
	});

	it('still windows the chart series', () => {
		// only the recent session is inside 4 weeks
		expect(progression(sessions, bench, '4w', now).topset).toEqual([60]);
		expect(progression(sessions, bench, 'all', now).topset).toEqual([80, 100, 60]);
	});

	it('agrees with the all-time number the Trends PR feed shows', () => {
		const feed = recentPRs(sessions, new Map([[bench.id, bench]]), now);
		const windowed = progression(sessions, bench, '4w', now).prs.find((p) => p.l.includes('heaviest'));
		expect(feed[0].v).toBe(windowed?.v);
	});
});
