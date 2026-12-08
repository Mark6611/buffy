import { describe, it, expect } from 'vitest';
import { exerciseSlug, filterCatalog, matchesExercise, normalizeName, sameExerciseName } from '$lib/exerciseSearch';
import type { Exercise } from '$lib/types';

// Real rows from the seed catalog — the point of these tests is that the way a
// person types these names actually finds them.
function ex(over: Partial<Exercise> & Pick<Exercise, 'id' | 'name'>): Exercise {
	return {
		equipment: 'machine',
		primaryMuscles: [],
		secondaryMuscles: [],
		trackingType: 'weight_reps',
		loadType: 'total',
		...over
	};
}

const latPulldown = ex({
	id: 'lat-pulldown',
	name: 'Machine Lat Pull Down Wide-Grip',
	equipment: 'machine',
	primaryMuscles: ['Lats'],
	secondaryMuscles: ['Biceps']
});
const pullups = ex({
	id: 'pullups',
	name: 'Pull-ups',
	equipment: 'bodyweight',
	primaryMuscles: ['Lats'],
	secondaryMuscles: ['Biceps'],
	loadType: 'bodyweight'
});
const bicepCurl = ex({
	id: 'bicep-curl',
	name: 'Dumbbell Bicep Curl',
	equipment: 'dumbbell',
	primaryMuscles: ['Biceps'],
	loadType: 'per_side'
});
const incBench = ex({
	id: 'inc-bench',
	name: 'Barbell Incline Bench Press',
	equipment: 'barbell',
	primaryMuscles: ['Chest'],
	secondaryMuscles: ['Triceps', 'Shoulders']
});
const chestPress = ex({
	id: 'chest-press',
	name: 'Machine Seated Chest Press',
	equipment: 'machine',
	primaryMuscles: ['Chest'],
	secondaryMuscles: ['Triceps']
});
const plank = ex({ id: 'plank', name: 'Plank', equipment: 'bodyweight', primaryMuscles: ['Abs'], trackingType: 'time_hold' });

describe('matchesExercise', () => {
	it('matches a name typed as one word when the catalog has two', () => {
		expect(matchesExercise(latPulldown, 'pulldown')).toBe(true);
		expect(matchesExercise(pullups, 'pullups')).toBe(true);
	});

	it('matches across a plural the catalog spells singular', () => {
		expect(matchesExercise(bicepCurl, 'biceps')).toBe(true); // primaryMuscles is ['Biceps'], name says "Bicep"
		expect(matchesExercise(latPulldown, 'lats')).toBe(true);
	});

	it('matches words out of order and non-adjacent', () => {
		expect(matchesExercise(incBench, 'incline press')).toBe(true); // "Incline Bench Press"
		expect(matchesExercise(incBench, 'press incline')).toBe(true);
	});

	it('searches muscle and equipment, not just the name', () => {
		expect(matchesExercise(incBench, 'chest')).toBe(true); // only via primaryMuscles
		expect(matchesExercise(chestPress, 'chest')).toBe(true); // via the name
		expect(matchesExercise(bicepCurl, 'dumbbell')).toBe(true);
		expect(matchesExercise(pullups, 'bodyweight')).toBe(true);
	});

	it('matches on a prefix, so results narrow as you type', () => {
		for (const q of ['i', 'inc', 'incl', 'incline']) expect(matchesExercise(incBench, q)).toBe(true);
	});

	it('ignores case, punctuation and stray whitespace', () => {
		expect(matchesExercise(pullups, '  PULL   UPS ')).toBe(true);
		expect(matchesExercise(latPulldown, 'wide-grip')).toBe(true);
		expect(matchesExercise(latPulldown, 'wide grip')).toBe(true);
	});

	it('keeps short words intact rather than over-stemming them', () => {
		expect(matchesExercise(plank, 'abs')).toBe(true);
	});

	it('requires every typed word to match something', () => {
		expect(matchesExercise(incBench, 'incline curl')).toBe(false);
		expect(matchesExercise(bicepCurl, 'barbell curl')).toBe(false); // it's a dumbbell curl
	});

	it('returns no false positives for an unrelated query', () => {
		expect(matchesExercise(plank, 'squat')).toBe(false);
		expect(matchesExercise(chestPress, 'deadlift')).toBe(false);
	});

	it('matches everything on an empty or whitespace-only query', () => {
		for (const q of ['', '   ', '-']) {
			expect(matchesExercise(plank, q)).toBe(true);
			expect(matchesExercise(incBench, q)).toBe(true);
		}
	});
});

describe('sameExerciseName', () => {
	it('ignores case, punctuation and spacing', () => {
		expect(sameExerciseName('Pull-Ups', 'pull ups')).toBe(true);
		expect(sameExerciseName('Plank', ' plank ')).toBe(true);
	});

	it('does not collapse genuinely different names', () => {
		expect(sameExerciseName('Plank', 'Side Plank')).toBe(false);
		expect(sameExerciseName('Bicep Curl', 'Bicep Curls')).toBe(false); // a deliberate variant name stands
	});

	it('never reports a match for an empty name', () => {
		expect(sameExerciseName('', '')).toBe(false);
		expect(sameExerciseName('  ', 'Plank')).toBe(false);
	});
});

describe('normalizeName', () => {
	it('collapses punctuation runs to single spaces', () => {
		expect(normalizeName('Machine Lat Pull Down Wide-Grip')).toBe('machine lat pull down wide grip');
		expect(normalizeName('  Concept2  Rower!! ')).toBe('concept2 rower');
	});

	it('keeps letters of every script, with their combining marks', () => {
		// Thai vowel/tone marks are \p{M}: dropping them split one word into pieces
		expect(normalizeName('ดัมเบล เพรส')).toBe('ดัมเบล เพรส');
		expect(normalizeName('  ดัมเบล--เพรส! ')).toBe('ดัมเบล เพรส');
		expect(normalizeName('Développé Couché')).toBe('développé couché');
		// the same accent typed precomposed or as e + combining accent
		expect(normalizeName('Café')).toBe(normalizeName('Café'));
	});
});

// A non-Latin query used to normalize to '' — the "match everything" query.
describe('non-Latin names', () => {
	const thaiPress = ex({ id: 'th-press', name: 'ดัมเบล เพรส', equipment: 'dumbbell', primaryMuscles: ['Chest'] });
	const thaiRow = ex({ id: 'th-row', name: 'บาร์เบล โรว์', equipment: 'barbell', primaryMuscles: ['Back'] });

	it('a Thai query narrows the catalog instead of matching all of it', () => {
		const all = [chestPress, plank, thaiPress, thaiRow];
		expect(filterCatalog(all, 'All', 'เพรส')).toEqual([thaiPress]);
		expect(filterCatalog(all, 'All', 'ดัม')).toEqual([thaiPress]); // a prefix, as you type
		expect(filterCatalog(all, 'All', 'สควอท')).toEqual([]);
		expect(matchesExercise(plank, 'เพรส')).toBe(false);
	});

	it('finds a word inside an unspaced Thai name', () => {
		const unspaced = ex({ id: 'th-2', name: 'ดัมเบลเพรส' });
		expect(matchesExercise(unspaced, 'เพรส')).toBe(true);
	});

	it('flags two Thai names that are the same, and only those', () => {
		expect(sameExerciseName('ดัมเบล เพรส', ' ดัมเบล  เพรส ')).toBe(true);
		expect(sameExerciseName('ดัมเบล เพรส', 'บาร์เบล โรว์')).toBe(false);
	});
});

describe('exerciseSlug', () => {
	it('is unchanged for plain Latin names', () => {
		expect(exerciseSlug('Incline Press')).toBe('incline-press');
		expect(exerciseSlug('  Pull-Ups (wide) ')).toBe('pull-ups-wide');
		expect(exerciseSlug('Concept2 Rower')).toBe('concept2-rower');
	});

	it('drops accents instead of whole letters', () => {
		expect(exerciseSlug('Développé couché')).toBe('developpe-couche');
	});

	it('never comes out empty, so an id is never a bare "-xxxx"', () => {
		expect(exerciseSlug('ดัมเบล เพรส')).toBe('custom');
		expect(exerciseSlug('!!!')).toBe('custom');
		expect(exerciseSlug('Leg Press เครื่อง')).toBe('leg-press');
	});
});

// The picker's row predicate. The "All" chip cases are the ones that shipped
// broken: the combined boolean compiled with its parentheses stripped, so under
// "All" every row passed and typing did nothing. See filterCatalog's comment.
describe('filterCatalog', () => {
	const all = [chestPress, latPulldown, plank, incBench, bicepCurl, pullups];

	it('narrows by free text under the default "All" chip', () => {
		expect(filterCatalog(all, 'All', 'bench')).toEqual([incBench]);
	});

	it('returns nothing for a query nothing matches — the picker then shows its empty state', () => {
		expect(filterCatalog(all, 'All', 'zzzzqqq')).toEqual([]);
	});

	it('applies the equipment chip on its own and together with a query', () => {
		expect(filterCatalog(all, 'Machine', '')).toEqual([latPulldown, chestPress]);
		expect(filterCatalog(all, 'Machine', 'zzzzqqq')).toEqual([]);
		expect(filterCatalog(all, 'Barbell', 'bench')).toEqual([incBench]);
	});

	it('sorts case-insensitively so a lowercase custom name lands among its neighbours', () => {
		const custom = ex({ id: 'front-squat', name: 'front squat', equipment: 'barbell' });
		const names = filterCatalog([plank, custom, incBench], 'All', '').map((e) => e.name);
		expect(names).toEqual(['Barbell Incline Bench Press', 'front squat', 'Plank']);
	});
});
