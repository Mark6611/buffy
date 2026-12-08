// The workout-music button: a Spotify link the user pastes once in Settings, opened from
// the workout screen. Nothing here talks to Spotify — no sign-in, no API, no Premium
// needed. The link is handed to iOS (Capacitor sends any off-app navigation to
// UIApplication.open), which opens it in the Spotify app when it is installed (an
// open.spotify.com link is a Universal Link) and on Spotify's web page when it is not.

const KINDS = new Set(['playlist', 'album', 'artist', 'track', 'show', 'episode']);
// Spotify ids are 22 base-62 characters; be a little lenient about the length.
const ID = /^[0-9A-Za-z]{10,40}$/;

function canonical(kind: string, id: string): string | null {
	const k = kind.toLowerCase();
	return KINDS.has(k) && ID.test(id) ? `https://open.spotify.com/${k}/${id}` : null;
}

/**
 * A pasted Spotify link as the canonical `https://open.spotify.com/<kind>/<id>`, or null
 * when it is not one. Takes what Spotify's Share → Copy link gives
 * (`https://open.spotify.com/playlist/37i9…?si=…`, sometimes with an `/intl-xx/` prefix),
 * the same without `https://`, a `spotify:playlist:…` URI, a `spotify.link/…` short link,
 * or a share message with the link somewhere inside it.
 */
export function spotifyLink(input: string | null | undefined): string | null {
	let raw = (input ?? '').trim();
	if (!raw) return null;
	// "Check out this playlist https://open.spotify.com/…": take the link out of the message
	if (/\s/.test(raw)) {
		const m = /(https?:\/\/\S+|spotify:\S+|open\.spotify\.com\/\S+|spotify\.link\/\S+)/i.exec(raw);
		if (!m) return null;
		raw = m[1];
	}
	// spotify:playlist:<id>, and the older spotify:user:<name>:playlist:<id>
	const uri = /^spotify:(?:user:[^:]+:)?([a-z]+):([0-9A-Za-z]+)$/i.exec(raw);
	if (uri) return canonical(uri[1], uri[2]);
	let url: URL;
	try {
		url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
	const host = url.hostname.toLowerCase();
	// the short links the app's share sheet makes; they redirect to the open.spotify.com page
	if (host === 'spotify.link') return /^\/[0-9A-Za-z]+$/.test(url.pathname) ? `https://spotify.link${url.pathname}` : null;
	if (host !== 'open.spotify.com' && host !== 'play.spotify.com') return null;
	// /playlist/<id>, /intl-de/playlist/<id>, /embed/playlist/<id>, /user/<name>/playlist/<id>
	const parts = url.pathname.split('/').filter(Boolean);
	for (let i = 0; i < parts.length - 1; i++) {
		if (KINDS.has(parts[i].toLowerCase())) return canonical(parts[i], parts[i + 1]);
	}
	return null;
}

/** What the link opens, for Settings: "playlist", "album"… ("link" for a short link). */
export function spotifyKind(link: string): string {
	const m = /^https:\/\/open\.spotify\.com\/([a-z]+)\//.exec(link);
	return m ? m[1] : 'link';
}
