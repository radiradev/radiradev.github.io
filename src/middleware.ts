import { defineMiddleware } from "astro:middleware";

// Pages whose interactive widgets rely on SharedArrayBuffer (threaded
// WebAssembly). Browsers only expose SAB when the page is cross-origin
// isolated, which requires both of these headers.
//
// Scoped to the ENIAC post so other pages don't have to revisit their
// cross-origin resource loading (every cross-origin asset would otherwise
// need to opt-in via CORP or CORS).
const COI_PATHS = ["/posts/eniac-forecast/"];

export const onRequest = defineMiddleware(async (context, next) => {
	const response = await next();
	const path = new URL(context.request.url).pathname;
	if (COI_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) {
		response.headers.set("Cross-Origin-Opener-Policy", "same-origin");
		response.headers.set("Cross-Origin-Embedder-Policy", "require-corp");
		// Document policy enables SAB-needed APIs even on browsers that gate
		// them behind document policy as well as COOP/COEP.
		response.headers.set("Document-Policy", "include-js-call-stacks-in-crash-reports");
	}
	return response;
});
