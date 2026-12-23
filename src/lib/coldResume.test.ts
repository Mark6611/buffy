import { describe, expect, it } from 'vitest';
import { landsOnHomeCold } from '$lib/coldResume';

describe('landsOnHomeCold', () => {
	it('is true for the home screen on a cold launch, in a browser and in the iOS app', () => {
		expect(landsOnHomeCold('enter', new URL('http://localhost:4173/').pathname)).toBe(true);
		// the app's own first URL: a scheme the URL standard gives no "/" to
		expect(new URL('capacitor://localhost').pathname).toBe('');
		expect(landsOnHomeCold('enter', new URL('capacitor://localhost').pathname)).toBe(true);
		expect(landsOnHomeCold('enter', new URL('capacitor://localhost/').pathname)).toBe(true);
	});
	it('leaves every other destination alone', () => {
		expect(landsOnHomeCold('enter', '/history/abc')).toBe(false);
		expect(landsOnHomeCold('enter', '/workout')).toBe(false);
	});
	it('is only about the first navigation', () => {
		for (const type of ['goto', 'link', 'popstate']) expect(landsOnHomeCold(type, '/')).toBe(false);
	});
});
