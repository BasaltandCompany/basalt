import type { StartMiddleware } from "@solidjs/vite-plugin";
import { createAPIHandler } from "filesystem-routing/api";
import routes from "virtual:file-routes";

// Redirect retired public URLs before the router — crawlers and analytics
// see the move (a meta-refresh page only serves 200s). 302, not 301: a
// cached-forever 301 breaks the revert path for a page that could plausibly
// return; upgrade to 301 once the retirement is certain. Trailing slash is
// stripped so /writing/ matches too ("/" keeps its slash; query strings are
// not part of pathname, so /writing?x already matches).
const redirects: Record<string, string> = {
  "/writing": "/newsletter",
};

export default [
  (event, next) => {
    const raw = new URL(event.request.url).pathname;
    const path = raw.length > 1 && raw.endsWith("/") ? raw.slice(0, -1) : raw;
    const to = redirects[path];
    if (to) return new Response(null, { status: 302, headers: { Location: to } });
    return next();
  },
  createAPIHandler(routes as never),
] satisfies StartMiddleware[];
