// GitHub App API client: webhook signature verification, app JWT →
// installation tokens, PR diff/meta/instructions fetch, review posting.
// The app JWT is hand-rolled (RS256 via node crypto) — no jose dependency
// for four lines.
import { createHmac, createSign, timingSafeEqual } from "node:crypto";

export function verifySignature(secret: string, raw: string, header: string | null): boolean {
	if (!header?.startsWith("sha256=")) return false;
	const expected = createHmac("sha256", secret).update(raw).digest("hex");
	const given = header.slice(7);
	const a = Buffer.from(expected, "hex");
	const b = Buffer.from(given, "hex");
	return a.length === b.length && timingSafeEqual(a, b);
}

/** Webhook payload types — only the fields we touch. */
export type PullRequestEvent = {
	action: string;
	pull_request: {
		id: number;
		number: number;
		title: string;
		state: string;
		draft?: boolean;
		merged?: boolean;
		html_url: string;
		body: string | null;
		user?: { login?: string };
		head: { ref: string; sha: string };
		base: { ref: string };
	};
	repository: { full_name: string; owner?: { login: string } };
	installation?: { id: number };
};

export type IssueCommentEvent = {
	action: string;
	comment: { body: string; user?: { login?: string } };
	issue: { id: number; number: number; pull_request?: unknown };
	repository: { full_name: string };
	installation?: { id: number };
};

export type InstallationEvent = {
	action: string;
	installation: { id: number; account?: { login?: string } };
};

export type PrMeta = {
	id: number;
	title: string;
	body: string | null;
	author: string;
	authorIsBot: boolean;
	headSha: string;
	headRef: string;
	headRepo: string | null; // null or ≠ base repo → fork
	baseRef: string;
	mergeableState: string; // "dirty" = conflicts with base
	additions: number;
	deletions: number;
	changedFiles: number;
	draft: boolean;
};

export type CheckSuiteEvent = {
	action: string;
	check_suite: {
		conclusion: string | null;
		head_sha?: string;
		pull_requests?: Array<{ number: number; base?: { ref: string }; head?: { ref: string } }>;
	};
	repository: { full_name: string };
	installation?: { id: number };
};

const API = "https://api.github.com";

export class GitHub {
	private tokenCache = new Map<number, { token: string; exp: number }>();

	constructor(
		private appId: string,
		private privateKeyPem: string,
	) {}

	private async appJwt(): Promise<string> {
		const b64u = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
		const header = b64u({ alg: "RS256", typ: "JWT" });
		const now = Math.floor(Date.now() / 1000);
		const payload = b64u({ iss: this.appId, iat: now - 30, exp: now + 540 });
		const sig = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(this.privateKeyPem).toString("base64url");
		return `${header}.${payload}.${sig}`;
	}

	/** Installation token, cached until 4 min before expiry. */
	async installToken(installationId: number): Promise<string> {
		const cached = this.tokenCache.get(installationId);
		if (cached && cached.exp > Date.now() + 4 * 60 * 1000) return cached.token;
		const res = await fetch(`${API}/app/installations/${installationId}/access_tokens`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${await this.appJwt()}`,
				Accept: "application/vnd.github+json",
			},
		});
		if (!res.ok) throw new Error(`install token failed: ${res.status} ${await res.text()}`);
		const json = (await res.json()) as { token: string; expires_at: string };
		this.tokenCache.set(installationId, { token: json.token, exp: Date.parse(json.expires_at) });
		return json.token;
	}

	private async api(path: string, token: string, init?: RequestInit): Promise<Response> {
		return fetch(`${API}${path}`, {
			...init,
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/vnd.github+json",
				"X-GitHub-Api-Version": "2022-11-28",
				...(init?.headers ?? {}),
			},
		});
	}

	async prMeta(repo: string, num: number, token: string): Promise<PrMeta> {
		const res = await this.api(`/repos/${repo}/pulls/${num}`, token);
		if (!res.ok) throw new Error(`pr meta failed: ${res.status}`);
		const j = (await res.json()) as {
			id: number;
			title: string;
			body: string | null;
			draft: boolean;
			head: { sha: string; ref: string; repo?: { full_name?: string } | null };
			base: { ref: string };
			user: { login: string; type?: string };
			mergeable_state?: string;
			additions?: number;
			deletions?: number;
			changed_files?: number;
		};
		const login = j.user?.login ?? "unknown";
		return {
			id: j.id,
			title: j.title,
			body: j.body,
			author: login,
			authorIsBot: login.endsWith("[bot]") || j.user?.type === "Bot",
			headSha: j.head.sha,
			headRef: j.head.ref,
			headRepo: j.head.repo?.full_name ?? null,
			baseRef: j.base.ref,
			mergeableState: j.mergeable_state ?? "unknown",
			additions: j.additions ?? 0,
			deletions: j.deletions ?? 0,
			changedFiles: j.changed_files ?? 0,
			draft: j.draft,
		};
	}

	/** The raw unified diff for the PR (Accept: v3.diff). */
	async prDiff(repo: string, num: number, token: string): Promise<string> {
		const res = await this.api(`/repos/${repo}/pulls/${num}`, token, {
			headers: { Accept: "application/vnd.github.v3.diff" },
		});
		if (!res.ok) throw new Error(`pr diff failed: ${res.status}`);
		return res.text();
	}

	/** Any text file on a ref (base64 content endpoint). Null when absent —
	 *  never fatal. */
	async fetchFile(repo: string, ref: string, path: string, token: string, maxChars = 8000): Promise<string | null> {
		const res = await this.api(`/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`, token);
		if (!res.ok) return null;
		const j = (await res.json()) as { content?: string; encoding?: string };
		if (j.encoding !== "base64" || !j.content) return null;
		try {
			return Buffer.from(j.content, "base64").toString("utf8").slice(0, maxChars);
		} catch {
			return null;
		}
	}

	/** Repo-specific review instructions (.basalt/instructions.md on the base
	 *  branch). Null when absent — never fatal. */
	async instructions(repo: string, ref: string, token: string): Promise<string | null> {
		return this.fetchFile(repo, ref, ".basalt/instructions.md", token, 4000);
	}

	/** True when the user can approve review runs (write or admin). */
	async hasWriteAccess(repo: string, login: string, token: string): Promise<boolean> {
		const res = await this.api(`/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, token);
		if (!res.ok) return false;
		const j = (await res.json()) as { permission?: string };
		return j.permission === "admin" || j.permission === "write";
	}

	/** Post the PR review. Inline comments are pre-validated against the diff
	 *  position map; if GitHub still rejects positions (422), retry body-only
	 *  with the inline comments folded into the body. */
	async postReview(
		repo: string,
		num: number,
		commitSha: string,
		body: string,
		comments: Array<{ path: string; line: number; body: string }>,
		token: string,
	): Promise<void> {
		const payload = {
			commit_id: commitSha,
			event: "COMMENT",
			body,
			comments: comments.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: c.body })),
		};
		let res = await this.api(`/repos/${repo}/pulls/${num}/reviews`, token, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
		});
		if (res.status === 422 && comments.length) {
			res = await this.api(`/repos/${repo}/pulls/${num}/reviews`, token, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ commit_id: commitSha, event: "COMMENT", body }),
			});
		}
		if (!res.ok) throw new Error(`post review failed: ${res.status} ${await res.text()}`);
	}

	/** Post a real approval decision review (active approvals mode). Body-only.
	 *  GitHub forbids approving a PR authored by the app itself — caller guards. */
	async postDecision(repo: string, num: number, commitSha: string, event: "APPROVE" | "REQUEST_CHANGES", body: string, token: string): Promise<void> {
		const res = await this.api(`/repos/${repo}/pulls/${num}/reviews`, token, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ commit_id: commitSha, event, body }),
		});
		if (!res.ok) throw new Error(`post decision failed: ${res.status} ${await res.text()}`);
	}

	/** Failed check runs for a commit (names + best-effort log tail). Best
	 *  effort: empty array on any API trouble — the fix agent can still run
	 *  the checks itself. */
	async failingChecks(repo: string, sha: string, token: string, logMaxChars: number): Promise<Array<{ name: string; conclusion: string; log: string }>> {
		const res = await this.api(`/repos/${repo}/commits/${sha}/check-runs?per_page=50`, token);
		if (!res.ok) return [];
		const j = (await res.json()) as { check_runs?: Array<{ id: number; name: string; conclusion: string | null; output?: { title?: string | null; summary?: string | null } }> };
		const failed = (j.check_runs ?? [])
			.filter((r) => r.conclusion === "failure" || r.conclusion === "timed_out")
			.slice(0, 3);
		const out: Array<{ name: string; conclusion: string; log: string }> = [];
		for (const r of failed) {
			let log = [r.output?.title, r.output?.summary].filter(Boolean).join("\n") || "";
			// Actions check runs: pull the real log tail (best effort)
			const jobsRes = await this.api(`/repos/${repo}/check-runs/${r.id}/jobs`, token).catch(() => null);
			if (jobsRes?.ok) {
				const jobs = (await jobsRes.json().catch(() => null)) as { jobs?: Array<{ id: number; conclusion: string | null }> } | null;
				const job = jobs?.jobs?.find((x) => x.conclusion === "failure");
				if (job) {
					const logRes = await fetch(`${API}/repos/${repo}/actions/jobs/${job.id}/logs`, {
						headers: { Authorization: `Bearer ${token}` },
						redirect: "follow",
					}).catch(() => null);
					if (logRes?.ok) log = (await logRes.text()).slice(-logMaxChars);
				}
			}
			out.push({ name: r.name, conclusion: r.conclusion ?? "failure", log: log.slice(0, logMaxChars) });
		}
		return out;
	}

	/** Recent PR conversation comments (bot-authored excluded). Best effort:
	 *  empty array on API trouble — Q&A works without the thread. */
	async fetchComments(repo: string, num: number, token: string, max = 8): Promise<Array<{ login: string; body: string }>> {
		try {
			const res = await this.api(`/repos/${repo}/issues/${num}/comments?per_page=30`, token);
			if (!res.ok) return [];
			const j = (await res.json()) as Array<{ user: { login: string; type?: string }; body: string }>;
			return j
				.filter((c) => !isBotAuthor(c.user?.login))
				.slice(-max)
				.map((c) => ({ login: c.user?.login ?? "unknown", body: c.body }));
		} catch {
			return [];
		}
	}

	/** Single-line fallback comment (issue comment — always allowed). */
	async comment(repo: string, num: number, body: string, token: string): Promise<void> {
		const res = await this.api(`/repos/${repo}/issues/${num}/comments`, token, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ body }),
		});
		if (!res.ok) throw new Error(`comment failed: ${res.status}`);
	}
}

export function isBotAuthor(login: string | undefined): boolean {
	return !!login && (login.endsWith("[bot]") || login === "github-actions[bot]");
}
