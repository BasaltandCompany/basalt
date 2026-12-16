// Shared per-IP sliding-window limiter for unauthenticated public write
// endpoints (/api/p/* beacons). Same pattern as /api/contact's inline one.
// In-memory: single-node process — serverless would need a store.
// The cap exists because ip strings are client-controlled (x-forwarded-for):
// spraying unique XFFs must not grow the Map without bound.
const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 30;
const MAX_TRACKED_IPS = 5000;

const hits = new Map<string, number[]>();

export function rateLimited(ip: string): boolean {
	const now = Date.now();
	// bound memory: evict expired entries first, then drop oldest half
	if (hits.size >= MAX_TRACKED_IPS) {
		for (const [key, times] of hits) {
			const recent = times.filter((t) => now - t < WINDOW_MS);
			if (!recent.length) hits.delete(key);
			else hits.set(key, recent);
		}
		if (hits.size >= MAX_TRACKED_IPS) {
			const oldest = [...hits.entries()]
				.sort((a, b) => (a[1][0] ?? 0) - (b[1][0] ?? 0))
				.slice(0, Math.floor(MAX_TRACKED_IPS / 2));
			for (const [key] of oldest) hits.delete(key);
		}
	}
	const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
	if (recent.length >= MAX_PER_WINDOW) return true;
	recent.push(now);
	hits.set(ip, recent);
	return false;
}

/** Client IP for rate limiting. Precedence: Fly's edge proxy sets
 *  fly-client-ip to the real client IP (it overwrites client input, so it's
 *  the trusted value here); behind any other proxy chain, the RIGHTMOST xff
 *  hop is the proxy-added one (clients can set fake leading hops); "unknown"
 *  is rare in practice — the platform proxy always sets one of the two. */
export function clientIp(request: Request): string {
	return (
		request.headers.get("fly-client-ip") ||
		request.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ||
		"unknown"
	);
}
