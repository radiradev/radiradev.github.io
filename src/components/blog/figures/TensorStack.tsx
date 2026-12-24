import { useEffect, useRef, useState } from "react";

import { useWidth } from "./canvasUtils";

/*
 * The state tensor as a stack of sheets: each sheet is one channel, and one grid point is
 * a column of numbers through all of them. Real fields for 12 Dec 2026, 00 UTC.
 * Images and values.bin come from scripts/weather-figures.py.
 */

const DIR = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/images/tensor`;
// values.bin: int16 [channel][lat][lon], every 2°, from 89°N and 169°W
const NLAT = 90;
const NLON = 180;
const LEFT = 191; // degrees east

const signed = (v: number, unit: string) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(0)} ${unit}`;
const CHANNELS = [
	{ key: "water", name: "Water in the column", scale: 100, format: (v: number) => `${v.toFixed(0)} kg/m²` },
	{ key: "temperature", name: "Temperature at 2 m", scale: 10, format: (v: number) => signed(Math.round(v), "°C") },
	{ key: "pressure", name: "Sea-level pressure", scale: 10, format: (v: number) => `${v.toFixed(0)} hPa` },
	{ key: "wind", name: "East wind at 10 m", scale: 10, format: (v: number) => signed(Math.round(v), "m/s") },
	{ key: "height", name: "Height of 500 hPa", scale: 5, format: (v: number) => `${v.toFixed(0)} m` },
];
const GHOSTS = 3;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export default function TensorStack() {
	const wrapRef = useRef<HTMLDivElement>(null);
	const width = useWidth(wrapRef, 696);
	const [values, setValues] = useState<Int16Array | null>(null);
	const [point, setPoint] = useState({ row: 21, col: 88 }); // 47°N, 7°E: next to Payerne

	useEffect(() => {
		fetch(`${DIR}/values.bin`)
			.then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
			.then((b) => setValues(new Int16Array(b)))
			.catch(() => {}); // the maps still work without the numbers
	}, []);

	// Sheets are sheared rectangles: (u, v) in [0,1]² → x = (1 − v)·S + u·W, y = top + v·H
	const narrow = width < 560;
	const labelW = narrow ? 0 : 176;
	const S = narrow ? 44 : 96;
	const W = width - S - labelW - 2;
	const H = narrow ? 62 : 88;
	const gap = narrow ? 60 : 85; // ≈ H, so every point sits on its own sheet, never over another
	const top = (k: number) => 14 + k * gap;
	const ghostTop = (g: number) => top(CHANNELS.length - 1) + (g + 1) * 12;
	const total = ghostTop(GHOSTS - 1) + H + 6;
	const outline = (y: number) => `M${S + 1},${y}h${W}l${-S},${H}h${-W}Z`;

	const u = point.col / NLON;
	const v = (point.row + 0.5) / NLAT;
	const px = 1 + (1 - v) * S + u * W;
	const py = (k: number) => top(k) + v * H;

	const lat = 89 - point.row * 2;
	const lon = (LEFT + point.col * 2) % 360;
	const where = `${Math.abs(lat)}°${lat < 0 ? "S" : "N"}, ${lon > 180 ? `${360 - lon}°W` : `${lon}°E`}`;
	const read = (k: number) =>
		values ? CHANNELS[k].format(values[(k * NLAT + point.row) * NLON + point.col] / CHANNELS[k].scale) : "–";

	const move = (e: React.PointerEvent<SVGSVGElement>) => {
		const box = e.currentTarget.getBoundingClientRect();
		const x = e.clientX - box.left - 1;
		const y = e.clientY - box.top;
		// the topmost sheet under the pointer wins
		for (let k = 0; k < CHANNELS.length; k++) {
			const vv = (y - top(k)) / H;
			const uu = (x - (1 - vv) * S) / W;
			if (vv < 0 || vv > 1 || uu < 0 || uu >= 1) continue;
			setPoint({ row: Math.min(NLAT - 1, Math.floor(vv * NLAT)), col: Math.min(NLON - 1, Math.floor(uu * NLON)) });
			return;
		}
	};
	const onKey = (e: React.KeyboardEvent) => {
		const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
		if (!d) return;
		e.preventDefault();
		setPoint((p) => ({ row: clamp(p.row + d[0], 0, NLAT - 1), col: (p.col + d[1] + NLON) % NLON }));
	};

	return (
		<div className="wx-fig" ref={wrapRef}>
			<svg
				width={width}
				height={total}
				className="wx-stack"
				role="application"
				aria-label={`Stack of global maps. Arrow keys move the selected grid point. ${where}: ${CHANNELS.map((c, k) => `${c.name} ${read(k)}`).join(", ")}`}
				tabIndex={0}
				onPointerMove={move}
				onPointerDown={move}
				onKeyDown={onKey}
			>
				{Array.from({ length: GHOSTS }, (_, i) => GHOSTS - 1 - i).map((g) => (
					<path key={g} d={outline(ghostTop(g))} className="wx-ghost" opacity={0.85 - g * 0.25} />
				))}
				{CHANNELS.map((_, i) => CHANNELS.length - 1 - i).map((k) => (
					<g key={CHANNELS[k].key}>
						<image
							href={`${DIR}/${CHANNELS[k].key}.webp`}
							width={720}
							height={360}
							preserveAspectRatio="none"
							transform={`matrix(${W / 720} 0 ${-S / 360} ${H / 360} ${S + 1} ${top(k)})`}
						/>
						<path d={outline(top(k))} className="wx-sheet" />
					</g>
				))}
				<line x1={px} x2={px} y1={py(0)} y2={ghostTop(GHOSTS - 1) + v * H} className="wx-column" />
				{CHANNELS.map((c, k) => (
					<circle key={c.key} cx={px} cy={py(k)} r={4} className="wx-dot" />
				))}
				{!narrow &&
					CHANNELS.map((c, k) => (
						<g key={c.key} transform={`translate(${width - labelW + 14} ${top(k) + 22})`}>
							<text>{c.name}</text>
							<text y={18} className="wx-value">
								{read(k)}
							</text>
						</g>
					))}
				{!narrow && (
					<text x={width - labelW + 14} y={ghostTop(GHOSTS - 1) + H - 4}>
						…and about 100 more
					</text>
				)}
			</svg>
			{narrow && (
				<dl className="wx-values">
					{CHANNELS.map((c, k) => (
						<div key={c.key}>
							<dt>{c.name}</dt>
							<dd>{read(k)}</dd>
						</div>
					))}
					<div>
						<dt>…and about 100 more</dt>
					</div>
				</dl>
			)}
			<div className="wx-bar wx-readout">
				<span>
					Grid point <b className="wx-strong">{where}</b>
				</span>
			</div>
		</div>
	);
}
