import { type CollectionEntry, getCollection } from "astro:content";

export type NewsEntry = CollectionEntry<"news">;

/** News items from src/content/news/, newest first. Drafts only show in dev. */
export async function getNews(): Promise<NewsEntry[]> {
	const items = await getCollection("news", ({ data }) => (import.meta.env.PROD ? !data.draft : true));
	return items.sort((a, b) => b.data.date.localeCompare(a.data.date) || b.id.localeCompare(a.id));
}
