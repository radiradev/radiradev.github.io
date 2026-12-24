# radiradev.github.io

My personal website and blog, at [radiradev.github.io](https://radiradev.github.io). Built with
[Astro](https://astro.build).

## Running it

You need [bun](https://bun.sh) and Node 22.

```sh
bun install
bun dev
```

Then open http://localhost:4321.

| Command           | What it does                                       |
|-------------------|----------------------------------------------------|
| `bun dev`         | Start the dev server, with the editor at `/editor` |
| `bun run build`   | Type-check, build to `dist/`, and index for search |
| `bun run preview` | Preview the production build                       |
| `bun run format`  | Format with Biome and Prettier                     |
| `bun run lint`    | Lint with Biome                                    |

## Writing

All content is in `src/content/`:

- `post/`: blog posts, as `.md` or `.mdx`. The filename becomes the URL.
- `project/`: one file per project, listed on `/projects/`. The newest also show on the home page.
- `news/`: one file per item, with a `date: YYYY-MM` and an optional `link`. All are listed on `/news/`, and the latest
  five show on the home page.
- `page/home.md`: the home page intro.

A post starts with:

```yaml
---
title: "Post title"
publishDate: 2026-01-12
description: "One sentence for previews and search engines."
# updatedDate: 2026-02-01
# draft: true                  # leaves the post out of production builds
# ogImage: "/images/card.png"  # replaces the generated social card
---
```

Everything can also be edited in the browser at `/editor` while `bun dev` is running. To change the words inside a
figure, click them in the preview: the figure's code opens with that text selected. For text on a button or slider, hold
⌘ (or Ctrl/Alt) while clicking.

## Figures

The interactive figures are in `src/components/blog/figures/`. The images and data for the weather post come from
[ECMWF open data](https://www.ecmwf.int/en/forecasts/datasets/open-data) (CC BY 4.0), NOAA's IGRA balloon archive, and
MeteoSwiss. To make them again, install [uv](https://docs.astral.sh/uv/) and run:

```sh
uv run scripts/weather-figures.py --only geneva
```

Leave out `--only` to make all of them. The balloon data takes about 10 minutes.

## Settings

- `src/site.config.ts`: name, links, and menu
- `src/styles/global.css`: colors and fonts
- `astro.config.ts`: site address and plugins

## Deploying

Every push to `main` builds the site and publishes it to GitHub Pages, using `.github/workflows/deploy.yml`.

## Credits

Based on [Astro Sienna](https://github.com/AnjayGoel/astro-sienna) by Anjay Goel, which started from
[astro-theme-cactus](https://github.com/chrismwilliams/astro-theme-cactus) by Chris Williams. The code is under the
[MIT license](./LICENSE).
