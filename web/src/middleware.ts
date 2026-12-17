import type { StartMiddleware } from "@solidjs/vite-plugin";
import { createAPIHandler } from "filesystem-routing/api";
import routes from "virtual:file-routes";

// Redirect retired public URLs before the router — crawlers and analytics
// see the move (a meta-refresh page only serves 200s). 302, not 301: a
// cached-forever 301 breaks the revert path for a page that could plausibly
// return; upgrade to 301 once the retirement is certain. Trailing slash is
// stripped so /writing/ matches too ("/" keeps its slash); the query string
// is preserved so attribution params survive the hop. GET/HEAD only: a POST
// here is a bot, and 302-on-POST is undefined behavior territory.
const redirects: Record<string, string> = {
  "/writing": "/newsletter",
};

export default [
  (event, next) => {
    const method = event.request.method;
    if (method !== "GET" && method !== "HEAD") return next();
    const url = new URL(event.request.url);
    const path = url.pathname.length > 1 && url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
    const to = redirects[path];
    if (to) return new Response(null, { status: 302, headers: { Location: to + url.search } });
    return next();
  },
  createAPIHandler(routes as never),
] satisfies StartMiddleware[];
