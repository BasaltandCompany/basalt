import { Title } from "@solidjs/meta";
import { Show, createMemo, createSignal, onSettled } from "solid-js";
import { useAction } from "@solidjs/router";
import { proofReviewReturnTo } from "~/lib/portal-return";
import {
	getPortalMemberQuery,
	clientForgotPasswordAction,
	clientResetPasswordAction,
} from "~/lib/client-queries";
import { Button, Card } from "@basaltac/ui";
import Brand from "~/components/Brand";

export default function ClientResetPassword() {
	const member = createMemo(() => getPortalMemberQuery(), { deferStream: true });
	const forgot = useAction(clientForgotPasswordAction);
	const reset = useAction(clientResetPasswordAction);
	const [token, setToken] = createSignal<{
		accessToken?: string;
		tokenHash?: string;
	} | null>(null);
	const [requested, setRequested] = createSignal(false);
	const [error, setError] = createSignal("");
	const [email, setEmail] = createSignal("");
	const [returnTo, setReturnTo] = createSignal("");

	// Recovery links land here as an implicit-flow fragment
	// (#access_token=…&type=recovery) or a PKCE query (?token_hash=…) — the
	// token only exists in the browser, so capture it client-side, then strip
	// the URL so a refresh shows the plain request form.
	onSettled(() => {
		if (typeof window === "undefined") return; // onSettled runs on the server too
		const hash = new URLSearchParams(window.location.hash.slice(1));
		const query = new URLSearchParams(window.location.search);
		if (hash.get("type") === "recovery" && hash.get("access_token"))
			setToken({ accessToken: hash.get("access_token")! });
		else if (query.get("type") === "recovery" && query.get("token_hash"))
			setToken({ tokenHash: query.get("token_hash")! });
		else if (hash.get("error") || hash.get("error_description"))
			setError("This reset link is invalid or has expired. Request a new one.");
		const prefillEmail = query.get("email");
		if (prefillEmail) setEmail(prefillEmail);
		// Survives the email round trip (the recovery redirect drops params); set
		// by the login page when it sent the member here from a proof review.
		// Read-only here: the request page and the emailed-link page are two
		// separate page loads (often separate TABS — email clients), so this is
		// localStorage with an embedded expiry and only removed on final submit.
		try {
			const stored = JSON.parse(localStorage.getItem("portal-returnTo") || "null");
			const path = proofReviewReturnTo(stored?.path);
			if (path && typeof stored.exp === "number" && stored.exp > Date.now())
				setReturnTo(path);
			else if (stored) localStorage.removeItem("portal-returnTo");
		} catch {
			localStorage.removeItem("portal-returnTo");
		}
		// Strip the one-time recovery token (query or fragment) from the URL so
		// it doesn't leak via history entries or the Referer on later navigations.
		// The router re-applies its captured URL when it initializes (which can be
		// well after hydration), so strip until it STAYS stripped; the explicit
		// "#" defeats the spec's fragment-inheritance for replaceState.
		let stripTries = 0;
		const stripTimer = setInterval(() => {
			if ((!window.location.hash && !window.location.search) || ++stripTries > 60)
				return clearInterval(stripTimer);
			history.replaceState(null, "", `${window.location.pathname}${window.location.hash ? "#" : ""}`);
		}, 150);
	});

	async function handleForgot(e: Event) {
		e.preventDefault();
		setError("");
		const fd = new FormData(e.target as HTMLFormElement);
		await forgot(fd);
		setRequested(true);
	}

	async function handleReset(e: Event) {
		e.preventDefault();
		setError("");
		const fd = new FormData(e.target as HTMLFormElement);
		if (fd.get("password") !== fd.get("confirm")) {
			setError("Passwords don't match.");
			return;
		}
		// Success path throws redirect server-side; the router follows it.
		localStorage.removeItem("portal-returnTo");
		const result = await reset(fd);
		if (result?.error) setError(result.error);
	}

	return (
		<div class="login-shell">
			<Title>Reset Password — Basalt</Title>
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

				<Show when={token()}>
					<h1 class="login-title">Choose a new password</h1>
					<p class="muted" style={{ "margin-bottom": "24px", "font-size": "14px" }}>
						Pick something you don't use anywhere else.
					</p>
					<form onSubmit={handleReset}>
						<input type="hidden" name="access_token" value={token()!.accessToken ?? ""} />
						<input type="hidden" name="token_hash" value={token()!.tokenHash ?? ""} />
						<input type="hidden" name="returnTo" value={returnTo()} />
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
						<Button type="submit" style={{ width: "100%", "margin-top": "8px" }}>
							Set password & continue
						</Button>
					</form>
				</Show>

				<Show when={!token() && member()}>
					<h1 class="login-title">Change password</h1>
					<p class="muted" style={{ "margin-bottom": "24px", "font-size": "14px" }}>
						You're signed in. Pick a new password for your account.
					</p>
					<form onSubmit={handleReset}>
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
						<Button type="submit" style={{ width: "100%", "margin-top": "8px" }}>
							Update password
						</Button>
					</form>
				</Show>

				<Show when={!token() && !member() && requested()}>
					<h1 class="login-title">Check your inbox</h1>
					<p class="muted" style={{ "margin-bottom": "24px", "font-size": "14px" }}>
						If an account exists for that email, a reset link is on its way.
					</p>
					<p class="muted" style={{ "font-size": "13px" }}>
						<a href="/portal/login">Back to sign in</a>
					</p>
				</Show>

				<Show when={!token() && !member() && !requested()}>
					<h1 class="login-title">Reset your password</h1>
					<p class="muted" style={{ "margin-bottom": "24px", "font-size": "14px" }}>
						Enter your email and we'll send you a reset link.
					</p>
					<form onSubmit={handleForgot}>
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
								value={email()}
								onInput={(e) => setEmail(e.currentTarget.value)}
							/>
						</div>
						<Show when={error()}>
							<p class="login-error">{error()}</p>
						</Show>
						<Button type="submit" style={{ width: "100%", "margin-top": "8px" }}>
							Send reset link
						</Button>
					</form>
					<p class="muted" style={{ "text-align": "center", "margin-top": "12px", "font-size": "13px" }}>
						<a href="/portal/login">Back to sign in</a>
					</p>
				</Show>
			</Card>
		</div>
	);
}
