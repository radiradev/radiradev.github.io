// One-shot icon generator: writes public/icon.png with a large serif "R" in
// the site's sienna accent on the cream background. Run with `bun run scripts/build-icon.ts`.
import { writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";

const SIZE = 512;
const BG = "#f6f1e6";   // cream — matches original icon background
const FG = "#8a4423";   // sienna — matches --theme-accent

// Embed Newsreader so the glyph matches the body serif.
const FONT_PATH = resolve(
	process.cwd(),
	"node_modules/@fontsource-variable/newsreader/files/newsreader-latin-wght-normal.woff2",
);
const fontBuffer = readFileSync(FONT_PATH);

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="0" fill="${BG}"/>
  <text x="256" y="256"
        fill="${FG}"
        font-family="Newsreader Variable, Newsreader, Iowan Old Style, Georgia, serif"
        font-weight="500"
        font-size="430"
        text-anchor="middle"
        dominant-baseline="central"
        font-style="normal">R</text>
</svg>`;

const resvg = new Resvg(svg, {
	background: BG,
	fitTo: { mode: "width", value: SIZE },
	font: {
		fontBuffers: [fontBuffer],
		defaultFontFamily: "Newsreader Variable",
		loadSystemFonts: true,
	},
});
const png = resvg.render().asPng();
const outPath = resolve(process.cwd(), "public/icon.png");
writeFileSync(outPath, png);
console.log(`wrote ${outPath} (${png.byteLength} bytes)`);
