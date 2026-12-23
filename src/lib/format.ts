// Display formatting helpers. Keep data mono + tabular per the design.
import type { Equipment } from '$lib/types';

/** seconds → "mm:ss"; negative (overage) → "+mm:ss" */
export function mmss(totalSec: number): string {
	const neg = totalSec < 0;
	const s = Math.abs(Math.round(totalSec));
	const m = Math.floor(s / 60);
	const r = s % 60;
	return `${neg ? '+' : ''}${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/** An elapsed time: "mm:ss" under an hour, "h:mm:ss" from one — a long workout read
 *  "75:12", and one left running overnight "2625:47". */
export function elapsedClock(totalSec: number): string {
	const s = Math.max(0, Math.round(totalSec));
	if (s < 3600) return mmss(s);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** "mm:ss" or "m:ss" → seconds (0 on blank/dash) */
export function parseMmss(v: string): number {
	const t = v.trim();
	if (!t || t === '—' || t === '-') return 0;
	const parts = t.split(':').map((n) => parseInt(n, 10) || 0);
	return parts.length === 2 ? parts[0] * 60 + parts[1] : parts[0];
}

/**
 * A time typed on the NUMBER PAD (the workout's Rest, Hold and cardio Time cells carry
 * inputmode="numeric", which has no ":" key) → seconds. Digits are SECONDS — "90" is
 * 1:30, "130" is 2:10, "180" is 3:00 — exactly as parseMmss reads them in every other
 * time field (the rest banner, the template editor, Settings), so one entry never means
 * two things in one app; the number pad can type every value that way. What a hardware
 * keyboard or a paste can still put there is read as well: "1:30", and "1.30" / "1,30"
 * (a decimal separator) the same. Blank or a dash is 0.
 */
export function parsePadTime(v: string): number {
	const t = v.trim();
	if (!t || t === '—' || t === '-') return 0;
	if (/[:.,]/.test(t)) {
		const parts = t.split(/[:.,]/).map((n) => parseInt(n, 10) || 0);
		if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
		return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
	}
	const digits = t.replace(/\D/g, '');
	if (!digits) return 0;
	return parseInt(digits, 10);
}

/** seconds → "m:ss" with no leading zero on the minutes ("0:45", "1:12", "12:04") —
 *  for a small read-out and for what VoiceOver says. Negative counts as its size. */
export function shortClock(totalSec: number): string {
	const s = Math.abs(Math.round(totalSec));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A lifted weight, as it stands in its row: "41.25", "40", "5.7". With a 1.25 kg step, one
 *  decimal called the target "41.3 kg" while the row held 41.25. */
export function exactKg(n: number | undefined | null): string {
	if (n == null) return '';
	return String(Math.round(n * 1000) / 1000);
}

/** kg number → one decimal at most (40, 12.5, 5.7): body weight and other measured values,
 *  which can come with a long tail. A set's weight is exactKg. */
export function kg(n: number | undefined | null): string {
	if (n == null) return '';
	return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
}

/** volume in kg → compact ("6.4K", "940") */
export function volK(n: number): string {
	if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
	return String(Math.round(n));
}

export function equipLabel(e: Equipment): string {
	return e.charAt(0).toUpperCase() + e.slice(1);
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** ISO → "Today" / "Yesterday" / "Sat 31 May" */
export function relativeDay(iso: string, now: Date = new Date()): string {
	const d = new Date(iso);
	const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
	if (days === 0) return 'Today';
	if (days === 1) return 'Yesterday';
	if (days > 1 && days < 7) return `${days} days ago`;
	return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** relativeDay inside a sentence: "Last trained today", not "Last trained Today". */
export function relativeDayInline(iso: string, now: Date = new Date()): string {
	const day = relativeDay(iso, now);
	if (day === 'Today') return 'today';
	if (day === 'Yesterday') return 'yesterday';
	return day;
}

/** "1 set", "2 sets" — the count with its noun, singular for exactly one. */
export function countOf(n: number, one: string, many = `${one}s`): string {
	return `${n} ${n === 1 ? one : many}`;
}

/** ISO → "15:24" */
export function hhmm(iso: string): string {
	const d = new Date(iso);
	return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** seconds → "H:MM" clock. Rounds to whole minutes and carries — never "1:60". */
export function hoursMinutes(sec: number): string {
	const m = Math.round(sec / 60);
	return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** seconds → "45 min" / "1 hr 15 min" */
export function durationLabel(sec: number): string {
	const m = Math.round(sec / 60);
	if (m < 60) return `${m} min`;
	const h = Math.floor(m / 60);
	const rem = m % 60;
	return rem ? `${h} hr ${rem} min` : `${h} hr`;
}
