import { Title } from "@solidjs/meta";
import { Show, Errored, Loading } from "solid-js";
import "./app.css";
import { httpStatus, isServer } from "@solidjs/web";
import { waking } from "~/lib/wake-retry";
import { paths, Router } from "./router";

// Transient-failure recovery: the desktop webview (and any long-lived tab)
// hits client errors a reload fixes — a deploy swapped the chunk hashes under
// a running session, or the Fly machine was cold when a request fired and
// returned a 502. One silent reload on ANY boundary error; the 30s guard
// keeps a genuine bug from reload-looping — after it, the fallback shows with
// the actual error message.
function hardReloadOnce(): boolean {
	if (isServer) return false;
	try {
		const at = Number(sessionStorage.getItem("chunk-reload-at") ?? 0);
		if (Date.now() - at < 30_000) return false;
		sessionStorage.setItem("chunk-reload-at", String(Date.now()));
	} catch {
		return false; // storage blocked — show the fallback instead of looping
	}
	return true;
}

// Deploy watcher: the desktop app is a launch-at-login tray app whose
// webview keeps executing the bundle it booted with — deploys never reached
// a running session, so every crash fix "still" fired for days afterwards.
// The prerendered "/" gets a fresh Last-Modified per deploy (built in-image);
// poll it and one reload picks up the new bundle. Dev SSR has no
// Last-Modified → inert.
const DEPLOY_POLL_MS = 60_000;
if (!isServer) {
	let deployStamp = "";
	const checkDeploy = async () => {
		try {
			const res = await fetch("/", { method: "HEAD", cache: "no-store" });
			const lm = res.headers.get("last-modified") ?? "";
			if (!lm) return; // dev: no static Last-Modified, never baseline
			if (deployStamp && lm !== deployStamp && hardReloadOnce()) location.reload();
			deployStamp = lm;
		} catch {
			// offline/proxy flap — retry next tick
		}
	};
	setInterval(checkDeploy, DEPLOY_POLL_MS);
	checkDeploy();
}


export default function App() {
	return (
		<>
			{/* Retry-in-flight pill — cold-server retries can take a few seconds; */}
			{/* without it the app just looks frozen. */}
			<Show when={waking()}>
				<div
					style="position:fixed;top:12px;right:12px;z-index:9999;padding:6px 12px;border-radius:6px;background:#1a1a1a;color:#eee;font-size:13px;opacity:0.9;box-shadow:0 2px 8px rgb(0 0 0 / 0.3)"
				>
					Server waking…
				</div>
			</Show>
			<Errored
			fallback={(error) => {
				console.error(error());
				httpStatus(500);
				const e = error() as Error | null;
				if (!isServer && hardReloadOnce()) location.reload();
				return (
					<span style="font-size:1.5em;text-align:center;position:fixed;left:0;bottom:55%;width:100%">
						{isServer ? "500 | Internal Server Error" : "Error | Uncaught Client Exception"}
						{!isServer && e?.message ? (
							// The desktop app has no devtools — the message is the diagnosis.
							<span style={{ display: "block", "font-size": "0.5em", opacity: 0.7 }}>{e.message}</span>
						) : null}
					</span>
				);
			}}
		>
			<Router>
				{(props) => (
					<>
						<Title>Basalt &amp; Company</Title>
						<Loading fallback={<main>Loading…</main>}>{props.children}</Loading>
					</>
				)}
			</Router>
			</Errored>
		</>
	);
}
