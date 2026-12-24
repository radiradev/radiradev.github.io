/*
 * Dev-only post editor.
 *
 * `astro dev` serves an editor page at /editor and a small JSON API under /__editor/.
 * Nothing here runs in `astro build`, so the editor never ships with the site.
 *
 * The API can only touch the editable collections below and their image folders:
 *   src/content/{post,page,project,news}/<slug>.{md,mdx}
 *   src/components/blog/figures/<Name>.{tsx,astro}
 *   public/images/{posts,pages,projects,news}/<slug>/<file>
 * Writes must carry an `X-Editor: 1` header. That makes cross-site requests need a CORS
 * preflight, which this server never answers, so other websites can't write your posts.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import yaml from "js-yaml";
import ts from "typescript";

const SLUG = /^[a-z0-9][a-z0-9_-]{0,80}$/i;
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif"]);
const MAX_UPLOAD = 15 * 1024 * 1024;

export default function postEditor(): AstroIntegration {
	let root = process.cwd();
	return {
		name: "post-editor",
		hooks: {
			"astro:config:setup": ({ command, config, updateConfig, logger }) => {
				if (command !== "dev") return;
				root = fileURLToPath(config.root);
				// Pre-bundle the editor's dependencies at startup, so the page never hits a
				// mid-session dependency re-optimisation.
				updateConfig({
					vite: {
						optimizeDeps: {
							include: [
								"codemirror",
								"@codemirror/state",
								"@codemirror/view",
								"@codemirror/commands",
								"@codemirror/language",
								"@codemirror/lang-markdown",
								"@codemirror/language-data",
								"@codemirror/lang-yaml",
								"@codemirror/search",
								"@lezer/highlight",
							],
						},
					},
				});
				logger.info("Post editor available at /editor");
			},
			"astro:server:setup": ({ server, refreshContent }) => {
				const api = createApi(root, refreshContent);
				server.middlewares.use((req, res, next) => {
					api(req, res).then(
						(handled) => {
							if (!handled) next();
						},
						(err) => send(res, 500, { error: String(err?.message ?? err) }),
					);
				});
			},
		},
	};
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json") {
	res.statusCode = status;
	res.setHeader("Content-Type", type);
	res.setHeader("Cache-Control", "no-store");
	res.end(type === "application/json" ? JSON.stringify(body) : (body as string | Buffer));
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > limit) throw new Error("Request too large");
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks);
}

function frontmatterField(src: string, key: string) {
	const fm = /^---\n([\s\S]*?)\n---/.exec(src)?.[1] ?? "";
	const m = new RegExp(`^${key}:\\s*(.*)$`, "m").exec(fm);
	return m ? m[1].trim().replace(/^['"]|['"]$/g, "") : undefined;
}

/** First line of the body, for entries without a title (news items). */
function firstBodyLine(src: string) {
	const body = src.replace(/^---\n[\s\S]*?\n---\n?/, "");
	const line = body.split("\n").find((l) => l.trim())?.trim();
	if (!line) return undefined;
	const plain = line.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "");
	return plain.length > 70 ? `${plain.slice(0, 69)}…` : plain;
}

/** Why the frontmatter wouldn't parse, or undefined if it's fine. Astro stops on a bad one, so check before saving. */
function frontmatterError(src: string) {
	const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(src)?.[1];
	if (fm === undefined) return undefined;
	try {
		yaml.load(fm);
		return undefined;
	} catch (err) {
		const e = err as { reason?: string; mark?: { line: number }; message: string };
		// js-yaml marks the start of the line after the bad one, counting from 0 inside the frontmatter;
		// +1 lands on the bad line in the file (the same number Astro's own error gives).
		return e.mark ? `${e.reason ?? "invalid YAML"} (line ${e.mark.line + 1})` : e.message;
	}
}

/** The first syntax error in a figure's code, so a half-typed string never reaches the page. (.astro isn't checked.) */
function codeError(src: string, file: string) {
	if (!file.endsWith(".tsx")) return undefined;
	const { diagnostics } = ts.transpileModule(src, {
		fileName: file,
		reportDiagnostics: true,
		compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext },
	});
	const d = diagnostics?.[0];
	if (!d) return undefined;
	const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : "?";
	return `line ${line}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
}

function slugify(title: string) {
	return (
		title
			.toLowerCase()
			.normalize("NFKD")
			.replace(/[̀-ͯ]/g, "")
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 60) || "untitled"
	);
}

type Collection = {
	dir: string; // content folder, relative to the project root
	exts: string[]; // allowed file extensions, preferred first
	images?: string; // folder under public/images for uploads; omitted: no uploads
	label: string;
	template?: (title: string, today: string) => string; // omitted: can't create new entries
	slugPrefix?: (today: string) => string; // prepended to new file names
	code?: boolean; // source code, not Markdown: listed only if a post imports it
	sortByName?: boolean; // list newest file name first instead of last edited first
};

const COLLECTIONS: Record<string, Collection> = {
	page: { dir: "src/content/page", exts: [".md"], images: "pages", label: "Pages" },
	post: {
		dir: "src/content/post",
		exts: [".mdx", ".md"],
		images: "posts",
		label: "Posts",
		template: (title, today) => `---
title: ${JSON.stringify(title)}
description: "A one-sentence summary of the post (10–160 characters)."
publishDate: ${today}
draft: true
---

Start writing here.
`,
	},
	project: {
		dir: "src/content/project",
		exts: [".md", ".mdx"],
		images: "projects",
		label: "Projects",
		template: (title, today) => `---
title: ${JSON.stringify(title)}
description: "What it is, in one sentence (10–160 characters)."
date: ${today.slice(0, 7)}
links:
  - { kind: code, label: Code, href: "https://github.com/" }
draft: true
---

Start writing here.
`,
	},
	news: {
		dir: "src/content/news",
		exts: [".md"],
		images: "news",
		label: "News",
		// The prompt's text becomes the item itself; file names start with the month so they sort.
		template: (text, today) => `---
date: ${today.slice(0, 7)}
link: # optional: paste a URL here to make the whole row a link (then leave links out of the text)
---

${text}
`,
		slugPrefix: (today) => `${today.slice(0, 7)}-`,
		sortByName: true,
	},
	figure: { dir: "src/components/blog/figures", exts: [".tsx", ".astro"], label: "Figures", code: true },
};

function createApi(root: string, refreshContent?: (opts: { loaders?: string[] }) => Promise<void>) {
	const editorDir = path.join(root, "src/editor");
	const config = ["astro.config.ts", "astro.config.mjs"].map((f) => path.join(root, f)).find((f) => existsSync(f));

	const entryFile = (col: Collection, slug: string) => {
		if (!SLUG.test(slug)) return null;
		for (const ext of col.exts) {
			const f = path.join(root, col.dir, slug + ext);
			if (existsSync(f)) return f;
		}
		return null;
	};

	/** Figure name → the posts that import it, as "post/<slug>". */
	const figureUses = async () => {
		const uses = new Map<string, string[]>();
		const { dir, exts } = COLLECTIONS.post;
		for (const f of await readdir(path.join(root, dir))) {
			if (!exts.includes(path.extname(f))) continue;
			const src = await readFile(path.join(root, dir, f), "utf8");
			for (const [, name] of src.matchAll(/^import .*\/figures\/([\w-]+)\.(?:tsx|astro)["']/gm))
				uses.set(name, [...(uses.get(name) ?? []), `post/${f.slice(0, -path.extname(f).length)}`]);
		}
		return uses;
	};

	return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const { pathname } = url;

		// The page itself is plain HTML (not an Astro route) so it doesn't load Vite's HMR client,
		// which reloads every open page whenever a post is saved.
		if (req.method === "GET" && (pathname === "/editor" || pathname === "/editor/")) {
			send(res, 200, await readFile(path.join(editorDir, "index.html"), "utf8"), "text/html; charset=utf-8");
			return true;
		}
		if (req.method === "GET" && pathname === "/__editor/editor.css") {
			send(res, 200, await readFile(path.join(editorDir, "editor.css"), "utf8"), "text/css; charset=utf-8");
			return true;
		}
		if (!pathname.startsWith("/__editor/")) return false;

		if (req.method !== "GET" && req.headers["x-editor"] !== "1") {
			send(res, 403, { error: "Missing X-Editor header" });
			return true;
		}

		// GET /__editor/docs → every editable entry, grouped by collection, newest first
		if (req.method === "GET" && pathname === "/__editor/docs") {
			const out = [];
			const uses = await figureUses();
			for (const [name, col] of Object.entries(COLLECTIONS)) {
				const dir = path.join(root, col.dir);
				if (!existsSync(dir)) continue;
				const files = (await readdir(dir)).filter(
					(f) => col.exts.includes(path.extname(f)) && (!col.code || uses.has(path.parse(f).name)),
				);
				const docs = await Promise.all(
					files.map(async (f) => {
						const full = path.join(dir, f);
						const mtime = (await stat(full)).mtimeMs;
						if (col.code) {
							const { name: slug, ext } = path.parse(f);
							return { collection: name, slug, ext, title: slug, draft: false, mtime, usedIn: uses.get(slug) };
						}
						const src = await readFile(full, "utf8");
						return {
							collection: name,
							slug: f.slice(0, -path.extname(f).length),
							ext: path.extname(f),
							title:
								frontmatterField(src, "title") ??
								([frontmatterField(src, "date"), firstBodyLine(src)].filter(Boolean).join(" · ") ||
									f),
							draft: frontmatterField(src, "draft") === "true",
							mtime,
						};
					}),
				);
				docs.sort((a, b) => (col.sortByName ? b.slug.localeCompare(a.slug) : b.mtime - a.mtime));
				out.push({ collection: name, label: col.label, canCreate: !!col.template, docs });
			}
			send(res, 200, out);
			return true;
		}

		const col = COLLECTIONS[url.searchParams.get("collection") ?? ""];
		if (!col) return send(res, 400, { error: "Unknown collection" }), true;
		const slug = url.searchParams.get("slug") ?? "";

		// GET /__editor/doc?collection=&slug= → source + mtime
		if (req.method === "GET" && pathname === "/__editor/doc") {
			const f = entryFile(col, slug);
			if (!f) return send(res, 404, { error: "No such entry" }), true;
			send(res, 200, { slug, ext: path.extname(f), content: await readFile(f, "utf8"), mtime: (await stat(f)).mtimeMs });
			return true;
		}

		// PUT /__editor/doc?collection=&slug= {content, baseMtime, force}
		if (req.method === "PUT" && pathname === "/__editor/doc") {
			const f = entryFile(col, slug);
			if (!f) return send(res, 404, { error: "No such entry" }), true;
			const { content, baseMtime, force } = JSON.parse((await readBody(req, 5 * 1024 * 1024)).toString("utf8"));
			if (typeof content !== "string") return send(res, 400, { error: "content must be a string" }), true;
			const bad = col.code ? codeError(content, f) : frontmatterError(content);
			if (bad) return send(res, 422, { error: col.code ? bad : `frontmatter ${bad}` }), true;
			const current = (await stat(f)).mtimeMs;
			if (!force && typeof baseMtime === "number" && Math.abs(current - baseMtime) > 1) {
				send(res, 409, { error: "Changed on disk", mtime: current, content: await readFile(f, "utf8") });
				return true;
			}
			await writeFile(f, content, "utf8");
			send(res, 200, { mtime: (await stat(f)).mtimeMs });
			return true;
		}

		// POST /__editor/new?collection= {title} → creates a draft
		if (req.method === "POST" && pathname === "/__editor/new") {
			if (!col.template) return send(res, 400, { error: "This collection can't create entries" }), true;
			const { title } = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8"));
			const clean = String(title ?? "").trim().slice(0, 120) || "Untitled";
			const today = new Date().toISOString().slice(0, 10);
			const base = (col.slugPrefix?.(today) ?? "") + slugify(clean).split("-").slice(0, 8).join("-");
			let s = base;
			for (let n = 2; entryFile(col, s); n++) s = `${base}-${n}`;
			const ext = col.exts[0];
			await mkdir(path.join(root, col.dir), { recursive: true });
			await writeFile(path.join(root, col.dir, s + ext), col.template(clean, today), {
				encoding: "utf8",
				flag: "wx",
			});
			// Astro's dev server can't render an MDX entry that appeared after it started.
			// Touching the config makes it restart (the file's contents are left untouched).
			const restarting = ext === ".mdx" && !!config;
			if (restarting && config) setTimeout(() => void utimes(config, new Date(), new Date()), 300);
			// The dev server doesn't always notice a new file in a content folder, so re-run the loaders.
			else await refreshContent?.({});
			send(res, 200, { slug: s, restarting });
			return true;
		}

		// POST /__editor/upload?collection=&slug=&name= (raw bytes) → saves an image for that entry
		if (req.method === "POST" && pathname === "/__editor/upload") {
			if (!SLUG.test(slug) || !col.images) return send(res, 400, { error: "Can't add images here" }), true;
			const raw = path.basename(url.searchParams.get("name") ?? "image.png").toLowerCase();
			const ext = path.extname(raw);
			if (!IMAGE_EXT.has(ext)) return send(res, 400, { error: `Unsupported image type ${ext}` }), true;
			const base = raw.slice(0, -ext.length).replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "image";
			const dir = path.join(root, "public/images", col.images, slug);
			await mkdir(dir, { recursive: true });
			let name = `${base}${ext}`;
			for (let n = 2; existsSync(path.join(dir, name)); n++) name = `${base}-${n}${ext}`;
			await writeFile(path.join(dir, name), await readBody(req, MAX_UPLOAD));
			send(res, 200, { url: `/images/${col.images}/${slug}/${name}` });
			return true;
		}

		send(res, 404, { error: "Unknown editor endpoint" });
		return true;
	};
}
