---
name: basalt-dev-loop
description: Basalt development workflow from an ISS-<n> issue — pull the issue via brain-mcp, resolve open questions with Collin, get plan approval, implement and verify, open the ISS-<n> PR, then wait on and loop through every reviewer finding until all threads are fixed, answered, or resolved. Use when starting or resuming any Basalt issue, when a Basalt PR receives a review, or when unsure how to hand work back to Collin.
---
# Basalt development loop

## 1. Pull the issue first

`get_issue(id="ISS-<n>")` (or `get_component(kind="issue", id="ISS-<n>")`) — the ISS key resolves directly, and the read returns the full description, comments, and links. State the goal and its constraints in one sentence before touching code; that sentence is the step's completion criterion.

## 2. Resolve unknowns before planning

Ask Collin (batched questions, not one at a time) until no remaining question would change the plan's shape. Scope decisions recorded earlier in the session count as answers; re-asking them is a failure of attention, not thoroughness.

## 3. Get the plan approved

Draft the implementation plan (scope, files, verification) and submit it for approval or edits. Implementation starts only after Collin approves.

## 4. Implement and verify

Work in the `aspectrr/ISS-<n>` branch. Before reporting done: `cd web && bunx tsc --noEmit` and `bun run test` both pass. New agent-facing contracts get contract tests (pattern: `web/src/lib/mcp-contract.test.ts`).

## 5. Open the PR

Put `ISS-<n>` in the branch and PR title — the webhook links the PR to the issue and moves it on merge. Report "rebased, clean, PR ready" and stop; Collin merges.

## 6. Wait on reviews with pi-pager

Arm `pager` (label matching the PR) and end the turn; the `[pager]` wake starts the review loop. Never sleep-poll.

## 7. Work every reviewer finding

For each finding: fix it, or reply with the specific reason it does not apply. Addressed inline threads are resolved on GitHub (GraphQL `resolveReviewThread`); findings that exist only in the review body get their disposition stated in the PR (GitHub has no resolve control for those). A reviewer re-review wakes the same pager label; loop until every thread is resolved or answered and nothing is silently dropped. Post an issue comment on merge, then move on.
