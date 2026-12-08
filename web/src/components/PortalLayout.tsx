
import { For, ParentComponent, Show, createEffect } from "solid-js";
import { useLocation } from "@solidjs/router";
import Toaster from "~/components/Toaster";
import { useLiveQueries } from "~/lib/live-queries";
import { ConfirmHost } from "~/components/ConfirmDialog";
import Brand from "~/components/Brand";
import { createMemo } from "solid-js";
import { getImpersonatingQuery } from "~/lib/impersonation";
import { SIGNAL_RED } from "~/brand/logo";

const links = [
	{ href: "/portal", label: "Overview" },
	{ href: "/portal/value", label: "Value" },
	{ href: "/portal/security", label: "Security" },
	{ href: "/portal/documents", label: "Documents" },
	{ href: "/portal/quotes", label: "Quotes" },
	{ href: "/portal/invoices", label: "Invoices" },
	{ href: "/portal/api-keys", label: "API Keys" },
];

const PortalLayout: ParentComponent<{ user?: { id?: string; name?: string; email?: string } | null }> = (props) => {
	useLiveQueries("/api/portal/changes"); // poll the portal feed → revalidate() so deliverable/project changes appear without refresh
	const loc = useLocation();
	// Identify user in PostHog once loaded
	createEffect(
		() => props.user,
		(u) => {
			if (u?.id) (window as any).posthog?.identify?.(u.id, { email: u.email });
		},
	);

	function handleLogoutForm(e: Event) {
		(window as any).posthog?.reset?.();
	}
	const impersonating = createMemo(() => getImpersonatingQuery());

	return (
		<>
			<Show when={impersonating()}>
				<div
					style={{
						background: SIGNAL_RED,
						color: "#fff",
						padding: "8px 20px",
						"font-size": "13px",
						display: "flex",
						"justify-content": "space-between",
						"align-items": "center",
						gap: "12px",
					}}
				>
					<span>
						Impersonation — viewing the portal as {props.user?.name || props.user?.email || "a client member"}
					</span>
					<form method="post" action="/portal/stop-impersonating">
						<button
							type="submit"
							style={{ background: "transparent", color: "#fff", border: "1px solid rgba(255,255,255,0.5)", padding: "3px 10px", cursor: "pointer" }}
						>
							Exit impersonation
						</button>
					</form>
				</div>
			</Show>
			<div class="layout">
			<aside class="sidebar">
				<div class="sidebar-logo">
					<div class="sidebar-logo-text">
						<Brand suffix="Client Portal" />
					</div>
				</div>
				<nav class="sidebar-nav">
					<For each={links}>
						{(link) => (
							<a
							href={link.href}
							class={["nav-link", { active: link.href === "/portal" ? loc.pathname === "/portal" : loc.pathname.startsWith(link.href) }]}
							>
								{link.label}
							</a>
						)}
					</For>
				</nav>
				<div class="sidebar-footer">
					<Show when={props.user?.name}>
						<div style={{ "margin-bottom": "4px" }}>{props.user!.name}</div>
					</Show>
					<Show when={props.user?.email}>
						<div style={{ "font-size": "12px", opacity: "0.6", "margin-bottom": "8px" }}>
							{props.user!.email}
						</div>
					</Show>
					<form method="post" action="/portal/logout" style={{ display: "inline" }} onSubmit={handleLogoutForm}>
						<button type="submit">Sign out</button>
					</form>
				</div>
			</aside>
			<main class="content">{props.children}</main>
			<Toaster />
			<ConfirmHost />
		</div>
		</>
	);
};

export default PortalLayout;
