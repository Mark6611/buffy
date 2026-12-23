// What Buffy says about health data against what its code does. Apple checks both texts
// (5.1.1, 5.1.3), and both fell behind once: the permission sheet never mentioned body
// weight, and the privacy page said health data is not in iCloud while a phone's own
// iCloud Backup copies the files it is in.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const plugin = readFileSync('ios/App/App/HealthPlugin.swift', 'utf8');
const plist = readFileSync('ios/App/App/Info.plist', 'utf8');
const page = readFileSync('src/routes/privacy/+page.svelte', 'utf8').replace(/\s+/g, ' ');
const plistText = (key: string) => plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1] ?? '';

/** HealthKit identifier → how each text names it (HRV has a short and a long name). */
const NAMES: Record<string, RegExp> = {
	heartRateVariabilitySDNN: /HRV|heart-rate variability/i,
	restingHeartRate: /resting heart rate/i,
	heartRate: /heart rate/i,
	sleepAnalysis: /sleep/i,
	bodyMass: /body weight/i,
	activeEnergyBurned: /calories|active energy/i
};

describe('the health texts', () => {
	const types = [...new Set([...plugin.matchAll(/forIdentifier: \.(\w+)/g)].map((m) => m[1]))];
	const written = ['activeEnergyBurned'];

	it('know every type the plugin touches', () => {
		expect(types.sort()).toEqual(Object.keys(NAMES).sort());
	});
	it('name every type that is read, in the permission sheet and on the privacy page', () => {
		const reads = page.match(/<strong>Reads:<\/strong>(.*?)<\/li>/)?.[1] ?? '';
		for (const t of types.filter((t) => !written.includes(t))) {
			expect(plistText('NSHealthShareUsageDescription'), t).toMatch(NAMES[t]);
			expect(reads, t).toMatch(NAMES[t]);
		}
	});
	it('name what is written', () => {
		const writes = page.match(/<strong>Writes:<\/strong>(.*?)<\/li>/)?.[1] ?? '';
		for (const text of [plistText('NSHealthUpdateUsageDescription'), writes]) {
			expect(text).toMatch(/workouts/i);
			expect(text).toMatch(NAMES.activeEnergyBurned);
		}
	});
	it('say that the phone’s own backup can include it, and never that it is not in iCloud', () => {
		expect(page).toMatch(/iCloud Backup/);
		expect(page).not.toMatch(/not stored in iCloud/i);
	});
});
