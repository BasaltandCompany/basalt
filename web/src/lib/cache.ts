// Server-side TTL cache for work that repeats across requests and users
// (external API lookups, expensive read-only computations). Per-request and
// per-navigation caching is already @solidjs/router's query()/revalidate() —
// this module covers only what that can't see. Never cache per-user data.
type Entry = { at: number; done: boolean; value: Promise<unknown> };

const MAX_ENTRIES = 1000;
const store = new Map<string, Entry>();

/** Dedupes concurrent calls to fn and caches its result for ttlMs (measured
 * from call start). A rejection is never cached — the entry evicts so the
 * next caller retries instead of replaying the error for the whole TTL. */
export function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
	const hit = store.get(key);
	if (hit && (!hit.done || Date.now() - hit.at < ttlMs)) return hit.value as Promise<T>;
	const value: Promise<T> = fn();
	void value.then(
		() => {
			const e = store.get(key);
			if (e?.value === value) e.done = true;
		},
		() => {
			if (store.get(key)?.value === value) store.delete(key);
		},
	);
	store.set(key, { at: Date.now(), done: false, value });
	// Size guard: if the map has grown large, sweep settled entries past their TTL.
	if (store.size > MAX_ENTRIES) for (const [k, e] of store) if (e.done && Date.now() - e.at >= ttlMs) store.delete(k);
	return value;
}
