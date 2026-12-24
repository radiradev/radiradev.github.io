import { useEffect, useMemo, useRef, useState } from "react";

import { mulberry32, randn, useWidth } from "./canvasUtils";

/*
 * The data-assimilation cycle, one step at a time, on a single slice of the atmosphere
 * (a quantity around one latitude circle).
 *   1. Forecast — the model's guess and its uncertainty
 *   2. Observe  — a few stations report noisy measurements
 *   3. Correct  — optimal interpolation pulls the forecast toward the observations,
 *                 weighting each by its uncertainty and spreading it over a correlation length
 *   → then run the model 6 hours forward and repeat.
 */

const N = 180; // grid points, every 2° of longitude
const DX = 360 / N;
const CYCLE_H = 6;
const MODEL_SPEED = 1.15; // °/h — the forecast model's (slightly wrong) advection speed
const Q = 0.12; // forecast error variance added per cycle
const CORR_L = 18; // ° — background error correlation length
const STATIONS = [16, 30, 44, 58, 212, 226, 244, 296, 312];

const WAVES = [
	{ k: 1, a: 0.42, c: 1.9, ph: 0.4 },
	{ k: 2, a: 0.34, c: 0.6, ph: 2.0 },
	{ k: 3, a: 0.26, c: 1.0, ph: 4.1 },
	{ k: 4, a: 0.18, c: 2.0, ph: 1.0 },
	{ k: 6, a: 0.12, c: 0.45, ph: 5.2 },
	{ k: 9, a: 0.07, c: 1.7, ph: 3.3 },
];

const DEG = Math.PI / 180;
const truthAt = (x: number, t: number) =>
	WAVES.reduce(
		(s, w) => s + w.a * (1 + 0.3 * Math.sin(t / (30 + 5 * w.k) + w.ph)) * Math.sin(w.k * (x - w.c * t) * DEG + w.ph),
		0,
	);
const truthGrid = (t: number) => Float64Array.from({ length: N }, (_, i) => truthAt(i * DX, t));

/** Shift a periodic grid east by `deg` with linear interpolation. */
function advect(f: Float64Array, deg: number) {
	const s = deg / DX;
	const si = Math.floor(s);
	const fr = s - si;
	return Float64Array.from({ length: N }, (_, i) => {
		const a = f[(((i - si - 1) % N) + N) % N];
		const b = f[(((i - si) % N) + N) % N];
		return a * fr + b * (1 - fr);
	});
}

const wrapD = (d: number) => {
	const m = ((d % 360) + 360) % 360;
	return m > 180 ? 360 - m : m;
};

/** Optimal interpolation with flow-independent Gaussian correlations. */
function analyse(fc: Float64Array, varF: Float64Array, obs: number[], sigmaO: number) {
	const M = STATIONS.length;
	const idx = STATIONS.map((s) => Math.round(s / DX) % N);
	const sd = Float64Array.from(varF, Math.sqrt);
	const corr = (i: number, j: number) => Math.exp(-(wrapD((i - j) * DX) ** 2) / (2 * CORR_L ** 2));
	// A = H B Hᵀ + R
	const A: number[][] = idx.map((i, a) => idx.map((j, b) => sd[i] * sd[j] * corr(i, j) + (a === b ? sigmaO ** 2 : 0)));
	// invert A (small: Gauss–Jordan)
	const inv = A.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
	for (let c = 0; c < M; c++) {
		let p = c;
		for (let r = c + 1; r < M; r++) if (Math.abs(inv[r][c]) > Math.abs(inv[p][c])) p = r;
		[inv[c], inv[p]] = [inv[p], inv[c]];
		const d = inv[c][c];
		for (let k = 0; k < 2 * M; k++) inv[c][k] /= d;
		for (let r = 0; r < M; r++) {
			if (r === c) continue;
			const f = inv[r][c];
			for (let k = 0; k < 2 * M; k++) inv[r][k] -= f * inv[c][k];
		}
	}
	const Ainv = inv.map((row) => row.slice(M));
	const innov = idx.map((i, a) => obs[a] - fc[i]);
	const w = Ainv.map((row) => row.reduce((s, v, b) => s + v * innov[b], 0));
	const an = new Float64Array(N);
	const varA = new Float64Array(N);
	for (let i = 0; i < N; i++) {
		const bh = idx.map((j) => sd[i] * sd[j] * corr(i, j));
		an[i] = fc[i] + bh.reduce((s, v, a) => s + v * w[a], 0);
		let q = 0;
		for (let a = 0; a < M; a++) for (let b = 0; b < M; b++) q += bh[a] * Ainv[a][b] * bh[b];
		varA[i] = Math.max(1e-4, varF[i] - q);
	}
	return { an, varA, innov };
}

const rms = (a: Float64Array, b: Float64Array) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / N);

type Stage = 0 | 1 | 2; // forecast, observe, correct
type Snapshot = { t: number; mean: Float64Array; var: Float64Array; truth: Float64Array };

const STEP_TEXT = [
	<>
		<span className="wx-strong">Forecast.</span> The model's prediction (blue) and its uncertainty (shaded). It is close to
		the truth (dashed) but not on it, and we never actually get to see the truth.
	</>,
	<>
		<span className="wx-strong">Observe.</span> Weather stations report measurements, each with its own error bar. The dotted
		lines show how far each one disagrees with the forecast. Nobody is measuring over the ocean.
	</>,
	<>
		<span className="wx-strong">Correct.</span> The <em>analysis</em> (orange) pulls the forecast toward each observation,
		by an amount set by how much we trust the forecast versus the station, and spreads the correction to nearby points.
		Near stations the uncertainty collapses; over the ocean nothing changes.
	</>,
];
const FORWARD_TEXT = (
	<>
		<span className="wx-strong">Step forward.</span> Run the model 6 hours from the analysis. Its errors grow again, and the
		cycle repeats. A reanalysis is this loop run for decades.
	</>
);

function initial(): Snapshot {
	const truth0 = truthGrid(0);
	const mean = advect(truth0, 14).map((v) => v * 0.85);
	return { t: 0, mean, var: new Float64Array(N).fill(0.09), truth: truth0 };
}

export default function AssimilationSteps() {
	const wrapRef = useRef<HTMLDivElement>(null);
	const width = useWidth(wrapRef, 696);
	const [sigmaO, setSigmaO] = useState(0.08);
	const [stage, setStage] = useState<Stage>(0);
	const [forecast, setForecast] = useState<Snapshot>(initial);
	const [cycle, setCycle] = useState(0);
	const [auto, setAuto] = useState(false);
	// animation: 0 → 1 tween between what is drawn and the next state
	const [tween, setTween] = useState<{ from: Snapshot; to: Snapshot; p: number; kind: "correct" | "forward" } | null>(null);

	const obs = useMemo(() => {
		const rng = mulberry32(1000 + cycle * 97);
		return STATIONS.map((s) => truthAt(s, forecast.t) + sigmaO * randn(rng));
	}, [cycle, forecast.t, sigmaO]);

	const analysis = useMemo(() => {
		const { an, varA, innov } = analyse(forecast.mean, forecast.var, obs, sigmaO);
		return { snap: { ...forecast, mean: an, var: varA } as Snapshot, innov };
	}, [forecast, obs, sigmaO]);

	const runTween = (from: Snapshot, to: Snapshot, kind: "correct" | "forward", done: () => void) => {
		const start = performance.now();
		const dur = kind === "forward" ? 1100 : 800;
		const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const tick = (now: number) => {
			const raw = reduce ? 1 : Math.min(1, (now - start) / dur);
			const p = raw < 0.5 ? 4 * raw ** 3 : 1 - (-2 * raw + 2) ** 3 / 2;
			setTween({ from, to, p, kind });
			if (raw < 1) requestAnimationFrame(tick);
			else {
				setTween(null);
				done();
			}
		};
		requestAnimationFrame(tick);
	};

	const next = () => {
		if (tween) return;
		if (stage === 0) setStage(1);
		else if (stage === 1) runTween(forecast, analysis.snap, "correct", () => setStage(2));
		else {
			const a = analysis.snap;
			const t1 = forecast.t + CYCLE_H;
			const fc: Snapshot = {
				t: t1,
				mean: advect(a.mean, MODEL_SPEED * CYCLE_H),
				var: advect(a.var, MODEL_SPEED * CYCLE_H).map((v) => Math.min(0.16, v + Q * 0.09)),
				truth: truthGrid(t1),
			};
			setStage(0);
			runTween(a, fc, "forward", () => {
				setForecast(fc);
				setCycle((c) => c + 1);
			});
		}
	};

	const reset = () => {
		setAuto(false);
		setTween(null);
		setForecast(initial());
		setCycle(0);
		setStage(0);
	};

	// Auto-play: advance one stage every 1.6 s.
	const nextRef = useRef(next);
	nextRef.current = next;
	useEffect(() => {
		if (!auto) return;
		const id = window.setInterval(() => nextRef.current(), 1700);
		return () => window.clearInterval(id);
	}, [auto]);

	// What to draw
	const lerpArr = (a: Float64Array, b: Float64Array, p: number) => a.map((v, i) => v + (b[i] - v) * p);
	let shown: Snapshot;
	let colour = "var(--wx-fc)";
	let band = "var(--wx-band-fc)";
	if (tween) {
		shown = {
			t: tween.from.t + (tween.to.t - tween.from.t) * tween.p,
			mean: lerpArr(tween.from.mean, tween.to.mean, tween.p),
			var: lerpArr(tween.from.var, tween.to.var, tween.p),
			truth:
				tween.kind === "forward"
					? truthGrid(tween.from.t + (tween.to.t - tween.from.t) * tween.p)
					: tween.from.truth,
		};
		if (tween.kind === "correct" ? tween.p > 0.5 : tween.p < 0.5) {
			colour = "var(--wx-an)";
			band = "var(--wx-band-an)";
		}
	} else if (stage === 2) {
		shown = analysis.snap;
		colour = "var(--wx-an)";
		band = "var(--wx-band-an)";
	} else shown = forecast;

	const showObs = (stage >= 1 && !(tween && tween.kind === "forward")) || (tween && tween.kind === "correct");

	// Layout
	const H = 250;
	const padL = 4;
	const padR = 4;
	const top = 12;
	const bottom = 34;
	const plotW = width - padL - padR;
	const plotH = H - top - bottom;
	const xs = (lon: number) => padL + (lon / 360) * plotW;
	const ys = (v: number) => top + plotH / 2 - (v / 1.45) * (plotH / 2);

	const path = (f: Float64Array) => {
		let d = "";
		for (let i = 0; i <= N; i++) d += `${i ? "L" : "M"}${xs(i * DX).toFixed(1)},${ys(f[i % N]).toFixed(1)}`;
		return d;
	};
	const bandPath = (m: Float64Array, v: Float64Array) => {
		let up = "";
		let dn = "";
		for (let i = 0; i <= N; i++) {
			const s = Math.sqrt(v[i % N]);
			up += `${i ? "L" : "M"}${xs(i * DX).toFixed(1)},${ys(m[i % N] + s).toFixed(1)}`;
		}
		for (let i = N; i >= 0; i--) {
			const s = Math.sqrt(v[i % N]);
			dn += `L${xs(i * DX).toFixed(1)},${ys(m[i % N] - s).toFixed(1)}`;
		}
		return `${up}${dn}Z`;
	};

	const errF = rms(forecast.mean, forecast.truth);
	const errA = rms(analysis.snap.mean, forecast.truth);
	const hours = forecast.t % 24;
	const day = Math.floor(forecast.t / 24);
	const narration = tween?.kind === "forward" ? FORWARD_TEXT : STEP_TEXT[stage];

	return (
		<div className="wx-fig" ref={wrapRef}>
			<div className="wx-steps" aria-hidden="true">
				{["Forecast", "Observe", "Correct"].map((label, i) => (
					<span key={label} className="wx-step" data-active={tween?.kind !== "forward" && stage === i}>
						<b>{i + 1}</b>
						{label}
					</span>
				))}
				<span className="wx-step" data-active={tween?.kind === "forward"}>
					<b>↻</b>
					6 h forward
				</span>
			</div>
			<p className="wx-narration" aria-live="polite">
				{narration}
			</p>

			<svg width={width} height={H} role="img" aria-label="Forecast, observations and analysis along a latitude circle">
				{/* ocean: the observation gap */}
				<rect x={xs(72)} y={top} width={xs(200) - xs(72)} height={plotH} fill="var(--wx-grid)" opacity={0.45} rx={3} />
				<text x={(xs(72) + xs(200)) / 2} y={top + 16} textAnchor="middle">
					ocean · no stations
				</text>
				<line x1={padL} x2={width - padR} y1={ys(0)} y2={ys(0)} stroke="var(--wx-grid)" />

				<path d={bandPath(shown.mean, shown.var)} fill={band} />
				{stage === 2 && !tween && (
					<path d={path(forecast.mean)} fill="none" stroke="var(--wx-fc)" strokeOpacity={0.45} strokeWidth={1.3} />
				)}
				<path d={path(shown.truth)} fill="none" stroke="var(--wx-obs)" strokeOpacity={0.55} strokeWidth={1.3} strokeDasharray="4 3" />
				<path d={path(shown.mean)} fill="none" stroke={colour} strokeWidth={2.4} strokeLinejoin="round" />

				{showObs &&
					STATIONS.map((s, a) => {
						const x = xs(s);
						const y = ys(obs[a]);
						const fy = ys(forecast.mean[Math.round(s / DX) % N]);
						return (
							<g key={s}>
								{stage === 1 && !tween && (
									<line x1={x} x2={x} y1={fy} y2={y} stroke="var(--wx-an)" strokeWidth={1.5} strokeDasharray="2 2" />
								)}
								<line x1={x} x2={x} y1={ys(obs[a] - sigmaO)} y2={ys(obs[a] + sigmaO)} stroke="var(--wx-obs)" strokeWidth={1.2} />
								<line x1={x - 3} x2={x + 3} y1={ys(obs[a] - sigmaO)} y2={ys(obs[a] - sigmaO)} stroke="var(--wx-obs)" />
								<line x1={x - 3} x2={x + 3} y1={ys(obs[a] + sigmaO)} y2={ys(obs[a] + sigmaO)} stroke="var(--wx-obs)" />
								<circle cx={x} cy={y} r={3.6} fill="hsl(var(--theme-bg))" stroke="var(--wx-obs)" strokeWidth={1.6} />
							</g>
						);
					})}

				{/* station ticks + axis */}
				{STATIONS.map((s) => (
					<path key={s} d={`M${xs(s)},${top + plotH + 4} l-3.5,6 h7 Z`} fill="var(--wx-obs)" opacity={0.7} />
				))}
				{[0, 90, 180, 270, 360].map((l) => (
					<text key={l} x={xs(l)} y={H - 6} textAnchor={l === 0 ? "start" : l === 360 ? "end" : "middle"}>
						{l}°
					</text>
				))}
			</svg>

			<div className="wx-legend" style={{ marginTop: 4 }}>
				<span style={{ color: "var(--wx-fc)" }}>
					<i />
					forecast
				</span>
				<span style={{ color: "var(--wx-an)" }}>
					<i />
					analysis (corrected)
				</span>
				<span>
					<i className="dash" />
					truth
				</span>
				<span>
					<i className="dot" style={{ background: "transparent", border: "1.5px solid currentColor" }} />
					observation ± error
				</span>
				<span>
					<i className="band" style={{ background: "var(--wx-band-fc)" }} />
					±1σ uncertainty
				</span>
			</div>

			<div className="wx-bar">
				<button type="button" className="wx-btn primary" onClick={next} disabled={!!tween}>
					{stage === 0 ? "Observe →" : stage === 1 ? "Correct →" : "Step forward 6 h →"}
				</button>
				<button type="button" className="wx-btn" onClick={() => setAuto((a) => !a)}>
					{auto ? "❚❚ Pause" : "▶ Auto-play"}
				</button>
				<button type="button" className="wx-btn" onClick={reset}>
					Reset
				</button>
				<span className="spacer" />
				<label className="wx-slider">
					station error
					<input
						type="range"
						min="0.02"
						max="0.5"
						step="0.01"
						value={sigmaO}
						onChange={(e) => setSigmaO(Number(e.target.value))}
					/>
					<output>{sigmaO.toFixed(2)}</output>
				</label>
			</div>
			<div className="wx-bar wx-readout">
				<span>
					Day {day}, {String(hours).padStart(2, "0")}:00 · cycle {cycle + 1}
				</span>
				<span className="spacer" />
				<span>
					error vs truth: forecast <b style={{ color: "var(--wx-fc)" }}>{errF.toFixed(2)}</b>
					{stage === 2 && (
						<>
							{" "}
							→ analysis <b style={{ color: "var(--wx-an)" }}>{errA.toFixed(2)}</b>
						</>
					)}
				</span>
			</div>
		</div>
	);
}
