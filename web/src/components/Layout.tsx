import { createMemo } from "solid-js";
import { useLocation } from "@solidjs/router";
import { For, ParentComponent, Show, createEffect, createSignal, onSettled } from "solid-js";
import Timer from "~/components/Timer";
import Brand from "~/components/Brand";
import CommandPalette from "~/components/CommandPalette";
import Toaster from "~/components/Toaster";
import { ConfirmHost } from "~/components/ConfirmDialog";
import { getDueOutreachCountQuery } from "~/lib/admin-queries";
import { useLiveQueries } from "~/lib/live-queries";

import { lazy } from "solid-js";
// start mode has no clientOnly; lazy + onSettled mount reproduces it — the
// widget renders only after hydration, so it never fights the server HTML.
const FeedbackWidget = lazy(() =>
	import("@aspectrr/feedback-widget").then((m) => ({ default: m.FeedbackWidget })),
);

// Single-path stroke icons (24×24, lucide-style) so the collapsed rail can
// show them without an icon-font dependency.
const links = [
	{ href: "/admin", label: "Dashboard", icon: "M3 3h8v8H3zM13 3h8v5h-8zM13 12h8v9h-8zM3 15h8v6H3z" },
	{ href: "/admin/email", label: "Email", icon: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6" },
	{ href: "/admin/projects", label: "Projects", icon: "M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.2 3.9A2 2 0 0 0 7.5 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z" },
	{ href: "/admin/agent-runs", label: "Agent work", icon: "M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48 2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48 2.83-2.83M9 9h6v6H9z" },
	{ href: "/admin/issues", label: "Issues", icon: "M12 8v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" },
	{ href: "/admin/users", label: "Users", icon: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" },
	{ href: "/admin/proof", label: "Client proof", icon: "M9 12l2 2 4-4M12 3l8 4v6c0 5-8 8-8 8s-8-3-8-8V7l8-4z" },
	{ href: "/admin/companies", label: "Companies", icon: "M4 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18M16 8h2a2 2 0 0 1 2 2v12M2 22h20M8 6h2M8 10h2M8 14h2M12 6h.01M12 10h.01M12 14h.01" },
	{ href: "/admin/contacts", label: "People", icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M15 3.13a4 4 0 0 1 0 7.75" },
	{ href: "/admin/quotes", label: "Quotes", icon: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5M8 9h2" },
	{ href: "/admin/meetings", label: "Meetings", icon: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" },
	{ href: "/admin/funnels", label: "Funnels", icon: "M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z" },
	{ href: "/admin/outreach", label: "Outreach", icon: "M22 2 11 13M22 2l-7 20-4-9-9-4z" },
	{ href: "/admin/campaigns", label: "Campaigns", icon: "M4 4h16v6H4zM4 14h16v6H4zM7 7h.01M7 17h.01" },
	{ href: "/admin/sequences", label: "Sequences", icon: "M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" },
	{ href: "/admin/videos", label: "Videos", icon: "M23 7l-7 5 7 5V7zM1 5h15a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" },
	{ href: "/admin/docs", label: "Docs", icon: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5zM14 2v6h6M9 13h6M9 17h6" },
	{ href: "/admin/posts", label: "Posts", icon: "M3 11l18-5v12L3 13v-2z M11.6 16.8a3 3 0 1 1-5.8-1.6" },
	{ href: "/admin/newsletters", label: "Newsletters", icon: "M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-4 0V9h2 M18 6h-6v4h6V6z" },
	{ href: "/admin/brain-requests", label: "Lead magnet requests", icon: "M12 2a7 7 0 0 0-7 7c0 2.4 1.2 4.5 3 5.7V17a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-2.3c1.8-1.2 3-3.3 3-5.7a7 7 0 0 0-7-7zM9 22h6" },
	{ href: "/admin/links", label: "Links", icon: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" },
	{ href: "/admin/prompts", label: "Prompts", icon: "M4 4h16v12H8l-4 4V4zM8 9h8M8 12h5" },
	{ href: "/admin/brain", label: "Brain", icon: "M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5M9 18h6M10 22h4" },
	{ href: "/admin/secure-shares", label: "Secure", icon: "M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5zM9 7a3 3 0 1 1 6 0v3H9V7z" },
	{ href: "/admin/api-keys", label: "API Keys", icon: "M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3" },
	{ href: "/admin/oauth", label: "OAuth Apps", icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" },
	{ href: "/admin/github", label: "GitHub App", icon: "M16 3h4a2 2 0 0 1 2 2v4M8 3H4a2 2 0 0 0-2 2v4m4 12h12a2 2 0 0 0 2-2v-4M3 15v4a2 2 0 0 0 2 2" },
	{ href: "/admin/security", label: "Security", icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4" },
	{ href: "/admin/tech", label: "Tech footprint", icon: "M4 6h16M4 12h10M4 18h7" },
];

const NavIcon: ParentComponent<{ d: string }> = (p) => (
	<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
		<path d={p.d} />
	</svg>
);

// Linear-style back/forward in the sidebar header — same history the mouse
// side buttons drive in the desktop shell. onClick only runs client-side,
// so no SSR guard needed.
const HistoryNav = () => (
	<div class="hist-nav">
		<button type="button" class="hist-btn" title="Back" aria-label="Back" onClick={() => history.back()}>
			<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<path d="m15 18-6-6 6-6" />
			</svg>
		</button>
		<button type="button" class="hist-btn" title="Forward" aria-label="Forward" onClick={() => history.forward()}>
			<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<path d="m9 18 6-6-6-6" />
			</svg>
		</button>
	</div>
);

const Layout: ParentComponent<{ user?: { id?: string; email?: string } | null }> = (props) => {
	const loc = useLocation();
	const dueOutreach = createMemo(() => getDueOutreachCountQuery(), { deferStream: true });
	useLiveQueries(); // poll /api/changes → revalidate() so agent edits appear without refresh
	// ponytail: sidebar state loads after mount — SSR always renders expanded, so
	// a saved collapse/open flashes for one frame. Move to cookies if that bugs you.
	const [collapsed, setCollapsed] = createSignal(false);
	const [mobileOpen, setMobileOpen] = createSignal(false);
	const [mounted, setMounted] = createSignal(false);
	onSettled(() => {
		if (typeof window === "undefined") return; // onSettled runs on the server too
		setCollapsed(localStorage.getItem("sidebar-collapsed") === "1");
		setMobileOpen(localStorage.getItem("sidebar-mobile-open") === "1");
		setMounted(true);
	});

	function toggleCollapsed() {
		const next = !collapsed();
		setCollapsed(next);
		localStorage.setItem("sidebar-collapsed", next ? "1" : "0");
	}

	function setMobile(open: boolean) {
		setMobileOpen(open);
		localStorage.setItem("sidebar-mobile-open", open ? "1" : "0");
	}

	function handleLogoutForm(e: Event) {
		// posthog never loads on /admin (owner traffic isn't tracked) — nothing to reset
	}

	return (
		<div class={["layout", { collapsed: collapsed(), "mobile-open": mobileOpen() }]}>
			<CommandPalette />
			<div class="mobile-topbar">
				<button
					type="button"
					class="mobile-menu"
					aria-label={mobileOpen() ? "Close menu" : "Open menu"}
					aria-expanded={mobileOpen() ? "true" : "false"}
					onClick={() => setMobile(!mobileOpen())}
				>
					<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
						<path d="M3 6h18M3 12h18M3 18h18" />
					</svg>
				</button>
				<div class="sidebar-logo-text"><Brand suffix="Portal" /></div>
			</div>
			{/* dim click-away that closes the mobile drawer (tapping outside) */}
			<div class="sidebar-backdrop" aria-hidden="true" onClick={() => setMobile(false)} />
			<aside class="sidebar">
				<button
					type="button"
					class="sidebar-collapse"
					title={collapsed() ? "Expand sidebar" : "Collapse sidebar"}
					aria-expanded={!collapsed() ? "true" : "false"}
					onClick={toggleCollapsed}
				>
					{collapsed() ? "›" : "‹"}
				</button>
				<div class="sidebar-logo">
					<div class="sidebar-logo-text">
						<Brand suffix="Portal" />
					</div>
					<HistoryNav />
				</div>
				{/* nav + footer scroll here; the logo row (and the collapse handle
				    anchored beside it) stay pinned */}
				<div class="sidebar-scroll">
					<nav class="sidebar-nav">
						<For each={links}>
							{(link) => (
								<a
								href={link.href}
								class={["nav-link", { active: link.href === "/admin" ? loc.pathname === "/admin" : loc.pathname.startsWith(link.href) }]}
								title={link.label}
								onClick={() => setMobile(false)} // drawer closes on navigation
								>
									<NavIcon d={link.icon} />
									<span class="nav-label">{link.label}</span>
									<Show when={link.href === "/admin/outreach"}>
										<span class="nav-count">{dueOutreach() ?? ""}</span>
									</Show>
								</a>
							)}
						</For>
					</nav>
					<Timer />
					<div class="sidebar-hints">
						<div><kbd>⌘K</kbd><span>commands</span></div>
						<div><kbd>g</kbd><kbd>e</kbd><span>email</span><kbd>g</kbd><kbd>d</kbd><span>docs</span></div>
					</div>
					<div class="sidebar-footer">
						<Show when={props.user?.email}>
							<div class="sidebar-email" title={props.user!.email}>{props.user!.email}</div>
						</Show>
						<div class="sidebar-footer-actions">
							<form method="post" action="/admin/logout" style={{ display: "inline" }} onSubmit={handleLogoutForm}>
								<button type="submit" title="Sign out">
									<NavIcon d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
									<span class="nav-label">Sign out</span>
								</button>
							</form>
							<Show when={mounted()}>
								<FeedbackWidget source="madcactus-dashboard" server="https://aspectrr-feedback.fly.dev" />
							</Show>
						</div>
					</div>
				</div>
			</aside>
			<main class="content">{props.children}</main>
			<Toaster />
			<ConfirmHost />
		</div>
	);
};

export default Layout;
