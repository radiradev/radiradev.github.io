import { siteConfig } from "@/site-config";
import { absoluteUrl } from "@/utils/path";

/**
 * Schema.org Person for the site's author, built from `profile` in site.config.ts.
 * Search engines read this to know who you are, what you do and where you work.
 */
export function personSchema(site: URL | string | undefined) {
	const p = siteConfig.profile;
	const sameAs = [p?.github, p?.linkedin, p?.twitter, p?.mastodon, p?.scholar].filter(
		(u): u is string => !!u,
	);
	return {
		"@type": "Person" as const,
		name: p?.name ?? siteConfig.author,
		url: absoluteUrl("/", site),
		...(p?.jobTitle && { jobTitle: p.jobTitle }),
		...(p?.employer && {
			worksFor: {
				"@type": "Organization" as const,
				name: p.employer,
				...(p.employerUrl && { url: p.employerUrl }),
			},
		}),
		...(p?.alumni && { alumniOf: { "@type": "Organization" as const, name: p.alumni } }),
		...(p?.avatar && { image: absoluteUrl(p.avatar, site) }),
		...(sameAs.length > 0 && { sameAs }),
	};
}
