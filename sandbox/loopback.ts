// Evidence hygiene for the audit lane: PoC transcripts may only reference the
// loopback — anything else gets redacted by the RUNNER before the callback,
// so external-target evidence never leaves the machine (structural, not
// prompt-hope). Pure module so it's importable from tests without running
// the runner.
const LOOPBACK_HOSTS = /^(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?$/i;

/** Redact any URL in `text` that doesn't point at the loopback. Square
 *  brackets count as URL characters so IPv6 loopback targets survive; the
 *  match stops at whitespace, `)`, `>` and quotes (markdown links stay intact). */
export function stripExternalHosts(text: string): string {
	return text.replace(/https?:\/\/[^\s)>'"]+/g, (url) => {
		try {
			const host = new URL(url).host;
			return LOOPBACK_HOSTS.test(host) ? url : url.replace(/https?:\/\/[^/\s)>'"]+/, "[redacted-non-loopback-host]");
		} catch {
			return "[redacted-invalid-url]";
		}
	});
}
