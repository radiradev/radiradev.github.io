/* Finds where a piece of rendered text was written in the source files it could have come from. */

export type Source = { key: string; content: string };
export type Hit = { key: string; from: number; to: number };

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Rendered text → a pattern for its source: any whitespace, and typographic characters as typed. */
const pattern = (text: string) =>
	escapeRegExp(text)
		.replace(/\s+/g, "\\s+")
		.replace(/['’‘]/g, "\\\\?['’‘]")
		.replace(/["“”]/g, '\\\\?["“”]')
		.replace(/…/g, "(?:…|\\.{3})")
		.replace(/[–—]/g, "(?:–|—|-{1,3})");

/** Comments replaced by spaces, so offsets stay the same. */
const withoutComments = (src: string) =>
	src.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm, (c) => c.replace(/\S/g, " "));

/** The occurrence that looks most like a whole string or a whole run of text between tags. */
function best(text: string, { key, content }: Source): Hit | null {
	const src = withoutComments(content);
	const word = /[\p{L}\p{N}]/u;
	let top: (Hit & { score: number }) | null = null;
	for (const m of src.matchAll(new RegExp(pattern(text), "g"))) {
		const from = m.index;
		const to = from + m[0].length;
		const [before, after] = [src[from - 1] ?? "\n", src[to] ?? "\n"];
		// not the middle of a longer word
		if ((word.test(before) && word.test(src[from])) || (word.test(after) && word.test(src[to - 1]))) continue;
		const score = Number(/[>}"'`\n\t]/.test(before)) + Number(/[<{"'`\n]/.test(after));
		if (!top || score > top.score) top = { key, from, to, score };
	}
	return top;
}

/** Shrink a hit to exclude surrounding whitespace, so typing over the selection keeps the spacing. */
function trimmed(hit: Hit, sources: Source[]): Hit {
	const found = sources.find((s) => s.key === hit.key)?.content.slice(hit.from, hit.to) ?? "";
	return {
		key: hit.key,
		from: hit.from + (found.length - found.trimStart().length),
		to: hit.to - (found.length - found.trimEnd().length),
	};
}

export function findText(text: string, sources: Source[]): Hit | null {
	// The spaces around it help tell `</b> forecast` from `"forecast"`, so try with them first.
	for (const t of [text, text.trim()]) {
		for (const s of sources) {
			const hit = best(t, s);
			if (hit) return trimmed(hit, sources);
		}
	}
	// Partly calculated text ("28 km wide"): the longest run of its words that is in the source.
	const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
	for (let n = words.length; n > 0; n--) {
		for (let i = 0; i + n <= words.length; i++) {
			const run = words.slice(i, i + n).join(" ");
			if (!/\p{L}{3}/u.test(run)) continue; // numbers and units alone match anything
			for (const s of sources) {
				const hit = best(run, s);
				if (hit) return trimmed(hit, sources);
			}
		}
	}
	return null;
}
