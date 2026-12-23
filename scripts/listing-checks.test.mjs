import { describe, expect, it } from 'vitest';
import { listingFindings, unansweredAgeRating } from './listing-checks.mjs';

const shots = (...sums) => sums.map((checksum) => ({ state: 'COMPLETE', checksum }));
const loc = (over = {}) => ({
	locale: 'en-US',
	whatsNew: '• Gyms',
	sets: [
		{ type: 'APP_IPHONE_65', shots: shots('a', 'b') },
		{ type: 'APP_IPAD_PRO_3GEN_129', shots: shots('c', 'd') }
	],
	...over
});

describe('listingFindings', () => {
	it('passes a version with notes and both sets of new pictures', () => {
		const old = loc({ sets: [{ type: 'APP_IPHONE_65', shots: shots('x') }] });
		const r = listingFindings({ target: '1.6', localizations: [loc()], live: [old] });
		expect(r.blockers).toEqual([]);
		expect(r.warnings).toEqual([]);
		expect(r.ok).toHaveLength(3);
	});
	it('blocks on missing or blank notes', () => {
		for (const whatsNew of [null, undefined, '', '  \n'])
			expect(listingFindings({ target: '1.6', localizations: [loc({ whatsNew })] }).blockers).toEqual(['v1.6 en-US: release notes are empty']);
	});
	it('blocks on a missing, an empty and a half-uploaded set', () => {
		const sets = [{ type: 'APP_IPHONE_65', shots: [...shots('a'), { state: 'UPLOAD_COMPLETE', checksum: 'b' }] }];
		expect(listingFindings({ target: '1.6', localizations: [loc({ sets })] }).blockers).toEqual([
			'v1.6 en-US APP_IPHONE_65: 1 of 2 screenshots are not COMPLETE',
			'v1.6 en-US APP_IPAD_PRO_3GEN_129: no screenshots'
		]);
		expect(listingFindings({ target: '1.6', localizations: [loc({ sets: [{ type: 'APP_IPHONE_65', shots: [] }] })] }).blockers).toHaveLength(2);
	});
	it('points out pictures copied forward from the version on sale, without blocking', () => {
		const r = listingFindings({ target: '1.6', localizations: [loc()], live: [loc({ sets: [{ type: 'APP_IPHONE_65', shots: shots('a', 'z') }] })] });
		expect(r.blockers).toEqual([]);
		expect(r.warnings).toHaveLength(1);
		expect(r.warnings[0]).toContain('APP_IPHONE_65: 1 of 2 screenshots are the ones on sale now');
	});
	it('blocks when the version has no localization at all', () => {
		expect(listingFindings({ target: '1.6', localizations: [] }).blockers).toHaveLength(1);
	});
});

describe('unansweredAgeRating', () => {
	it('names every null that is a question', () => {
		// the live declaration as read on 2026-12-23, shortened
		expect(
			unansweredAgeRating({
				gambling: false,
				datingAndRelationships: null,
				kidsAgeBand: null,
				sharedLocation: null,
				socialMedia: false,
				socialMediaAgeRestricted: null,
				gracRatingClassificationNumber: null,
				developerAgeRatingInfoUrl: null
			})
		).toEqual(['datingAndRelationships', 'sharedLocation']);
	});
	it('asks for a follow-up only when its parent applies', () => {
		expect(unansweredAgeRating({ socialMedia: true, socialMediaAgeRestricted: null })).toEqual(['socialMediaAgeRestricted']);
		expect(unansweredAgeRating({ socialMedia: null, socialMediaAgeRestricted: null })).toEqual(['socialMedia', 'socialMediaAgeRestricted']);
		expect(unansweredAgeRating(undefined)).toEqual([]);
	});
});
