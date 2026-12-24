import { type CollectionEntry, getCollection } from "astro:content";

/** All projects, newest first. Drafts are excluded in production builds. */
export async function getAllProjects(): Promise<CollectionEntry<"project">[]> {
	const projects = await getCollection("project", ({ data }) => (import.meta.env.PROD ? !data.draft : true));
	return projects.sort(
		(a, b) => Number(b.data.featured) - Number(a.data.featured) || b.data.date.getTime() - a.data.date.getTime(),
	);
}
