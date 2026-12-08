import { describe, expect, it } from 'vitest';
import { spotifyKind, spotifyLink } from './spotify';

const ID = '37i9dQZF1DX76Wlfdnj7AP';
const PLAYLIST = `https://open.spotify.com/playlist/${ID}`;

describe('spotifyLink', () => {
	it('takes what Share → Copy link gives, without the tracking query', () => {
		expect(spotifyLink(`https://open.spotify.com/playlist/${ID}?si=a1b2c3d4e5f6`)).toBe(PLAYLIST);
		expect(spotifyLink(`  ${PLAYLIST}  `)).toBe(PLAYLIST);
	});
	it('drops the region prefix and the embed / user path forms', () => {
		expect(spotifyLink(`https://open.spotify.com/intl-de/playlist/${ID}`)).toBe(PLAYLIST);
		expect(spotifyLink(`https://open.spotify.com/embed/playlist/${ID}`)).toBe(PLAYLIST);
		expect(spotifyLink(`https://open.spotify.com/user/someone/playlist/${ID}`)).toBe(PLAYLIST);
		expect(spotifyLink(`https://play.spotify.com/playlist/${ID}`)).toBe(PLAYLIST);
	});
	it('takes the link without https://, and a spotify: URI', () => {
		expect(spotifyLink(`open.spotify.com/playlist/${ID}`)).toBe(PLAYLIST);
		expect(spotifyLink(`spotify:playlist:${ID}`)).toBe(PLAYLIST);
		expect(spotifyLink(`spotify:user:someone:playlist:${ID}`)).toBe(PLAYLIST);
	});
	it('takes albums, artists, songs and podcasts too', () => {
		expect(spotifyLink(`https://open.spotify.com/album/${ID}`)).toBe(`https://open.spotify.com/album/${ID}`);
		expect(spotifyLink(`spotify:artist:${ID}`)).toBe(`https://open.spotify.com/artist/${ID}`);
		expect(spotifyLink(`https://open.spotify.com/track/${ID}`)).toBe(`https://open.spotify.com/track/${ID}`);
		expect(spotifyLink(`https://open.spotify.com/show/${ID}`)).toBe(`https://open.spotify.com/show/${ID}`);
	});
	it('keeps a share-sheet short link as it is', () => {
		expect(spotifyLink('https://spotify.link/AbC123xyz')).toBe('https://spotify.link/AbC123xyz');
		expect(spotifyLink('https://spotify.link/AbC123xyz?x=1')).toBe('https://spotify.link/AbC123xyz');
	});
	it('finds the link inside a pasted share message', () => {
		expect(spotifyLink(`Check out this playlist on Spotify: ${PLAYLIST}?si=abc`)).toBe(PLAYLIST);
	});
	it('refuses anything that is not a Spotify link', () => {
		for (const bad of [
			'',
			'   ',
			null,
			undefined,
			'hello',
			'https://example.com/playlist/' + ID,
			'https://open.spotify.com.evil.example/playlist/' + ID,
			'https://evil.example/?u=open.spotify.com/playlist/' + ID,
			'javascript:alert(1)',
			'spotify:playlist:not-an-id!',
			'https://open.spotify.com/',
			'https://open.spotify.com/playlist/',
			'https://open.spotify.com/search/' + ID,
			'ftp://open.spotify.com/playlist/' + ID,
			'https://spotify.link/'
		])
			expect(spotifyLink(bad), String(bad)).toBeNull();
	});
	it('reads back what it wrote (a stored link stays valid)', () => {
		expect(spotifyLink(spotifyLink(`spotify:album:${ID}`))).toBe(`https://open.spotify.com/album/${ID}`);
	});
});

describe('spotifyKind', () => {
	it('names what the link opens', () => {
		expect(spotifyKind(PLAYLIST)).toBe('playlist');
		expect(spotifyKind(`https://open.spotify.com/album/${ID}`)).toBe('album');
		expect(spotifyKind('https://spotify.link/AbC123xyz')).toBe('link');
	});
});
