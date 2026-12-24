import { useEffect, useState } from "react";

/** Tracks the site's light/dark theme (set as `data-theme` on <html>). */
export function useIsDark(): boolean {
	const [dark, setDark] = useState(false);
	useEffect(() => {
		const root = document.documentElement;
		const read = () => setDark(root.dataset.theme === "dark");
		read();
		const obs = new MutationObserver(read);
		obs.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
		return () => obs.disconnect();
	}, []);
	return dark;
}

/** Sizes a canvas for the device pixel ratio and returns a context scaled to CSS pixels. */
export function setupCanvas(canvas: HTMLCanvasElement, width: number, height: number) {
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
		canvas.width = Math.round(width * dpr);
		canvas.height = Math.round(height * dpr);
	}
	canvas.style.width = `${width}px`;
	canvas.style.height = `${height}px`;
	const ctx = canvas.getContext("2d");
	if (!ctx) return null;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	return ctx;
}

/** Observes an element's content width. */
export function useWidth(ref: React.RefObject<HTMLElement | null>, fallback = 640): number {
	const [w, setW] = useState(fallback);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		setW(Math.floor(el.getBoundingClientRect().width) || fallback);
		const ro = new ResizeObserver((entries) => {
			const cw = entries[0]?.contentRect.width;
			if (cw) setW(Math.floor(cw));
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, [ref, fallback]);
	return w;
}

export function mulberry32(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function randn(rng: () => number) {
	const u1 = Math.max(rng(), 1e-9);
	const u2 = rng();
	return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export type RGB = [number, number, number];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export function ramp(stops: RGB[], t: number): RGB {
	const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
	const i = Math.min(stops.length - 2, Math.floor(x));
	const f = x - i;
	const a = stops[i];
	const b = stops[i + 1];
	return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
}

const hex = (h: string): RGB => [
	Number.parseInt(h.slice(1, 3), 16),
	Number.parseInt(h.slice(3, 5), 16),
	Number.parseInt(h.slice(5, 7), 16),
];

// Diverging cold → paper → warm, tuned to the site's cream / sienna palette.
const DIVERGING_LIGHT = ["#16325c", "#2f6497", "#6fa3c8", "#bcd8e2", "#f6f0e1", "#f1c59a", "#e08a55", "#b9502a", "#7a2410"].map(hex);
const DIVERGING_DARK = ["#9cd2ff", "#4f9ad6", "#2b6088", "#1c3346", "#1b1816", "#4a2a1b", "#97482a", "#e27843", "#ffc08a"].map(hex);

/** Maps v in [-1, 1] to a diverging colour. */
export function diverging(v: number, dark: boolean): RGB {
	return ramp(dark ? DIVERGING_DARK : DIVERGING_LIGHT, (v + 1) / 2);
}
