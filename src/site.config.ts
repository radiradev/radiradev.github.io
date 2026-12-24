import type { SiteConfig } from "@/types";
import type { AstroExpressiveCodeOptions } from "astro-expressive-code";

export const siteConfig: SiteConfig = {
	author: "Radi Radev",
	date: {
		locale: "en-GB",
		options: {
			day: "numeric",
			month: "short",
			year: "numeric",
		},
	},
	description:
		"Machine learning scientist at MeteoSwiss, working on AI weather forecasting. Previously at CERN on the DUNE neutrino experiment.",
	lang: "en-GB",
	ogLocale: "en_GB",
	sortPostsByUpdatedDate: false,
	title: "Radi Radev",
	hideThemeCredit: true,
	profile: {
		name: "Radi Radev",
		email: "radi.radev.uk@gmail.com",
		github: "https://github.com/radiradev",
		linkedin: "https://www.linkedin.com/in/radi-radev-9892b6156/",
		scholar: "https://scholar.google.com/citations?user=EfAIpcoAAAAJ",
		jobTitle: "Machine Learning Scientist",
		employer: "MeteoSwiss",
		employerUrl: "https://www.meteoswiss.admin.ch/",
		alumni: "",
	},
};

export const menuLinks: { path: string; title: string }[] = [
	{
		path: "/",
		title: "Home",
	},
	{
		path: "/posts/",
		title: "Posts",
	},
	{
		path: "/projects/",
		title: "Projects",
	},
];

export const expressiveCodeOptions: AstroExpressiveCodeOptions = {
	styleOverrides: {
		borderRadius: "4px",
		codeBackground: ({ theme }) => (theme.type === "light" ? "#f3efe5" : "#1a1816"),
		codeFontFamily:
			'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;',
		codeFontSize: "0.875rem",
		codeLineHeight: "1.7142857rem",
		codePaddingInline: "1rem",
		frames: {
			editorActiveTabBackground: ({ theme }) => (theme.type === "light" ? "#f3efe5" : "#1a1816"),
			editorTabBarBackground: ({ theme }) => (theme.type === "light" ? "#ebe7d9" : "#161412"),
			frameBoxShadowCssValue: "none",
			terminalBackground: ({ theme }) => (theme.type === "light" ? "#f3efe5" : "#1a1816"),
			terminalTitlebarBackground: ({ theme }) => (theme.type === "light" ? "#ebe7d9" : "#161412"),
		},
		uiLineHeight: "inherit",
	},
	themeCssSelector(theme, { styleVariants }) {
		if (styleVariants.length >= 2) {
			const baseTheme = styleVariants[0]?.theme;
			const altTheme = styleVariants.find((v) => v.theme.type !== baseTheme?.type)?.theme;
			if (theme === baseTheme || theme === altTheme) return `[data-theme='${theme.type}']`;
		}
		return `[data-theme="${theme.name}"]`;
	},
	themes: ["min-dark", "min-light"],
	useThemedScrollbars: false,
};
