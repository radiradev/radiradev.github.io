import { useEffect, useRef, useState } from "react";

import { type RGB, ramp, setupCanvas, useIsDark, useWidth } from "./canvasUtils";

/*
 * From the sphere to the tensor.
 * Left: real ERA5 500 hPa data (5 Jan 1990, 12 UTC) on the 64 × 32 WeatherBench 2 grid.
 * Right: the same numbers the way a network receives them — a 32 × 64 image per variable —
 * and how wide each grid cell really is at every latitude.
 */

const DEG = Math.PI / 180;
const DATA_URL = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/data/era5_500_1990-01-05T12.bin`;
const KM_PER_DEG = 111.32;

type ERA5 = { nlon: number; nlat: number; ch: Float32Array[] };

async function load(): Promise<ERA5> {
	const buf = await fetch(DATA_URL).then((r) => r.arrayBuffer());
	const dv = new DataView(buf);
	const nlon = dv.getUint32(0, true);
	const nlat = dv.getUint32(4, true);
	let off = 8 + 4 * (nlon + nlat);
	const take = () => {
		const raw = new Float32Array(buf.slice(off, off + nlon * nlat * 4));
		off += nlon * nlat * 4;
		// file is [lon][lat] (lat from −90); store [row][lon] with row 0 = north
		const out = new Float32Array(nlon * nlat);
		for (let i = 0; i < nlon; i++) for (let j = 0; j < nlat; j++) out[(nlat - 1 - j) * nlon + i] = raw[i * nlat + j];
		return out;
	};
	const z = take().map((v) => v / 9.80665);
	const u = take();
	const v = take();
	return { nlon, nlat, ch: [z, u, v] };
}

const hex = (h: string): RGB => [
	Number.parseInt(h.slice(1, 3), 16),
	Number.parseInt(h.slice(3, 5), 16),
	Number.parseInt(h.slice(5, 7), 16),
];

// Height is a magnitude → perceptually uniform sequential (viridis).
const VIRIDIS = ["#440154", "#482878", "#3e4989", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6ece58", "#b5de2b", "#fde725"].map(hex);
// Winds have a sign (direction) → diverging around zero, purple ↔ orange.
const PUOR_LIGHT = ["#3b0f6f", "#5e3c99", "#8f79bd", "#c5bbe0", "#f6f0e1", "#fcd29f", "#f1a340", "#c66a0f", "#7f3b08"].map(hex);
const PUOR_DARK = ["#cdb8ff", "#9a7fe0", "#5e4a9a", "#2f2742", "#1b1816", "#4a3014", "#a5631a", "#ec9a35", "#ffd08f"].map(hex);

const VARIABLES = [
	{ key: "z", label: "Geopotential height", unit: "m", lo: 4950, hi: 5950, digits: 0, ends: ["low", "high"], seq: true },
	{ key: "u", label: "East wind", unit: "m/s", lo: -40, hi: 40, digits: 1, ends: ["westward", "eastward"], seq: false },
	{ key: "v", label: "North wind", unit: "m/s", lo: -30, hi: 30, digits: 1, ends: ["southward", "northward"], seq: false },
];

function paletteColour(varIdx: number, value: number, dark: boolean): RGB {
	const v = VARIABLES[varIdx];
	const t = (value - v.lo) / (v.hi - v.lo);
	return v.seq ? ramp(VIRIDIS, t) : ramp(dark ? PUOR_DARK : PUOR_LIGHT, t);
}

/** Bilinear sample, row 0 = north. */
function sample(d: ERA5, f: Float32Array, lat: number, lon: number) {
	const gy = ((90 - lat) / 180) * (d.nlat - 1);
	const gx = ((((lon % 360) + 360) % 360) / 360) * d.nlon;
	const j0 = Math.min(d.nlat - 2, Math.max(0, Math.floor(gy)));
	const fy = Math.min(1, Math.max(0, gy - j0));
	const i0 = Math.floor(gx) % d.nlon;
	const i1 = (i0 + 1) % d.nlon;
	const fx = gx - Math.floor(gx);
	return (
		f[j0 * d.nlon + i0] * (1 - fx) * (1 - fy) +
		f[j0 * d.nlon + i1] * fx * (1 - fy) +
		f[(j0 + 1) * d.nlon + i0] * (1 - fx) * fy +
		f[(j0 + 1) * d.nlon + i1] * fx * fy
	);
}

type Cell = { i: number; j: number }; // lon index, row (0 = north)

export default function GlobeTensor() {
	const wrapRef = useRef<HTMLDivElement>(null);
	const globeRef = useRef<HTMLCanvasElement>(null);
	const flatRef = useRef<HTMLCanvasElement>(null);
	const width = useWidth(wrapRef, 696);
	const dark = useIsDark();
	const [data, setData] = useState<ERA5 | null>(null);
	const [failed, setFailed] = useState(false);
	const [varIdx, setVarIdx] = useState(0);
	const [cell, setCell] = useState<Cell | null>({ i: 8, j: 6 });
	const [view, setView] = useState({ lon0: 20, lat0: 38 });
	const drag = useRef<null | { x: number; y: number; lon0: number; lat0: number }>(null);

	useEffect(() => {
		load().then(setData, () => setFailed(true));
	}, []);

	const variable = VARIABLES[varIdx];
	const colour = (v: number) => paletteColour(varIdx, v, dark);

	// Layout: globe | (tensor image + cell-size chart); stacked on narrow screens.
	const narrow = width < 560;
	const G = narrow ? Math.min(width, 320) : Math.min(300, Math.floor(width * 0.43));
	const colW = narrow ? width : width - G - 28;
	const R = G / 2 - 6;
	const flatH = Math.round(colW / 2);
	const chartH = 96;

	const dLat = data ? 180 / (data.nlat - 1) : 1;
	const dLon = data ? 360 / data.nlon : 1;

	// --- globe ---
	useEffect(() => {
		const canvas = globeRef.current;
		if (!canvas || !data) return;
		const ctx = setupCanvas(canvas, G, G);
		if (!ctx) return;
		const res = Math.min(window.devicePixelRatio || 1, 2);
		const S = Math.round(2 * R * res);
		const img = ctx.createImageData(S, S);
		const { lon0, lat0 } = view;
		const sp0 = Math.sin(lat0 * DEG);
		const cp0 = Math.cos(lat0 * DEG);
		const f = data.ch[varIdx];
		for (let py = 0; py < S; py++) {
			const y = 1 - (2 * (py + 0.5)) / S;
			for (let px = 0; px < S; px++) {
				const x = (2 * (px + 0.5)) / S - 1;
				const r2 = x * x + y * y;
				if (r2 > 1) continue;
				const p = (py * S + px) * 4;
				const zz = Math.sqrt(1 - r2);
				const lat = Math.asin(zz * sp0 + y * cp0) / DEG;
				const lon = lon0 + Math.atan2(x, zz * cp0 - y * sp0) / DEG;
				const [r, g, b] = colour(sample(data, f, lat, lon));
				const shade = 0.78 + 0.22 * zz; // gentle limb darkening
				img.data[p] = r * shade;
				img.data[p + 1] = g * shade;
				img.data[p + 2] = b * shade;
				img.data[p + 3] = Math.min(255, (1 - r2) * 4000); // anti-aliased edge
			}
		}
		const off = document.createElement("canvas");
		off.width = S;
		off.height = S;
		off.getContext("2d")?.putImageData(img, 0, 0);
		ctx.clearRect(0, 0, G, G);
		ctx.drawImage(off, G / 2 - R, G / 2 - R, 2 * R, 2 * R);

		const project = (lat: number, lon: number) => {
			const phi = lat * DEG;
			const dl = (lon - lon0) * DEG;
			return {
				x: G / 2 + R * Math.cos(phi) * Math.sin(dl),
				y: G / 2 - R * (cp0 * Math.sin(phi) - sp0 * Math.cos(phi) * Math.cos(dl)),
				vis: sp0 * Math.sin(phi) + cp0 * Math.cos(phi) * Math.cos(dl),
			};
		};
		// cell edges at the data resolution: meridians converge at the poles
		ctx.strokeStyle = dark ? "rgba(244,240,227,0.22)" : "rgba(37,32,27,0.16)";
		ctx.lineWidth = 0.6;
		ctx.beginPath();
		const polyline = (pts: [number, number][]) => {
			let pen = false;
			for (const [la, lo] of pts) {
				const p = project(la, lo);
				if (p.vis > 0) {
					if (pen) ctx.lineTo(p.x, p.y);
					else ctx.moveTo(p.x, p.y);
					pen = true;
				} else pen = false;
			}
		};
		for (let j = 0; j < data.nlat - 1; j++) {
			const la = 90 - (j + 0.5) * dLat;
			polyline(Array.from({ length: 121 }, (_, k) => [la, k * 3] as [number, number]));
		}
		for (let i = 0; i < data.nlon; i++) {
			const lo = (i + 0.5) * dLon;
			polyline(Array.from({ length: 91 }, (_, k) => [-90 + k * 2, lo] as [number, number]));
		}
		ctx.stroke();
		ctx.beginPath();
		ctx.arc(G / 2, G / 2, R, 0, Math.PI * 2);
		ctx.strokeStyle = dark ? "rgba(244,240,227,0.3)" : "rgba(37,32,27,0.25)";
		ctx.lineWidth = 1;
		ctx.stroke();

		if (cell) {
			const la = 90 - cell.j * dLat;
			const lo = cell.i * dLon;
			const a = Math.min(90, la + dLat / 2);
			const b = Math.max(-90, la - dLat / 2);
			const pts: [number, number][] = [];
			for (let k = 0; k <= 8; k++) pts.push([a, lo - dLon / 2 + (dLon * k) / 8]);
			for (let k = 0; k <= 8; k++) pts.push([b, lo + dLon / 2 - (dLon * k) / 8]);
			ctx.beginPath();
			pts.forEach(([p, q], k) => {
				const s = project(p, q);
				if (k) ctx.lineTo(s.x, s.y);
				else ctx.moveTo(s.x, s.y);
			});
			ctx.closePath();
			ctx.strokeStyle = dark ? "#f4f0e3" : "#25201b";
			ctx.lineWidth = 1.8;
			ctx.stroke();
		}
	}, [data, view, cell, dark, varIdx, G, R]);

	// --- tensor image: one square per grid value ---
	useEffect(() => {
		const canvas = flatRef.current;
		if (!canvas || !data) return;
		const ctx = setupCanvas(canvas, colW, flatH);
		if (!ctx) return;
		const off = document.createElement("canvas");
		off.width = data.nlon;
		off.height = data.nlat;
		const o = off.getContext("2d");
		if (!o) return;
		const im = o.createImageData(data.nlon, data.nlat);
		const f = data.ch[varIdx];
		for (let k = 0; k < f.length; k++) {
			const [r, g, b] = colour(f[k]);
			im.data[4 * k] = r;
			im.data[4 * k + 1] = g;
			im.data[4 * k + 2] = b;
			im.data[4 * k + 3] = 255;
		}
		o.putImageData(im, 0, 0);
		ctx.clearRect(0, 0, colW, flatH);
		ctx.imageSmoothingEnabled = false;
		ctx.drawImage(off, 0, 0, colW, flatH);
		const cw = colW / data.nlon;
		const ch = flatH / data.nlat;
		ctx.strokeStyle = dark ? "rgba(244,240,227,0.12)" : "rgba(37,32,27,0.1)";
		ctx.lineWidth = 0.5;
		ctx.beginPath();
		for (let i = 1; i < data.nlon; i++) {
			ctx.moveTo(i * cw, 0);
			ctx.lineTo(i * cw, flatH);
		}
		for (let j = 1; j < data.nlat; j++) {
			ctx.moveTo(0, j * ch);
			ctx.lineTo(colW, j * ch);
		}
		ctx.stroke();
		if (cell) {
			ctx.strokeStyle = dark ? "#f4f0e3" : "#25201b";
			ctx.lineWidth = 1.8;
			ctx.strokeRect(cell.i * cw, cell.j * ch, cw, ch);
		}
	}, [data, cell, dark, varIdx, colW, flatH]);

	// --- interaction ---
	const cellFromLatLon = (lat: number, lon: number): Cell | null =>
		data
			? {
					i: Math.round((((lon % 360) + 360) % 360) / dLon) % data.nlon,
					j: Math.min(data.nlat - 1, Math.max(0, Math.round((90 - lat) / dLat))),
				}
			: null;
	const globeLatLon = (x: number, y: number) => {
		const gx = (x - G / 2) / R;
		const gy = -(y - G / 2) / R;
		const r2 = gx * gx + gy * gy;
		if (r2 > 1) return null;
		const zz = Math.sqrt(1 - r2);
		const sp0 = Math.sin(view.lat0 * DEG);
		const cp0 = Math.cos(view.lat0 * DEG);
		return {
			lat: Math.asin(zz * sp0 + gy * cp0) / DEG,
			lon: view.lon0 + Math.atan2(gx, zz * cp0 - gy * sp0) / DEG,
		};
	};
	const local = (e: React.PointerEvent<HTMLCanvasElement>) => {
		const r = e.currentTarget.getBoundingClientRect();
		return { x: e.clientX - r.left, y: e.clientY - r.top };
	};

	// --- readout values ---
	const lat = cell ? 90 - cell.j * dLat : 0;
	const lon = cell ? cell.i * dLon : 0;
	const value = data && cell ? (data.ch[varIdx][cell.j * data.nlon + cell.i] ?? null) : null;
	const kmEq = dLon * KM_PER_DEG;
	const kmHere = kmEq * Math.cos(lat * DEG);
	const fmtLat = (l: number) => (Math.abs(l) < 0.05 ? "0°" : `${Math.abs(l).toFixed(1)}°${l >= 0 ? "N" : "S"}`);
	const fmtLon = (l: number) => (l <= 180 ? `${l.toFixed(1)}°E` : `${(360 - l).toFixed(1)}°W`);

	// --- cell-size chart geometry ---
	const cx = (la: number) => ((la + 90) / 180) * colW;
	const cy = (km: number) => 20 + (1 - km / kmEq) * (chartH - 40);
	let curve = "";
	for (let la = -90; la <= 90; la += 2) curve += `${la === -90 ? "M" : "L"}${cx(la).toFixed(1)},${cy(kmEq * Math.cos(la * DEG)).toFixed(1)}`;

	const legendStops = Array.from({ length: 11 }, (_, k) => {
		const [r, g, b] = paletteColour(varIdx, variable.lo + ((variable.hi - variable.lo) * k) / 10, dark);
		return `rgb(${r | 0},${g | 0},${b | 0}) ${k * 10}%`;
	}).join(", ");

	return (
		<div className="wx-fig" ref={wrapRef}>
			<div className="wx-bar" style={{ marginTop: 0, marginBottom: 14 }}>
				<span className="wx-label">Variable</span>
				<div className="wx-segmented" role="group" aria-label="Variable shown">
					{VARIABLES.map((v, k) => (
						<button key={v.key} type="button" aria-pressed={varIdx === k} onClick={() => setVarIdx(k)}>
							{v.label}
						</button>
					))}
				</div>
			</div>

			<div
				style={{
					display: "flex",
					gap: 28,
					flexDirection: narrow ? "column" : "row",
					alignItems: narrow ? "center" : "flex-start",
				}}
			>
				<div style={{ width: G }}>
					<div className="wx-label" style={{ marginBottom: 6 }}>
						<span className="wx-strong">On the sphere</span> · drag to rotate
					</div>
					<canvas
						ref={globeRef}
						style={{ display: "block", cursor: "grab", touchAction: "none" }}
						onPointerDown={(e) => {
							const p = local(e);
							e.currentTarget.setPointerCapture(e.pointerId);
							drag.current = { x: p.x, y: p.y, ...view };
						}}
						onPointerMove={(e) => {
							const p = local(e);
							const d = drag.current;
							if (d) {
								setView({
									lon0: d.lon0 - ((p.x - d.x) / R) * 70,
									lat0: Math.max(-85, Math.min(85, d.lat0 + ((p.y - d.y) / R) * 70)),
								});
								return;
							}
							const g = globeLatLon(p.x, p.y);
							if (g) setCell(cellFromLatLon(g.lat, g.lon));
						}}
						onPointerUp={() => {
							drag.current = null;
						}}
					/>
				</div>

				<div style={{ width: colW }}>
					<div className="wx-label" style={{ marginBottom: 6 }}>
						<span className="wx-strong">In the tensor</span> · {data ? `${data.nlat} × ${data.nlon}` : "32 × 64"}, every cell
						the same size
					</div>
					<div style={{ position: "relative" }}>
						<canvas
							ref={flatRef}
							style={{ display: "block", cursor: "crosshair", borderRadius: 3 }}
							onPointerMove={(e) => {
								if (!data) return;
								const p = local(e);
								// clamp: pointer coordinates can fall a fraction of a pixel outside the canvas
								setCell({
									i: Math.min(data.nlon - 1, Math.max(0, Math.floor((p.x / colW) * data.nlon))),
									j: Math.min(data.nlat - 1, Math.max(0, Math.floor((p.y / flatH) * data.nlat))),
								});
							}}
						/>
						{!data && (
							<div className="wx-label" style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
								{failed ? "Could not load ERA5 data." : "Loading ERA5…"}
							</div>
						)}
					</div>
					<div className="wx-legend" style={{ marginTop: 6, gap: 8 }}>
						<span>
							{variable.lo} {variable.unit} <span style={{ opacity: 0.7 }}>{variable.ends[0]}</span>
						</span>
						<span
							style={{ flex: 1, height: 6, borderRadius: 3, background: `linear-gradient(90deg, ${legendStops})` }}
						/>
						<span>
							<span style={{ opacity: 0.7 }}>{variable.ends[1]}</span> {variable.hi > 0 && !variable.seq ? "+" : ""}
							{variable.hi} {variable.unit}
						</span>
					</div>

					<div className="wx-label" style={{ marginTop: 16, marginBottom: 2 }}>
						<span className="wx-strong">How wide is a cell?</span> East–west, by latitude
					</div>
					<svg width={colW} height={chartH} role="img" aria-label="Grid cell width against latitude">
						<path d={`${curve}L${cx(90)},${cy(0)}L${cx(-90)},${cy(0)}Z`} fill="var(--wx-band-fc)" />
						<path d={curve} fill="none" stroke="var(--wx-fc)" strokeWidth={1.8} />
						<line x1={0} x2={colW} y1={cy(0)} y2={cy(0)} stroke="var(--wx-grid)" />
						{[
							[-90, "90°S", "start"],
							[-45, "45°S", "middle"],
							[0, "equator", "middle"],
							[45, "45°N", "middle"],
							[90, "90°N", "end"],
						].map(([la, label, anchor]) => (
							<text key={label as string} x={cx(la as number)} y={chartH - 4} textAnchor={anchor as "start" | "middle" | "end"}>
								{label}
							</text>
						))}
						{cell && (
							<g>
								<line x1={cx(lat)} x2={cx(lat)} y1={cy(kmHere)} y2={cy(0)} stroke="var(--wx-an)" strokeDasharray="2 2" />
								<circle cx={cx(lat)} cy={cy(kmHere)} r={4} fill="var(--wx-an)" />
								<text
									x={Math.min(colW - 24, Math.max(24, cx(lat)))}
									y={cy(kmHere) - 11}
									textAnchor="middle"
									style={{ fill: "var(--wx-an)", fontWeight: 600 }}
								>
									{kmHere.toFixed(0)} km
								</text>
							</g>
						)}
					</svg>
				</div>
			</div>

			<div className="wx-bar wx-readout" style={{ marginTop: 12 }}>
				{cell && value !== null ? (
					<span>
						<span className="wx-strong">
							{fmtLat(lat)}, {fmtLon(lon)}
						</span>
						: {variable.label.toLowerCase()} {value.toFixed(variable.digits)} {variable.unit} · cell {kmHere.toFixed(0)} km
						wide, vs {kmEq.toFixed(0)} km at the equator
					</span>
				) : (
					<span>Hover the globe or the grid to pick a cell.</span>
				)}
			</div>
		</div>
	);
}
