// Cold-server resilience: prod Fly machine autostops when idle (min_machines_running=0)
// and takes ~3-6s to boot, 502ing requests that arrive mid-boot. A transport-level
// retry heals every query and action at once — including the desktop webview, whose
// JS poll suspends when hidden, so ITS first request after idle almost always hits
// the boot window. 502/503/504 only come from the proxy (the app never processed
// the request), so retrying mutations can't double-apply a write. Network-level
// failures retry for reads too; a dropped POST is left to fail inline rather than
// risk a duplicate insert on an ambiguous timeout.
import { createSignal } from "solid-js";
import { isServer } from "@solidjs/web";

type Send = (
	address: string,
	init?: RequestInit,
	next?: (address: string, init?: RequestInit) => Promise<Response>,
) => Promise<Response>;

const RETRY_STATUS = new Set([502, 503, 504]);
const ATTEMPTS = 4;
const BACKOFF_MS = [1_000, 2_000, 3_000];

const [waking, setWaking] = createSignal(false);
export { waking };

// ponytail: fixed 1+2+3s backoff covers the ~6s boot; a server-status wake probe
// would start earlier but adds a second moving part for the same wall-clock.
export const retryingSend: Send = async (address, init, next) => {
	const send = next ?? fetch;
	for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
		if (attempt > 0) {
			setWaking(true);
			await new Promise((r) => setTimeout(r, BACKOFF_MS[attempt - 1]));
		}
		try {
			const res = await send(address, init);
			if (attempt < ATTEMPTS - 1 && RETRY_STATUS.has(res.status)) continue;
			setWaking(false);
			return res;
		} catch (e) {
			// Network-level failure: retry reads only — a POST may have landed.
			if (attempt < ATTEMPTS - 1 && (!init?.method || init.method.toUpperCase() === "GET")) continue;
			setWaking(false);
			throw e;
		}
	}
	setWaking(false);
	// Unreachable — the loop returns or throws on its last attempt.
	throw new Error("wake-retry exhausted attempts");
};

// Client graphs only: under the node/SSR condition this specifier resolves to the
// server runtime, which has no configureServerFunctionsClient. Dynamic import keeps
// the server graph clean; typing reflects the client-only shape.
if (!isServer) {
	import("@solidjs/web/server-functions").then((m) =>
		(m as unknown as { configureServerFunctionsClient: (c: { fetch: Send }) => void })
			.configureServerFunctionsClient({ fetch: retryingSend }),
	);
}
