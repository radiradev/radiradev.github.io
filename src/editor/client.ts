/*
 * Dev-only post editor client: CodeMirror on the left, the real dev-rendered post on the right.
 * Talks to the JSON API in ./integration.ts.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import {
	EditorView,
	type KeyBinding,
	drawSelection,
	dropCursor,
	highlightActiveLine,
	keymap,
	placeholder,
	rectangularSelection,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

import { type Source, findText } from "./find-text";

// ---------- API ----------
type DocMeta = { collection: string; slug: string; ext: string; title: string; draft: boolean; mtime: number; usedIn?: string[] };
type Group = { collection: string; label: string; canCreate: boolean; docs: DocMeta[] };
type DocSource = { slug: string; ext: string; content: string; mtime: number };

/** Entries are addressed as "collection/slug", e.g. "post/training-weather-models" or "page/home". */
const parseKey = (key: string) => {
	const [collection, ...rest] = key.split("/");
	return { collection, slug: rest.join("/") };
};
const query = (key: string) => {
	const { collection, slug } = parseKey(key);
	return `collection=${encodeURIComponent(collection)}&slug=${encodeURIComponent(slug)}`;
};
const NOUN: Record<string, string> = { post: "post", page: "page", project: "project", news: "news item" };
/** What the New… prompt asks for. */
const PROMPT: Record<string, string> = { news: "What's the news? (one sentence; you can edit it after)" };

/** Where the dev server renders an entry. */
function previewUrl(key: string) {
	const { collection, slug } = parseKey(key);
	if (collection === "post") return `/posts/${encodeURIComponent(slug)}/`;
	if (collection === "project") return `/projects/#${encodeURIComponent(slug)}`;
	if (collection === "news") return `/news/#${encodeURIComponent(slug)}`;
	return slug === "home" ? "/" : `/${encodeURIComponent(slug)}/`;
}

async function api<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
	const res = await fetch(url, { ...init, headers: { "X-Editor": "1", ...(init.headers ?? {}) } });
	return { status: res.status, body: (await res.json()) as T };
}

// ---------- DOM ----------
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const postSelect = $<HTMLSelectElement>("#post");
const backButton = $<HTMLButtonElement>("#back");
const newSelect = $<HTMLSelectElement>("#new");
const statusEl = $<HTMLSpanElement>("#status");
const autosaveEl = $<HTMLInputElement>("#autosave");
const main = $<HTMLElement>(".ed-main");
const frame = $<HTMLIFrameElement>("#preview");
const fileInput = $<HTMLInputElement>("#file");
const toastEl = $<HTMLDivElement>("#toast");
const countsEl = $<HTMLSpanElement>("#counts");
const pathEl = $<HTMLSpanElement>("#file-path");

// ---------- state ----------
let current: { key: string; collection: string; slug: string; ext: string; mtime: number; saved: string } | null = null;
let saving: Promise<void> | null = null;
/** The entry shown in the preview. Differs from `current` while editing a figure: that keeps its post on screen. */
let previewKey = "";
/** Figure key → the posts that import it. */
let figureUses = new Map<string, string[]>();
const inFigure = () => current?.collection === "figure";
let autosaveTimer = 0;

const isDirty = () => !!current && view.state.doc.toString() !== current.saved;

function setStatus(text: string, kind: "ok" | "dirty" | "error" | "" = "") {
	statusEl.textContent = text;
	statusEl.dataset.kind = kind;
}

function toast(message: string, actions: [string, () => void][] = [], ms = 0) {
	toastEl.replaceChildren(document.createTextNode(message));
	for (const [label, fn] of actions) {
		const b = document.createElement("button");
		b.textContent = label;
		b.onclick = () => {
			toastEl.hidden = true;
			fn();
		};
		toastEl.append(b);
	}
	toastEl.hidden = false;
	if (ms) setTimeout(() => (toastEl.hidden = true), ms);
}

// ---------- editor ----------
const highlight = HighlightStyle.define([
	{ tag: t.heading1, fontWeight: "700", fontSize: "1.45em", color: "var(--ink)" },
	{ tag: t.heading2, fontWeight: "700", fontSize: "1.25em", color: "var(--ink)" },
	{ tag: t.heading3, fontWeight: "700", fontSize: "1.1em", color: "var(--ink)" },
	{ tag: [t.heading4, t.heading5, t.heading6], fontWeight: "700" },
	{ tag: t.strong, fontWeight: "700" },
	{ tag: t.emphasis, fontStyle: "italic" },
	{ tag: t.strikethrough, textDecoration: "line-through" },
	{ tag: [t.link, t.url], color: "var(--accent)" },
	{ tag: t.monospace, color: "var(--accent)", backgroundColor: "var(--accent-soft)", borderRadius: "3px" },
	{ tag: t.quote, color: "var(--muted)", fontStyle: "italic" },
	{ tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "var(--muted)" },
	{ tag: t.list, color: "var(--accent)" },
	{ tag: [t.tagName, t.angleBracket], color: "#5a7d9a" },
	{ tag: [t.attributeName, t.propertyName], color: "#8a6d3b" },
	{ tag: [t.string, t.attributeValue], color: "#3f7a4a" },
	{ tag: [t.keyword, t.bool, t.atom], color: "#8a4423" },
	{ tag: [t.number], color: "#a3521d" },
	{ tag: t.comment, color: "var(--muted)", fontStyle: "italic" },
	{ tag: t.variableName, color: "var(--ink)" },
]);

/** Wrap the selection in `before`/`after`, or unwrap if it already is. */
function wrap(before: string, after = before, fallback = "text") {
	return (v: EditorView) => {
		v.dispatch(
			v.state.changeByRange((range) => {
				const doc = v.state.doc;
				const text = doc.sliceString(range.from, range.to);
				const outer = doc.sliceString(range.from - before.length, range.to + after.length);
				if (outer.startsWith(before) && outer.endsWith(after) && range.from >= before.length) {
					return {
						changes: [
							{ from: range.from - before.length, to: range.from },
							{ from: range.to, to: range.to + after.length },
						],
						range: EditorSelection.range(range.from - before.length, range.to - before.length),
					};
				}
				const body = text || fallback;
				return {
					changes: { from: range.from, to: range.to, insert: before + body + after },
					range: EditorSelection.range(range.from + before.length, range.from + before.length + body.length),
				};
			}),
		);
		v.focus();
		return true;
	};
}

/**
 * Toggle a prefix on every selected line (`## `, `> `, `- `, `1. `).
 * `strip` matches any competing prefix to replace; `mine` says the line already has this one.
 */
function prefix(mark: string | ((i: number) => string), strip: RegExp, mine: RegExp) {
	return (v: EditorView) => {
		const { state } = v;
		const lines = new Set<number>();
		for (const r of state.selection.ranges) {
			for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) lines.add(l);
		}
		const nums = [...lines].sort((a, b) => a - b);
		const all = nums.every((n) => mine.test(state.doc.line(n).text));
		const changes = nums.map((n, i) => {
			const line = state.doc.line(n);
			const m = strip.exec(line.text);
			const existing = m ? m[0].length : 0;
			const insert = all ? "" : typeof mark === "string" ? mark : mark(i);
			return { from: line.from, to: line.from + existing, insert };
		});
		v.dispatch({ changes });
		v.focus();
		return true;
	};
}

const commands: Record<string, (v: EditorView) => boolean> = {
	bold: wrap("**"),
	italic: wrap("*"),
	code: wrap("`", "`", "code"),
	math: wrap("$", "$", "x"),
	h2: prefix("## ", /^#{1,6} /, /^## /),
	h3: prefix("### ", /^#{1,6} /, /^### /),
	quote: prefix("> ", /^> /, /^> /),
	ul: prefix("- ", /^([-*+]|\d+\.) /, /^[-*+] /),
	ol: prefix((i) => `${i + 1}. `, /^([-*+]|\d+\.) /, /^\d+\. /),
	link: (v) => {
		v.dispatch(
			v.state.changeByRange((range) => {
				const text = v.state.doc.sliceString(range.from, range.to) || "link text";
				const insert = `[${text}](https://)`;
				const urlStart = range.from + text.length + 3;
				return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(urlStart, urlStart + 8) };
			}),
		);
		v.focus();
		return true;
	},
	image: () => {
		fileInput.click();
		return true;
	},
};

const saveKey: KeyBinding = { key: "Mod-s", run: () => (save(), true), preventDefault: true };
const formatKeys: KeyBinding[] = [
	{ key: "Mod-b", run: commands.bold },
	{ key: "Mod-i", run: commands.italic },
	{ key: "Mod-e", run: commands.code },
	{ key: "Mod-k", run: commands.link },
	{ key: "Mod-m", run: commands.math },
	{ key: "Mod-Alt-2", run: commands.h2 },
	{ key: "Mod-Alt-3", run: commands.h3 },
];

const markdownMode: Extension = [
	yamlFrontmatter({ content: markdown({ base: markdownLanguage, codeLanguages: languages }) }),
	keymap.of(formatKeys),
];
const mode = new Compartment();

const extensions: Extension[] = [
	history(),
	drawSelection(),
	dropCursor(),
	rectangularSelection(),
	indentOnInput(),
	bracketMatching(),
	highlightActiveLine(),
	highlightSelectionMatches(),
	search({ top: true }),
	EditorView.lineWrapping,
	EditorState.tabSize.of(4),
	placeholder("Start writing…"),
	mode.of(markdownMode),
	syntaxHighlighting(highlight),
	keymap.of([saveKey, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
	EditorView.updateListener.of((u) => {
		if (!u.docChanged || !current) return;
		refreshStatus();
		updateCounts();
		clearTimeout(autosaveTimer);
		if (autosaveEl.checked) autosaveTimer = window.setTimeout(save, 1000);
	}),
	EditorView.domEventHandlers({
		paste(e, v) {
			if (inFigure()) return false;
			const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
			if (!files.length) return false;
			e.preventDefault();
			for (const f of files) void insertImage(v, f, v.state.selection.main.head);
			return true;
		},
		drop(e, v) {
			if (inFigure()) return false;
			const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
			if (!files.length) return false;
			e.preventDefault();
			const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head;
			for (const f of files) void insertImage(v, f, pos);
			return true;
		},
		scroll() {
			syncPreview();
		},
	}),
];

const view = new EditorView({ parent: $("#editor"), state: EditorState.create({ doc: "", extensions }) });

// ---------- images ----------
async function insertImage(v: EditorView, file: File, pos: number) {
	if (!current) return;
	const ext = file.type.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") ?? "png";
	const name = file.name && file.name !== "image.png" ? file.name : `pasted-${Date.now().toString(36)}.${ext}`;
	const token = `![Uploading ${name}…]()`;
	const line = v.state.doc.lineAt(pos);
	const atLineStart = pos === line.from;
	const insert = `${atLineStart ? "" : "\n\n"}${token}\n`;
	v.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length } });
	try {
		const res = await fetch(`/__editor/upload?${query(current.key)}&name=${encodeURIComponent(name)}`, {
			method: "POST",
			headers: { "X-Editor": "1", "Content-Type": "application/octet-stream" },
			body: file,
		});
		const body = (await res.json()) as { url?: string; error?: string };
		if (!res.ok || !body.url) throw new Error(body.error ?? `HTTP ${res.status}`);
		const alt = name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
		replaceToken(v, token, `![${alt}](${body.url})`);
	} catch (err) {
		replaceToken(v, token, "");
		toast(`Image upload failed: ${(err as Error).message}`, [], 5000);
	}
}

function replaceToken(v: EditorView, token: string, insert: string) {
	const at = v.state.doc.toString().indexOf(token);
	if (at >= 0) v.dispatch({ changes: { from: at, to: at + token.length, insert } });
}

fileInput.addEventListener("change", () => {
	for (const f of fileInput.files ?? []) void insertImage(view, f, view.state.selection.main.head);
	fileInput.value = "";
});

// ---------- status & counts ----------
function refreshStatus() {
	if (!current) return setStatus("");
	if (saving) return setStatus("Saving…");
	if (isDirty()) return setStatus("● Unsaved", "dirty");
	setStatus("✓ Saved", "ok");
}

function splitFrontmatter(src: string) {
	const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
	return { fm: m?.[1] ?? "", body: m ? src.slice(m[0].length) : src, bodyLine: m ? m[0].split("\n").length : 1 };
}

function updateCounts() {
	if (inFigure()) {
		countsEl.textContent = "Edit the words, keep the code around them";
		countsEl.style.color = "";
		return;
	}
	const { fm, body } = splitFrontmatter(view.state.doc.toString());
	const prose = body
		.replace(/^(import|export) .*$/gm, "")
		.replace(/```[\s\S]*?```/g, "")
		.replace(/<[^>]+>/g, " ")
		.replace(/\$\$[\s\S]*?\$\$/g, " ");
	const words = prose.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
	const warnings: string[] = [];
	const desc = /^description:\s*["']?(.*?)["']?\s*$/m.exec(fm)?.[1];
	const title = /^title:\s*["']?(.*?)["']?\s*$/m.exec(fm)?.[1];
	// mirror the schemas in src/content.config.ts, so mistakes show here before the dev server errors
	const kind = current?.collection;
	if (!title && kind !== "news") warnings.push("missing title");
	if (desc === undefined) {
		if (kind === "post" || kind === "project") warnings.push("missing description");
	} else if (kind !== "page" && (desc.length < 10 || desc.length > 160))
		warnings.push(`description is ${desc.length} chars (10–160)`);
	if (kind === "post" && !/^publishDate:/m.test(fm)) warnings.push("missing publishDate");
	if (kind === "project" && !/^date:/m.test(fm)) warnings.push("missing date");
	if (kind === "news" && !/^date:\s*["']?\d{4}-\d{2}["']?\s*$/m.test(fm)) warnings.push("date must be YYYY-MM");
	if (kind === "news" && /^link:\s*[^\s#]/m.test(fm) && /\]\(|<a\s/.test(body))
		warnings.push("link: is ignored because the text has its own links");
	const draft = /^draft:\s*true/m.test(fm);
	countsEl.textContent = [
		warnings.length ? `⚠ ${warnings.join(", ")}` : "",
		draft ? "draft" : "",
		`${words.toLocaleString()} words`,
		`${Math.max(1, Math.round(words / 220))} min read`,
	]
		.filter(Boolean)
		.join(" · ");
	countsEl.style.color = warnings.length ? "var(--bad)" : "";
}

// ---------- load / save ----------
async function save(force = false): Promise<void> {
	clearTimeout(autosaveTimer);
	if (!current) return;
	if (saving) {
		await saving;
		if (!isDirty()) return;
	}
	if (!isDirty() && !force) return;
	const target = current;
	const content = view.state.doc.toString();
	saving = (async () => {
		setStatus("Saving…");
		try {
			const res = await api<{ mtime?: number; error?: string; content?: string }>(
				`/__editor/doc?${query(target.key)}`,
				{ method: "PUT", body: JSON.stringify({ content, baseMtime: target.mtime, force }) },
			);
			if (res.status === 409) {
				autosaveEl.checked = false;
				toast("This post changed on disk since you opened it.", [
					["Keep mine (overwrite)", () => void save(true).then(() => (autosaveEl.checked = true))],
					["Load the disk version", () => void openPost(target.key, true).then(() => (autosaveEl.checked = true))],
				]);
				setStatus("⚠ Conflict", "error");
				return;
			}
			if (res.status !== 200 || res.body.mtime === undefined) throw new Error(res.body.error ?? `HTTP ${res.status}`);
			if (current === target) {
				target.mtime = res.body.mtime;
				target.saved = content;
			}
			// React figures hot-reload in place; reloading the page would reset the step you're looking at.
			if (target.ext !== ".tsx") {
				lastSaveAt = performance.now();
				schedulePreviewReload();
			}
		} catch (err) {
			setStatus(`Save failed: ${(err as Error).message}`, "error");
			return;
		} finally {
			saving = null;
		}
		refreshStatus();
	})();
	await saving;
}

/** Editor states of entries opened earlier, so switching back keeps the cursor, scroll position and undo history. */
const visited = new Map<string, { state: EditorState; scroll: StateEffect<unknown> }>();

/** Returns whether the entry was opened. */
async function openPost(key: string, fromDisk = false, waitForServer = false): Promise<boolean> {
	if (!fromDisk && isDirty()) {
		await save();
		if (isDirty() && current) {
			postSelect.value = current.key;
			toast("This file couldn't be saved, so it's still open.", [["Discard my changes", () => void openPost(key, true)]]);
			return false;
		}
	}
	const res = await api<DocSource & { error?: string }>(`/__editor/doc?${query(key)}`);
	if (res.status !== 200) {
		toast(res.body.error ?? "Could not open it", [], 4000);
		return false;
	}
	const { content, mtime, ext } = res.body;
	const { collection, slug } = parseKey(key);
	const sameDoc = current?.key === key;
	clearTimeout(autosaveTimer);
	if (current && !sameDoc) visited.set(current.key, { state: view.state, scroll: view.scrollSnapshot() });
	current = { key, collection, slug, ext, mtime, saved: content };
	if (sameDoc) {
		const head = Math.min(view.state.selection.main.head, content.length);
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content }, selection: { anchor: head } });
	} else {
		// A separate state per file, so undo can never bring one file's text into another.
		const seen = visited.get(key);
		if (seen?.state.doc.toString() === content) {
			view.setState(seen.state);
			view.dispatch({ effects: seen.scroll });
		} else {
			view.setState(EditorState.create({ doc: content, extensions }));
			if (collection === "figure") {
				const tsx = await languages.find((l) => l.name === "TSX")?.load();
				if (current?.key === key) view.dispatch({ effects: mode.reconfigure(tsx ?? []) });
			}
		}
	}
	document.body.dataset.collection = collection;
	backButton.hidden = collection !== "figure";
	postSelect.value = key;
	pathEl.textContent = `${collection === "figure" ? "src/components/blog/figures" : `src/content/${collection}`}/${slug}${ext}`;
	localStorage.setItem("editor:last", key);
	window.history.replaceState(null, "", `?doc=${encodeURIComponent(key)}`);
	document.title = `✎ ${slug}`;
	refreshStatus();
	updateCounts();
	const uses = figureUses.get(key) ?? [];
	const show = collection !== "figure" ? key : uses.includes(previewKey) ? previewKey : uses[0];
	if (show && show !== previewKey) void loadPreview(show, waitForServer);
	return true;
}

backButton.addEventListener("click", () => void openPost(previewKey));

async function refreshList(select?: string) {
	const { body: groups } = await api<Group[]>("/__editor/docs");
	figureUses = new Map(groups.flatMap((g) => g.docs.map((d) => [`${g.collection}/${d.slug}`, d.usedIn ?? []] as const)));
	postSelect.replaceChildren(
		...groups.map((g) => {
			const og = document.createElement("optgroup");
			og.label = g.label;
			for (const d of g.docs) {
				const o = document.createElement("option");
				o.value = `${g.collection}/${d.slug}`;
				o.textContent = `${d.draft ? "✎ " : ""}${d.title}`;
				og.append(o);
			}
			return og;
		}),
	);
	newSelect.replaceChildren(
		new Option("＋ New…", "", true, true),
		...groups.filter((g) => g.canCreate).map((g) => new Option(`New ${NOUN[g.collection] ?? g.collection}`, g.collection)),
	);
	if (select) postSelect.value = select;
	return groups.flatMap((g) => g.docs.map((d) => `${g.collection}/${d.slug}`));
}

postSelect.addEventListener("change", () => void openPost(postSelect.value));

newSelect.addEventListener("change", async () => {
	const collection = newSelect.value;
	newSelect.value = "";
	if (!collection) return;
	const title = prompt(PROMPT[collection] ?? `Title of the new ${NOUN[collection] ?? "entry"}:`);
	if (!title?.trim()) return;
	const res = await api<{ slug?: string; error?: string; restarting?: boolean }>(
		`/__editor/new?collection=${encodeURIComponent(collection)}`,
		{ method: "POST", body: JSON.stringify({ title }) },
	);
	if (!res.body.slug) return toast(res.body.error ?? "Could not create it", [], 4000);
	const key = `${collection}/${res.body.slug}`;
	await refreshList(key);
	await openPost(key, false, res.body.restarting);
	// select the placeholder body so typing replaces it
	const at = view.state.doc.toString().indexOf("Start writing here.");
	if (at >= 0) view.dispatch({ selection: { anchor: at, head: at + 19 } });
	view.focus();
});

// Pick up edits made in another editor, as long as there's nothing unsaved here.
async function checkDisk() {
	if (!current || saving || isDirty() || document.hidden) return;
	const res = await api<DocSource>(`/__editor/doc?${query(current.key)}`);
	if (res.status === 200 && current && Math.abs(res.body.mtime - current.mtime) > 1 && res.body.content !== current.saved) {
		await openPost(current.key, true);
		toast("Reloaded: the file changed on disk.", [], 2500);
	} else if (res.status === 200 && current) current.mtime = res.body.mtime;
}
setInterval(checkDisk, 3000);
window.addEventListener("focus", checkDisk);

window.addEventListener("beforeunload", (e) => {
	if (isDirty()) e.preventDefault();
});

// ---------- preview ----------
let lastSaveAt = 0;
let lastLoadAt = 0;
let previewScroll = 0;
let syncing = false;

async function loadPreview(key: string, waitForServer = false) {
	previewKey = key;
	previewScroll = 0;
	const url = previewUrl(key);
	if (waitForServer) {
		// the dev server restarts after a new post is created; wait until it renders the page
		frame.removeAttribute("src");
		setStatus("Starting preview…");
		await new Promise((r) => setTimeout(r, 1500));
		for (let i = 0; i < 40; i++) {
			const ok = await fetch(url, { method: "GET" }).then((r) => r.ok, () => false);
			if (ok) break;
			await new Promise((r) => setTimeout(r, 750));
		}
		refreshStatus();
	}
	if (previewKey === key) frame.src = url;
}

/** Astro's dev server reloads the page itself after a content change; this is the fallback if it didn't. */
function schedulePreviewReload() {
	const savedAt = lastSaveAt;
	setTimeout(() => {
		if (lastLoadAt < savedAt && main.dataset.view !== "edit") frame.contentWindow?.location.reload();
	}, 1500);
}

frame.addEventListener("load", () => {
	lastLoadAt = performance.now();
	const win = frame.contentWindow;
	const doc = frame.contentDocument;
	if (!win || !doc) return;
	const style = doc.createElement("style");
	style.textContent =
		"astro-dev-toolbar{display:none!important}.ed-hot,.ed-hot *{cursor:pointer!important}.ed-hot{outline:1px dashed currentColor;outline-offset:3px}";
	doc.head.append(style);
	makeFiguresClickable(doc);
	win.scrollTo({ top: previewScroll, behavior: "instant" });
	// layout shifts from figures and KaTeX can move things after load
	setTimeout(() => win.scrollTo({ top: previewScroll, behavior: "instant" }), 150);
	win.addEventListener("scroll", () => {
		if (!syncing) previewScroll = win.scrollY;
	});
	syncPreview();
});

// ---------- click a figure's text to edit it ----------
const CONTROLS = "button, a, input, select, label, summary";

/** The visible text node under the pointer, looking through anything stacked on top of it (like the map's slider). */
function textAt(figure: Element, x: number, y: number) {
	const doc = figure.ownerDocument;
	const walker = doc.createTreeWalker(figure, 4 /* NodeFilter.SHOW_TEXT */);
	const range = doc.createRange();
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		const parent = n.parentElement;
		if (!n.nodeValue?.trim() || !parent || parent.closest("style, script, .katex")) continue;
		range.selectNodeContents(n);
		const hit = [...range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
		if (hit && parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return n as Text;
	}
	return null;
}

/** Plain text needs a click. Buttons and sliders keep working, so text on those needs ⌘, Ctrl or Alt held. */
function editableTextAt(e: MouseEvent) {
	const target = e.target as Element;
	const figure = target.closest?.("figure, astro-island");
	if (!figure || (target.closest(CONTROLS) && !(e.metaKey || e.ctrlKey || e.altKey))) return null;
	return textAt(figure, e.clientX, e.clientY);
}

function makeFiguresClickable(doc: Document) {
	let hot: Element | null = null;
	doc.addEventListener("mousemove", (e) => {
		const el = e.buttons ? null : (editableTextAt(e)?.parentElement ?? null);
		if (el === hot) return;
		hot?.classList.remove("ed-hot");
		el?.classList.add("ed-hot");
		hot = el;
	});
	doc.addEventListener(
		"click",
		(e) => {
			// dragging to select text isn't a click on it
			if (doc.getSelection()?.isCollapsed === false) return;
			const text = editableTextAt(e);
			if (!text) return;
			e.preventDefault();
			e.stopPropagation();
			void editFigureText(text);
		},
		true,
	);
}

async function editFigureText(node: Text) {
	const text = node.nodeValue ?? "";
	const parent = node.parentElement;
	const island = parent?.closest("astro-island")?.getAttribute("component-url") ?? "";
	const own = /\/figures\/([\w-]+)\.tsx/.exec(island)?.[1];
	// React figures say which file they came from. Otherwise try every figure in the post,
	// and for captions also the post itself.
	const keys = own
		? [`figure/${own}`]
		: [...figureUses].filter(([, uses]) => uses.includes(previewKey)).map(([key]) => key);
	if (!own && parent?.closest("figcaption")) keys.push(previewKey);
	const sources: Source[] = await Promise.all(
		keys.map(async (key) => {
			if (key === current?.key) return { key, content: view.state.doc.toString() };
			return { key, content: (await api<DocSource>(`/__editor/doc?${query(key)}`)).body.content ?? "" };
		}),
	);
	const hit = findText(text, sources);
	const key = hit?.key ?? (own ? keys[0] : undefined);
	if (!key) return toast("Couldn't find where that text comes from.", [], 3000);
	if (key !== current?.key && !(await openPost(key))) return;
	if (main.dataset.view === "preview") setView("split");
	if (hit) {
		view.dispatch({
			selection: { anchor: hit.from, head: hit.to },
			effects: EditorView.scrollIntoView(hit.from, { y: "center" }),
		});
	} else toast("That text is calculated by the figure's code, so there's no fixed wording to select.", [], 4000);
	view.focus();
}

/**
 * Scroll the preview to match the editor, anchored on headings: the top editor line's position
 * between two headings is mapped to the same fraction between those headings in the preview.
 */
function syncPreview() {
	const win = frame.contentWindow;
	const doc = frame.contentDocument;
	// Only posts map one-to-one onto a page; pages and projects are fragments of bigger pages.
	if (!win || !doc || main.dataset.view !== "split" || current?.collection !== "post") return;
	const article = doc.querySelector("main article") ?? doc.body;
	const src = view.state.doc;
	const { bodyLine } = splitFrontmatter(src.toString());

	// editor-side anchors: line numbers of ATX headings outside code fences
	const lines: number[] = [];
	let fence = false;
	for (let n = bodyLine; n <= src.lines; n++) {
		const text = src.line(n).text;
		if (/^\s*(```|~~~)/.test(text)) fence = !fence;
		else if (!fence && /^#{1,6}\s/.test(text)) lines.push(n);
	}
	const heads = [...article.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")].filter((h) => !h.closest("figure, nav"));
	const top = (el: Element) => el.getBoundingClientRect().top + win.scrollY;
	const anchorsE = [bodyLine];
	const anchorsP = [top(article) - 16];
	const k = Math.min(lines.length, heads.length);
	for (let i = 0; i < k; i++) {
		anchorsE.push(lines[i]);
		anchorsP.push(top(heads[i]) - 16);
	}
	anchorsE.push(src.lines + 1);
	anchorsP.push(top(article) + article.getBoundingClientRect().height - win.innerHeight + 40);

	const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
	const lineNo = src.lineAt(block.from).number + Math.max(0, (view.scrollDOM.scrollTop - block.top) / Math.max(1, block.height));
	let i = 0;
	while (i < anchorsE.length - 2 && lineNo >= anchorsE[i + 1]) i++;
	const f = Math.min(1, Math.max(0, (lineNo - anchorsE[i]) / Math.max(1, anchorsE[i + 1] - anchorsE[i])));
	const y = anchorsP[i] + f * (anchorsP[i + 1] - anchorsP[i]);
	syncing = true;
	win.scrollTo({ top: Math.max(0, y), behavior: "instant" });
	previewScroll = win.scrollY;
	requestAnimationFrame(() => (syncing = false));
}

// ---------- layout ----------
function setView(mode: string) {
	main.dataset.view = mode;
	for (const b of document.querySelectorAll<HTMLButtonElement>("[data-view]")) b.setAttribute("aria-pressed", String(b.dataset.view === mode));
	localStorage.setItem("editor:view", mode);
	if (mode !== "preview") view.requestMeasure();
	if (mode !== "edit" && current && lastLoadAt < lastSaveAt) frame.contentWindow?.location.reload();
}
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-view]")) b.addEventListener("click", () => setView(b.dataset.view ?? "split"));
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-cmd]"))
	b.addEventListener("mousedown", (e) => {
		e.preventDefault(); // keep the editor's selection
		commands[b.dataset.cmd ?? ""]?.(view);
	});

const split = localStorage.getItem("editor:split");
if (split) main.style.setProperty("--split", split);
$(".ed-divider").addEventListener("pointerdown", (e) => {
	const el = e.currentTarget as HTMLElement;
	el.setPointerCapture(e.pointerId);
	main.classList.add("dragging");
	const move = (ev: PointerEvent) => {
		const pct = Math.min(80, Math.max(20, ((ev.clientX - main.getBoundingClientRect().left) / main.clientWidth) * 100));
		main.style.setProperty("--split", `${pct.toFixed(1)}%`);
	};
	const up = () => {
		main.classList.remove("dragging");
		localStorage.setItem("editor:split", main.style.getPropertyValue("--split"));
		el.removeEventListener("pointermove", move);
		el.removeEventListener("pointerup", up);
	};
	el.addEventListener("pointermove", move);
	el.addEventListener("pointerup", up);
});

$("#theme").addEventListener("click", () => {
	const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
	document.documentElement.dataset.theme = next;
	try {
		localStorage.setItem("theme", next);
	} catch {}
	frame.contentDocument?.dispatchEvent(new CustomEvent("theme-change", { detail: { theme: next } }));
});

autosaveEl.checked = localStorage.getItem("editor:autosave") !== "off";
autosaveEl.addEventListener("change", () => {
	localStorage.setItem("editor:autosave", autosaveEl.checked ? "on" : "off");
	if (autosaveEl.checked) void save();
});

// ---------- boot ----------
setView(localStorage.getItem("editor:view") ?? "split");
const keys = await refreshList();
const params = new URLSearchParams(location.search);
const legacy = params.get("post"); // old ?post=<slug> links
const wanted = params.get("doc") ?? (legacy ? `post/${legacy}` : localStorage.getItem("editor:last"));
const first = keys.find((k) => k === wanted) ?? keys.find((k) => k.startsWith("post/")) ?? keys[0];
if (first) await openPost(first);
else setStatus("Nothing to edit yet. Use ＋ New.");
view.focus();
