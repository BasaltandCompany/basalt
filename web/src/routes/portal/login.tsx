import { Title } from "@solidjs/meta";

import { Show, createSignal, onSettled } from "solid-js";
import { useAction } from "@solidjs/router";
import {
	clientLoginAction,
	setInvitePasswordAction,
} from "~/lib/client-queries";
import { Button, Card } from "@basaltac/ui";
import Brand from "~/components/Brand";
import { proofReviewReturnTo } from "~/lib/portal-return";

export default function ClientLogin() {
	const login = useAction(clientLoginAction);
	const setPassword = useAction(setInvitePasswordAction);
	const [error, setError] = createSignal("");
	const [invite, setInvite] = createSignal<{
		accessToken?: string;
		tokenHash?: string;
	} | null>(null);
	const [linkExpired, setLinkExpired] = createSignal(false);
	const [returnTo, setReturnTo] = createSignal("");
	const [needsSetup, setNeedsSetup] = createSignal(false);
	const [setupEmail, setSetupEmail] = createSignal("");

	// Invite emails land on /portal/login#access_token=…&type=invite — the
	// implicit-flow token only exists in the fragment, so the server never sees
	// it. Capture it here, then strip the URL so a refresh returns to the plain
	// sign-in form (re-click the email link to re-enter setup).
	onSettled(() => {
		if (typeof window === "undefined") return; // onSettled runs on the server too
		const hash = new URLSearchParams(window.location.hash.slice(1));
		const query = new URLSearchParams(window.location.search);
		const proofPath = proofReviewReturnTo(query.get("returnTo"));
		setReturnTo(proofPath ?? "");
		if (hash.get("type") === "invite" && hash.get("access_token"))
			setInvite({ accessToken: hash.get("access_token")! });
		else if (query.get("type") === "invite" && query.get("token_hash"))
			setInvite({ tokenHash: query.get("token_hash")! });
		else if (hash.get("error") || hash.get("error_description"))
			setLinkExpired(true);
		// Strip the one-time invite token (query or fragment) from the URL.
		// The router re-applies its captured URL when it initializes (which can be
		// well after hydration), so strip until the URL MATCHES the intended clean
		// one (returnTo preserved, nothing else); the explicit "#" defeats the
		// spec's fragment-inheritance for replaceState.
		const cleanUrl = proofPath ? `${window.location.pathname}?returnTo=${encodeURIComponent(proofPath)}` : window.location.pathname;
		let stripTries = 0;
		const stripTimer = setInterval(() => {
			const now = window.location.pathname + window.location.search + window.location.hash;
			const want = `${cleanUrl}${window.location.hash ? "#" : ""}`;
			if (now === want || ++stripTries > 60)
				return clearInterval(stripTimer);
			history.replaceState(null, "", want);
		}, 150);
	});

	async function handleSubmit(e: Event) {
		e.preventDefault();
		setError("");
		setNeedsSetup(false);
		const fd = new FormData(e.target as HTMLFormElement);
		const result = await login(fd);
		if (result?.error) {
			setError(result.error);
			if ("needsSetup" in result && result.needsSetup) {
				setNeedsSetup(true);
				setSetupEmail(String(fd.get("email") || ""));
				// The setup link's redirect drops query params, so carry returnTo
				// through the email round trip client-side instead.
				if (returnTo())
					localStorage.setItem(
						"portal-returnTo",
						JSON.stringify({ path: returnTo(), exp: Date.now() + 15 * 60_000 }),
					);
			}
		}
	}

	async function handleSetPassword(e: Event) {
		e.preventDefault();
		setError("");
		const fd = new FormData(e.target as HTMLFormElement);
		if (fd.get("password") !== fd.get("confirm")) {
			setError("Passwords don't match.");
			return;
		}
		// Success path throws redirect("/portal") server-side; the router follows it.
		const result = await setPassword(fd);
		if (result?.error) setError(result.error);
	}

	return (
		<div class="login-shell">
			<Title>Client Login — Basalt</Title>
			<Card style={{
					width: "100%",
					"max-width": "400px",
					padding: "40px",
					"margin": "20px",
				}}>
				<div class="login-brand">
					<div class="login-brand-name"><Brand /></div>
					<div class="login-brand-sub">Client Portal</div>
				</div>

				<Show when={invite()}>
					<h1 class="login-title">Set your password</h1>
					<p class="muted" style={{ "margin-bottom": "24px", "font-size": "14px" }}>
						You've been invited to the client portal. Choose a password to activate your account.
					</p>
					<form onSubmit={handleSetPassword}>
						<input type="hidden" name="access_token" value={invite()!.accessToken ?? ""} />
						<input type="hidden" name="token_hash" value={invite()!.tokenHash ?? ""} />
						<div class="form-group">
							<label for="new-password">New password</label>
							<input
								type="password"
								id="new-password"
								name="password"
								required
								minlength="6"
								autocomplete="new-password"
								placeholder="At least 6 characters"
							/>
						</div>
						<div class="form-group">
							<label for="confirm-password">Confirm password</label>
							<input
								type="password"
								id="confirm-password"
								name="confirm"
								required
								minlength="6"
								autocomplete="new-password"
								placeholder="••••••••"
							/>
						</div>
						<Show when={error()}>
							<p class="login-error">{error()}</p>
						</Show>
						<Button type="submit"  style={{ width: "100%", "margin-top": "8px" }}>
							Set password & continue
						</Button>
					</form>
				</Show>

				<Show when={linkExpired()}>
					<h1 class="login-title">Invite link expired</h1>
					<p class="muted" style={{ "margin-bottom": "24px", "font-size": "14px" }}>
						This invite link is invalid or has expired. Ask us to resend the invite email.
					</p>
					<Show when={error()}>
						<p class="login-error">{error()}</p>
					</Show>
				</Show>

				<Show when={!invite() && !linkExpired()}>
					<h1 class="login-title">Sign in</h1>
					<p class="muted" style={{ "margin-bottom": "24px", "font-size": "14px" }}>
						Access your project documents, invoices, and status.
					</p>
					<form onSubmit={handleSubmit}>
						<input type="hidden" name="returnTo" value={returnTo()} />
						<div class="form-group">
							<label for="email">Email</label>
							<input
								type="email"
								id="email"
								name="email"
								required
								autocomplete="email"
								placeholder="you@company.com"
								spellcheck={false}
							/>
						</div>
						<div class="form-group">
							<label for="password">Password</label>
							<input
								type="password"
								id="password"
								name="password"
								required
								autocomplete="current-password"
								placeholder="••••••••"
							/>
						</div>
						<Show when={error()}>
							<p class="login-error">{error()}</p>
						</Show>
						<Show when={needsSetup()}>
							<p class="muted" style={{ "margin": "0 0 8px", "font-size": "13px" }}>
								Set one up now — we'll email you a link.
							</p>
							<Button
								type="button"
								as="a"
								href={`/portal/reset-password?email=${encodeURIComponent(setupEmail())}`}
								style={{ width: "100%", "margin-bottom": "8px" }}
							>
								Set up your password
							</Button>
						</Show>
						<Button type="submit"  style={{ width: "100%", "margin-top": "8px" }}>
							Sign in
						</Button>
					</form>
					<p class="muted" style={{ "text-align": "center", "margin-top": "12px", "font-size": "13px" }}>
						<a href="/portal/reset-password">Forgot password?</a>
					</p>
				</Show>
			</Card>
		</div>
	);
}
