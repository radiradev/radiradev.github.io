import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";

function removeDupsAndLowerCase(array: string[]) {
	if (!array.length) return array;
	const lowercaseItems = array.map((str) => str.toLowerCase());
	const distinctItems = new Set(lowercaseItems);
	return Array.from(distinctItems);
}

const post = defineCollection({
	loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/post" }),
	schema: ({ image }) =>
		z.object({
			coverImage: z
				.object({
					alt: z.string(),
					caption: z.string().optional(),
					/** Data or image source, shown muted after the caption. */
					credit: z.string().optional(),
					src: image(),
				})
				.optional(),
			description: z.string().min(10).max(160),
			draft: z.boolean().default(false),
			ogImage: z.string().optional(),
			publishDate: z
				.string()
				.or(z.date())
				.transform((val) => new Date(val)),
			tags: z.array(z.string()).default([]).transform(removeDupsAndLowerCase),
			title: z.string().max(120),
			updatedDate: z
				.string()
				.optional()
				.transform((str) => (str ? new Date(str) : undefined)),
		}),
});

const project = defineCollection({
	loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/project" }),
	schema: z.object({
		title: z.string().max(120),
		description: z.string().min(10).max(160),
		/** "YYYY-MM" or "YYYY-MM-DD"; projects are listed newest first. */
		date: z
			.string()
			.or(z.date())
			.transform((val) => new Date(val)),
		/** Optional figure, a path under public/ (e.g. /images/projects/<slug>/cover.jpg). */
		image: z.string().optional(),
		imageAlt: z.string().default(""),
		links: z
			.array(
				z.object({
					kind: z.enum(["paper", "code", "weights", "data", "demo", "docs", "website"]),
					label: z.string(),
					href: z.string().url(),
				}),
			)
			.default([]),
		featured: z.boolean().default(false),
		draft: z.boolean().default(false),
	}),
});

const page = defineCollection({
	loader: glob({ pattern: "**/*.md", base: "./src/content/page" }),
	schema: z.object({
		title: z.string().max(120),
		description: z.string().max(160).optional(),
	}),
});

// One file per item in src/content/news/: `date` (YYYY-MM) and an optional `link` in the
// frontmatter, the sentence itself as the body.
const news = defineCollection({
	loader: glob({ pattern: "**/*.md", base: "./src/content/news" }),
	schema: z.object({
		date: z.string().regex(/^\d{4}-\d{2}$/, "date must be YYYY-MM"),
		/** If set, the whole row links here (so don't put links in the text as well). */
		link: z.string().url().nullish(),
		draft: z.boolean().default(false),
	}),
});

export const collections = { post, page, project, news };
