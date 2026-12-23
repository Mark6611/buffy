import { describe, it, expect } from 'vitest';
import { mmss, parseMmss, parsePadTime, shortClock, exactKg, kg, volK, durationLabel, relativeDay, relativeDayInline, countOf, hhmm, equipLabel, hoursMinutes, elapsedClock } from '$lib/format';

describe('hoursMinutes', () => {
	it('formats H:MM and carries rounded minutes into the hour', () => {
		expect(hoursMinutes(0)).toBe('0:00');
		expect(hoursMinutes(3600)).toBe('1:00');
		expect(hoursMinutes(3660)).toBe('1:01');
		// the "1:60" bug: 1h59m30s must round UP to 2:00, never 1:60
		expect(hoursMinutes(7170)).toBe('2:00');
		expect(hoursMinutes(3585)).toBe('1:00');
	});
});

describe('mmss', () => {
	it('formats seconds', () => {
		expect(mmss(90)).toBe('01:30');
		expect(mmss(5)).toBe('00:05');
		expect(mmss(0)).toBe('00:00');
	});
	it('shows overage as +mm:ss', () => {
		expect(mmss(-13)).toBe('+00:13');
		expect(mmss(-65)).toBe('+01:05');
	});
});

describe('parseMmss', () => {
	it('round-trips mm:ss', () => {
		expect(parseMmss('01:30')).toBe(90);
		expect(parseMmss('0:45')).toBe(45);
	});
	it('treats blanks/dashes as 0', () => {
		expect(parseMmss('—')).toBe(0);
		expect(parseMmss('')).toBe(0);
	});
});

describe('kg', () => {
	it('trims trailing zeros', () => {
		expect(kg(40)).toBe('40');
		expect(kg(12.5)).toBe('12.5');
		expect(kg(2.5)).toBe('2.5');
	});
	it('nullish → empty string', () => {
		expect(kg(undefined)).toBe('');
		expect(kg(null)).toBe('');
	});
});

describe('volK', () => {
	it('compacts thousands', () => {
		expect(volK(6400)).toBe('6.4K');
		expect(volK(940)).toBe('940');
	});
});

describe('durationLabel', () => {
	it('formats minutes and hours', () => {
		expect(durationLabel(2700)).toBe('45 min');
		expect(durationLabel(4500)).toBe('1 hr 15 min');
		expect(durationLabel(3600)).toBe('1 hr');
	});
});

describe('relativeDay', () => {
	const now = new Date(2026, 5, 3, 12, 0, 0); // 3 Jun 2026, local
	it('today / yesterday / N days / date', () => {
		expect(relativeDay('2026-06-03T08:00:00', now)).toBe('Today');
		expect(relativeDay('2026-06-02T08:00:00', now)).toBe('Yesterday');
		expect(relativeDay('2026-05-31T08:00:00', now)).toBe('3 days ago');
	});
});

describe('hhmm', () => {
	it('formats local HH:MM', () => {
		expect(hhmm('2026-06-03T15:24:00')).toBe('15:24');
	});
});

describe('equipLabel', () => {
	it('capitalizes', () => {
		expect(equipLabel('barbell')).toBe('Barbell');
		expect(equipLabel('cardio')).toBe('Cardio');
	});
});

describe('elapsedClock', () => {
	it('reads mm:ss under an hour and h:mm:ss from one', () => {
		expect(elapsedClock(0)).toBe('00:00');
		expect(elapsedClock(59 * 60 + 59)).toBe('59:59');
		expect(elapsedClock(3600)).toBe('1:00:00');
		expect(elapsedClock(75 * 60 + 12)).toBe('1:15:12');
		expect(elapsedClock(2625 * 60 + 47)).toBe('43:45:47');
	});
});

describe('relativeDayInline', () => {
	const now = new Date(2026, 11, 8, 12);
	it('lowercases today and yesterday for use mid-sentence', () => {
		expect(relativeDayInline(new Date(2026, 11, 8, 9).toISOString(), now)).toBe('today');
		expect(relativeDayInline(new Date(2026, 11, 7, 9).toISOString(), now)).toBe('yesterday');
	});
	it('leaves the other forms as relativeDay writes them', () => {
		expect(relativeDayInline(new Date(2026, 11, 5, 9).toISOString(), now)).toBe('3 days ago');
		expect(relativeDayInline(new Date(2026, 10, 1, 9).toISOString(), now)).toBe(relativeDay(new Date(2026, 10, 1, 9).toISOString(), now));
	});
});

describe('countOf', () => {
	it('is singular for exactly one', () => {
		expect(countOf(1, 'session')).toBe('1 session');
		expect(countOf(0, 'session')).toBe('0 sessions');
		expect(countOf(3, 'set')).toBe('3 sets');
		expect(countOf(2, 'person', 'people')).toBe('2 people');
	});
});

describe('parsePadTime — the number pad on the Rest, Hold and Time cells', () => {
	it('reads one or two digits as seconds', () => {
		expect(parsePadTime('45')).toBe(45);
		expect(parsePadTime('90')).toBe(90);
		expect(parsePadTime('5')).toBe(5);
		expect(parsePadTime('0')).toBe(0);
	});
	it('reads three digits and more as seconds too — never as minutes and seconds', () => {
		expect(parsePadTime('100')).toBe(100); // not less than '99'
		expect(parsePadTime('120')).toBe(120); // 2:00, not 1:20
		expect(parsePadTime('130')).toBe(130);
		expect(parsePadTime('180')).toBe(180); // 3:00, not 2:20
		expect(parsePadTime('200')).toBe(200);
		expect(parsePadTime('045')).toBe(45);
	});
	it('reads digits and m:ss exactly as parseMmss does in every other time field', () => {
		for (const v of ['5', '45', '90', '99', '100', '120', '150', '180', '240', '300', '600', '01:30', '0:45', '2:00', '', '—']) {
			expect(parsePadTime(v)).toBe(parseMmss(v));
		}
	});
	it('still reads what the cell shows, and a separator from a paste or a keyboard', () => {
		expect(parsePadTime('01:30')).toBe(90);
		expect(parsePadTime('0:45')).toBe(45);
		expect(parsePadTime('1.30')).toBe(90);
		expect(parsePadTime('1,30')).toBe(90);
		// the separator decides, not the digit count: one digit after it is still seconds
		expect(parsePadTime('1:5')).toBe(65);
		expect(parsePadTime('1.5')).toBe(65);
		expect(parsePadTime('1:00:00')).toBe(3600);
		expect(parsePadTime(' 90 ')).toBe(90);
	});
	it('is 0 for blank and dashes', () => {
		expect(parsePadTime('')).toBe(0);
		expect(parsePadTime('—')).toBe(0);
		expect(parsePadTime('-')).toBe(0);
	});
});

describe('shortClock', () => {
	it('is m:ss with no leading zero, and reads a negative as its size', () => {
		expect(shortClock(45)).toBe('0:45');
		expect(shortClock(72)).toBe('1:12');
		expect(shortClock(724)).toBe('12:04');
		expect(shortClock(-20)).toBe('0:20');
	});
});

describe('exactKg', () => {
	it('keeps the second decimal a fine step needs, and drops arithmetic dust', () => {
		expect(exactKg(41.25)).toBe('41.25');
		expect(exactKg(40)).toBe('40');
		expect(exactKg(5.7)).toBe('5.7');
		expect(exactKg(0.1 + 0.2)).toBe('0.3');
		expect(exactKg(undefined)).toBe('');
	});
});
