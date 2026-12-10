/** Human-facing issue keys are exact ISS-<positive integer> references. */
export function issueNumber(key: string): number | null {
	const match = /^ISS-([1-9]\d*)$/i.exec(key.trim());
	if (!match) return null;
	const number = Number(match[1]);
	return Number.isSafeInteger(number) ? number : null;
}
