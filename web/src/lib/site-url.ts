// Single source for the site's origin. Pure module — both email rendering and
// quote composition import it (quotes.ts must stay client-safe).
// Client (vite browser build) has no `process` — read import.meta.env there;
// bun-side scripts and SSR read process.env.
const env =
	typeof process !== "undefined"
		? process.env
		: ((import.meta as any).env ?? {});
export const SITE_URL = ((env.PUBLIC_SITE_URL ?? "https://basalt.ac") as string).replace(/\/$/, "");
