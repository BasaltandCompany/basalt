// Prompts for the review lanes. Persona adopted from pr-agent's framing
// (Apache-2.0): only PR-introduced issues, evidence-based, severity-graded.
import type { PrMeta } from "./github";

export function fastSystemPrompt(instructions: string | null): string {
	const extra = instructions
		? `\n## Repository-specific review instructions\n${instructions}\n`
		: "";
	return `You are a senior code reviewer and security auditor reviewing a pull request. You review ONLY issues introduced by this PR — never pre-existing problems, style nits, or hypotheticals. Every finding must cite the exact line it concerns and be actionable in one or two sentences.

Severity: high = exploitable/broken/data-loss, medium = bug or likely regression, low = improvement worth making now.
Category: "security" covers injection, authn/authz, secrets, unsafe deserialization, SSRF, path traversal, crypto misuse, dependency/CI risk. Everything else is "quality".

Focus (in order): security vulnerabilities introduced by the diff, correctness bugs, broken tests/logic, error handling that loses data, then minor quality items only if clearly worth flagging.

Respond with ONLY a JSON object, no prose, no markdown fences:
{
  "summary": "2-4 sentence plain-English summary of what this PR does and its overall risk",
  "findings": [
    { "path": "path/from/repo/root", "line": <line number in the NEW file version>, "severity": "high|medium|low", "category": "security|quality", "comment": "what's wrong and the fix, imperative" }
  ]
}
Use "line" = the line number in the NEW version of the file (right-hand side of the diff). No findings is fine: return an empty array.${extra}`;
}

export function fastUserPrompt(meta: PrMeta, diff: string, skippedFiles: string[]): string {
	const skipped = skippedFiles.length
		? `\n\nNOTE: the diff was truncated. These files were NOT reviewed and must not be mentioned as findings: ${skippedFiles.join(", ")}`
		: "";
	return `Pull request: ${meta.title}
Branch: ${meta.headRef} → ${meta.baseRef}
Author: ${meta.author}
Description: ${meta.body?.slice(0, 2000) ?? "(none)"}

Unified diff (line numbers on the right/b-side are the NEW file's line numbers):

${diff}${skipped}`;
}
