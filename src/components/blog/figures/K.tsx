import katex from "katex";
import "katex/dist/katex.min.css";

// Inline KaTeX renderer for math symbols inside plot UI (legends, controls, readouts).
export default function K({ tex }: { tex: string }) {
	const html = katex.renderToString(tex, {
		throwOnError: false,
		displayMode: false,
		strict: "ignore",
	});
	return <span className="katex-inline" dangerouslySetInnerHTML={{ __html: html }} />;
}
