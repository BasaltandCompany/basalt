import type { StartMiddleware } from "@solidjs/vite-plugin";
import { createAPIHandler } from "filesystem-routing/api";
import routes from "virtual:file-routes";

// 301 for retired public URLs — crawlers and analytics see the move (a
// meta-refresh page only serves 200s). Map grows as pages retire.
const redirects: Record<string, string> = {
  "/writing": "/newsletter",
};

export default [
  (event, next) => {
    const to = redirects[new URL(event.request.url).pathname];
    if (to) return new Response(null, { status: 301, headers: { Location: to } });
    return next();
  },
  createAPIHandler(routes as never),
] satisfies StartMiddleware[];
