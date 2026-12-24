import { Coordinates, Mafs, Plot, Point, Polygon } from "mafs";
import { useMemo, useState } from "react";

import K from "./K";
import "mafs/core.css";

// Wong / Okabe-Ito palette
const COLORS = {
	truth: "#25201b",
	noDA: "#0072B2",      // pure forecast — blue
	withDA: "#D55E00",    // Kalman analysis — vermillion
	obs: "#E69F00",       // observations — orange
};

function mulberry32(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
function randn(rng: () => number) {
	const u1 = Math.max(rng(), 1e-9);
	const u2 = rng();
	return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

const TRUTH = (t: number) => Math.sin(0.7 * t);
const OBS_TIMES = [1.2, 2.5, 3.8, 5.1, 6.4, 7.7];
const T_MAX = 9;
const INITIAL_SIGMA = 0.6; // starting analysis uncertainty
const INITIAL_X = 0;

export default function InteractiveAssimilationComparison() {
	const [sigmaO, setSigmaO] = useState(0.25);
	const [Q, setQ] = useState(0.18);
	const [seed, setSeed] = useState(2);

	// Observations: truth sampled with noise, regenerated when σ or seed changes.
	const observations = useMemo(() => {
		const rng = mulberry32(seed);
		return OBS_TIMES.map((t) => TRUTH(t) + sigmaO * randn(rng));
	}, [seed, sigmaO]);

	// Run the Kalman cycle through OBS_TIMES with persistence model.
	const kalmanStates = useMemo(() => {
		let xA = INITIAL_X;
		let sigmaA2 = INITIAL_SIGMA ** 2;
		let tPrev = 0;
		const states: { t: number; xA: number; sigmaA: number }[] = [
			{ t: 0, xA, sigmaA: Math.sqrt(sigmaA2) },
		];
		const sigmaO2 = sigmaO ** 2;
		for (let i = 0; i < OBS_TIMES.length; i++) {
			const t = OBS_TIMES[i];
			const dt = t - tPrev;
			const xF = xA; // persistence forecast
			const sigmaF2 = sigmaA2 + Q * dt;
			const K = sigmaF2 / (sigmaF2 + sigmaO2);
			xA = xF + K * (observations[i] - xF);
			sigmaA2 = (1 - K) * sigmaF2;
			states.push({ t, xA, sigmaA: Math.sqrt(sigmaA2) });
			tPrev = t;
		}
		return states;
	}, [observations, Q, sigmaO]);

	// Piecewise functions of t over [0, T_MAX]
	const kalmanMeanAt = (t: number): number => {
		for (let i = kalmanStates.length - 1; i >= 0; i--) {
			if (t >= kalmanStates[i].t) return kalmanStates[i].xA;
		}
		return INITIAL_X;
	};
	const kalmanSigmaAt = (t: number): number => {
		for (let i = kalmanStates.length - 1; i >= 0; i--) {
			if (t >= kalmanStates[i].t) {
				return Math.sqrt(kalmanStates[i].sigmaA ** 2 + Q * (t - kalmanStates[i].t));
			}
		}
		return INITIAL_SIGMA;
	};
	const noDAMeanAt = (_t: number) => INITIAL_X;
	const noDASigmaAt = (t: number) => Math.sqrt(INITIAL_SIGMA ** 2 + Q * t);

	// Build a closed polygon for the ±σ uncertainty band of a piecewise function.
	const bandPoints = (
		mean: (t: number) => number,
		sigma: (t: number) => number,
		samples = 120,
	): [number, number][] => {
		const upper: [number, number][] = [];
		const lower: [number, number][] = [];
		for (let i = 0; i <= samples; i++) {
			const t = (i / samples) * T_MAX;
			upper.push([t, mean(t) + sigma(t)]);
			lower.push([t, mean(t) - sigma(t)]);
		}
		return [...upper, ...lower.reverse()];
	};

	const noDABand = useMemo(
		() => bandPoints(noDAMeanAt, noDASigmaAt),
		[Q],
	);
	const kalmanBand = useMemo(
		() => bandPoints(kalmanMeanAt, kalmanSigmaAt),
		[kalmanStates, Q],
	);

	// Sample-based RMSE-to-truth for both trajectories.
	const { rmseNoDA, rmseDA } = useMemo(() => {
		const N = 200;
		let s1 = 0;
		let s2 = 0;
		for (let i = 0; i <= N; i++) {
			const t = (i / N) * T_MAX;
			const truth = TRUTH(t);
			s1 += (truth - noDAMeanAt(t)) ** 2;
			s2 += (truth - kalmanMeanAt(t)) ** 2;
		}
		return { rmseNoDA: Math.sqrt(s1 / (N + 1)), rmseDA: Math.sqrt(s2 / (N + 1)) };
	}, [kalmanStates]);

	return (
		<div className="mafs-figure">
			<Mafs
				viewBox={{ x: [0, T_MAX], y: [-2.2, 2.2] }}
				preserveAspectRatio={false}
				height={340}
				pan={false}
			>
				<Coordinates.Cartesian
					xAxis={{ axis: true, labels: (k) => (k % 2 === 0 ? `${k}` : ""), lines: false }}
					yAxis={{ axis: false, labels: false, lines: false }}
				/>

				{/* Uncertainty bands (±1σ) */}
				<Polygon
					points={noDABand}
					color={COLORS.noDA}
					fillOpacity={0.1}
					strokeOpacity={0}
				/>
				<Polygon
					points={kalmanBand}
					color={COLORS.withDA}
					fillOpacity={0.15}
					strokeOpacity={0}
				/>

				{/* Truth */}
				<Plot.OfX y={TRUTH} color={COLORS.truth} opacity={0.55} weight={1.5} style="dashed" />

				{/* Mean trajectories */}
				<Plot.OfX y={noDAMeanAt} color={COLORS.noDA} weight={2.5} />
				<Plot.OfX y={kalmanMeanAt} color={COLORS.withDA} weight={2.5} />

				{/* Observations */}
				{observations.map((y, i) => (
					<Point key={`obs-${i}-${y}`} x={OBS_TIMES[i]} y={y} color={COLORS.obs} />
				))}
			</Mafs>

			<div className="mafs-legend">
				<span className="mafs-line dashed" style={{ borderColor: COLORS.truth, opacity: 0.55 }} />
				<span>truth</span>
				<span className="mafs-line" style={{ background: COLORS.noDA }} />
				<span>no DA</span>
				<span className="mafs-line" style={{ background: COLORS.withDA }} />
				<span>Kalman</span>
				<span className="mafs-swatch" style={{ background: COLORS.obs }} />
				<span>obs</span>
			</div>

			<div className="mafs-controls">
				<label>
					<span><K tex="\sigma_\text{obs}" /></span>
					<input
						type="range"
						min="0.05"
						max="1.5"
						step="0.025"
						value={sigmaO}
						onChange={(e) => setSigmaO(Number(e.target.value))}
						style={{ accentColor: COLORS.obs }}
					/>
					<output>{sigmaO.toFixed(2)}</output>
				</label>
				<label>
					<span>process <K tex="Q" /></span>
					<input
						type="range"
						min="0.02"
						max="0.6"
						step="0.01"
						value={Q}
						onChange={(e) => setQ(Number(e.target.value))}
						style={{ accentColor: COLORS.noDA }}
					/>
					<output>{Q.toFixed(2)}</output>
				</label>
				<button type="button" className="mafs-reseed" onClick={() => setSeed((s) => s + 1)}>
					↻ resample
				</button>
			</div>

			<div className="mafs-readout">
				<span style={{ color: COLORS.noDA }}>
					<K tex={`\\text{RMSE}_\\text{no DA} = ${rmseNoDA.toFixed(3)}`} />
				</span>
				<span style={{ color: COLORS.withDA }}>
					<K tex={`\\text{RMSE}_\\text{Kalman} = ${rmseDA.toFixed(3)}`} />
				</span>
				<K
					tex={`\\text{improvement} = ${(
						((rmseNoDA - rmseDA) / rmseNoDA) *
						100
					).toFixed(0)}\\%`}
				/>
			</div>
		</div>
	);
}
