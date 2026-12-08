// Unified-diff parsing: file listing, truncation, and the diff-position map.
// GitHub inline review comments need a `position` = 1-based line index into
// the PR's diff text (counting every line of every file's diff, headers
// included). pr-agent skips this validation and eats 422s; we pre-validate
// and fold un-mappable findings into the summary body instead.

export type ParsedFile = {
	path: string; // new path (b/ side), rename target when renamed
	oldPath: string | null; // set when renamed
	binary: boolean;
	start: number; // index of the file's first line in the original diff text
};

export type ParsedDiff = {
	files: ParsedFile[];
	/** "path:newLine" (new-file line number) → diff position. */
	positions: Map<string, number>;
};

function stripPrefix(p: string): string {
	return p.replace(/^(a|b)\//, "");
}

function parsePath(line: string): string | null {
	// Git's synthetic paths for create/delete don't carry the real name on
	// ---/+++ lines; the diff --git line always does.
	const m = /^diff --git (?<a>.+?) (?<b>.+)$/.exec(line);
	return m?.groups?.b ? stripPrefix(m.groups.b) : null;
}

/** Split a unified diff into files and build the position map. */
export function parseDiff(diffText: string): ParsedDiff {
	const lines = diffText.split("\n");
	const files: ParsedFile[] = [];
	const positions = new Map<string, number>();
	let current: ParsedFile | null = null;
	let newPath: string | null = null;
	let hunkNewStart = 0;
	let hunkNewLine = 0;
	let pos = 0; // 0-based line index into diffText; position = pos+1

	for (const line of lines) {
		pos++;
		if (line.startsWith("diff --git ")) {
			const p = parsePath(line);
			current = { path: p ?? "?", oldPath: null, binary: false, start: pos };
			files.push(current);
			newPath = null;
			hunkNewStart = 0;
		} else if (current) {
			if (line.startsWith("rename from ")) current.oldPath = stripPrefix(line.slice("rename from ".length));
			else if (line.startsWith("rename to ")) current.path = stripPrefix(line.slice("rename to ".length));
			else if (line.startsWith("Binary files ")) current.binary = true;
			else if (line.startsWith("+++ ")) newPath = parsePath(line.slice(4).split("\t")[0]!) ?? current.path;
			else if (line.startsWith("@@")) {
				const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
				if (m) {
					hunkNewStart = Number(m[1]);
					hunkNewLine = hunkNewStart;
				}
			} else if (newPath && hunkNewStart > 0 && !current.binary) {
				if (line.startsWith("+")) {
					positions.set(`${newPath}:${hunkNewLine}`, pos);
					hunkNewLine++;
				} else if (line.startsWith(" ")) {
					hunkNewLine++;
				} else if (line.startsWith("\\")) {
					// "\ No newline at end of file" — not a content line
				}
			}
		}
	}
	return { files, positions };
}

/** Keep whole files (never split mid-file) up to maxChars; return the rest
 *  as a skipped list for the review footer. */
export function truncateDiff(
	diffText: string,
	maxChars: number,
): { diff: string; skipped: string[] } {
	if (diffText.length <= maxChars) return { diff: diffText, skipped: [] };
	const lines = diffText.split("\n");
	// file chunk = [startIndex, endIndex) over `lines`
	const chunks: Array<{ name: string; lines: string[] }> = [];
	let current: { name: string; lines: string[] } | null = null;
	for (const line of lines) {
		if (line.startsWith("diff --git ")) {
			if (current) chunks.push(current);
			current = { name: parsePath(line) ?? "?", lines: [] };
		}
		if (!current) continue; // preamble before the first file header
		current.lines.push(line);
	}
	if (current) chunks.push(current);

	const kept: string[] = [];
	const skipped: string[] = [];
	let total = 0;
	for (const chunk of chunks) {
		const size = chunk.lines.join("\n").length + 1;
		if (total + size > maxChars && kept.length > 0) {
			skipped.push(chunk.name);
			continue;
		}
		// a single monster file still goes through alone (review what we can)
		kept.push(...chunk.lines);
		total += size;
	}
	return { diff: kept.join("\n"), skipped };
}

/** Findings whose path+line don't map to a real diff position get folded
 *  into the summary; the rest come back as inline-commentable. */
export function splitFindings<T extends { path: string; line: number }>(
	findings: T[],
	positions: Map<string, number>,
): { inline: T[]; folded: T[] } {
	const inline: T[] = [];
	const folded: T[] = [];
	for (const f of findings) {
		if (positions.has(`${f.path}:${f.line}`) && Number.isInteger(f.line) && f.line >= 1) inline.push(f);
		else folded.push(f);
	}
	return { inline, folded };
}
