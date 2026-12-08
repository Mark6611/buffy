// Single home for id generation, so a future change (prefixed ids, fallback for
// non-secure contexts) happens in one place instead of at every call site.

export function newId(): string {
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	// iOS 15.0–15.3: randomUUID arrived in 15.4. The same RFC 4122 version-4 id, from
	// getRandomValues (iOS 11+).
	const b = crypto.getRandomValues(new Uint8Array(16));
	b[6] = (b[6] & 0x0f) | 0x40;
	b[8] = (b[8] & 0x3f) | 0x80;
	const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
