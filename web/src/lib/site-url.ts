// Single source for the site's origin. Pure module — both email rendering and
// quote composition import it (quotes.ts must stay client-safe).
export const SITE_URL = (process.env.PUBLIC_SITE_URL?.replace(/\/$/, "") ?? "https://basalt.ac") as string;
