// Shared ReviewerDeps singleton for the API routes — one env load + one
// GitHub client per process (token cache lives on the client).
import { loadEnv } from "~/lib/reviewer/env";
import { GitHub } from "~/lib/reviewer/github";
import type { ReviewerDeps } from "~/lib/reviewer/review";

let cachedDeps: ReviewerDeps | null = null;

export function reviewerDeps(): ReviewerDeps {
	cachedDeps ??= {
		env: loadEnv(),
		gh: new GitHub(process.env.REVIEWER_GITHUB_APP_ID!, (process.env.REVIEWER_GITHUB_APP_PRIVATE_KEY ?? "").replace(/\\n/g, "\n")),
	};
	return cachedDeps;
}
