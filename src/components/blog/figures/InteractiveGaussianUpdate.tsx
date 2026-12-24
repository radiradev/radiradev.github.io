import { Coordinates, Mafs, Plot, Point } from "mafs";
import { useMemo, useState } from "react";

import K from "./K";
import "mafs/core.css";

// Wong / Okabe-Ito palette
const COLORS = {
	prior: "#0072B2",
	obs: "#E69F00",
	truth: "#25201b",
	posterior: "#D55E00",
	posteriorFaded: "#E8B58E",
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

const gauss = (x: number, mu: number, sigma: number) =>
	Math.exp(-((x - mu) ** 2) / (2 * sigma ** 2)) / (sigma * Math.sqrt(2 * Math.PI));

const TRUTH = 0;
const PRIOR_MU = 0;
const PRIOR_SIGMA = 2.0;
const MAX_OBS = 10;

export default function InteractiveSequentialUpdate() {
	const [n, setN] = useState(3);
	const [sigmaO, setSigmaO] = useState(0.7);
	const [seed, setSeed] = useState(1);

	const observations = useMemo(() => {
		const rng = mulberry32(seed);
		return Array.from({ length: MAX_OBS }, () => TRUTH + sigmaO * randn(rng));
	}, [seed, sigmaO]);

	// Recursive precision-weighted Bayesian update.
	const beliefs = useMemo(() => {
		const tauPrior = 1 / PRIOR_SIGMA ** 2;
		const tauObs = 1 / sigmaO ** 2;
		const out: { mu: number; sigma: number }[] = [{ mu: PRIOR_MU, sigma: PRIOR_SIGMA }];
		let mu = PRIOR_MU;
		let tau = tauPrior;
		for (let i = 0; i < observations.length; i++) {
			const newTau = tau + tauObs;
			mu = (mu * tau + observations[i] * tauObs) / newTau;
			tau = newTau;
			out.push({ mu, sigma: 1 / Math.sqrt(tau) });
		}
		return out;
	}, [observations, sigmaO]);

	const visible = beliefs.slice(0, n + 1);
	const final = visible[visible.length - 1];
	const theoreticalSigma = sigmaO / Math.sqrt(n);

	return (
		<div className="mafs-figure">
			<Mafs
				viewBox={{ x: [-5, 5], y: [-0.08, 1.4] }}
				preserveAspectRatio={false}
				height={300}
				pan={false}
			>
				<Coordinates.Cartesian
					xAxis={{ axis: true, labels: (k) => (k % 2 === 0 ? `${k}` : ""), lines: false }}
					yAxis={{ axis: false, labels: false, lines: false }}
				/>

				{/* Truth — fixed vertical line */}
				<Plot.Parametric
					t={[0, 1]}
					xy={(s) => [TRUTH, -0.05 + s * 1.45]}
					color={COLORS.truth}
					opacity={0.45}
					weight={1}
					style="dashed"
				/>

				{/* Observation tick marks below the axis */}
				{observations.slice(0, n).map((y, i) => (
					<Plot.Parametric
						key={`obs-${i}-${y}`}
						t={[0, 1]}
						xy={(s) => [y, -0.01 - s * 0.05]}
						color={COLORS.obs}
						weight={2}
					/>
				))}

				{/* Prior (broad, dashed) */}
				<Plot.OfX
					y={(x) => gauss(x, PRIOR_MU, PRIOR_SIGMA)}
					color={COLORS.prior}
					weight={2}
					style="dashed"
				/>

				{/* Intermediate posteriors — faded trail */}
				{visible.slice(1, -1).map((b, i) => (
					<Plot.OfX
						key={`mid-${i}-${b.mu}-${b.sigma}`}
						y={(x) => gauss(x, b.mu, b.sigma)}
						color={COLORS.posteriorFaded}
						weight={1.25}
						opacity={0.55}
					/>
				))}

				{/* Final posterior — bold accent */}
				{n > 0 && (
					<Plot.OfX
						y={(x) => gauss(x, final.mu, final.sigma)}
						color={COLORS.posterior}
						weight={3}
					/>
				)}
				{n > 0 && (
					<Point x={final.mu} y={gauss(final.mu, final.mu, final.sigma)} color={COLORS.posterior} />
				)}
			</Mafs>

			<div className="mafs-legend">
				<span className="mafs-line dashed" style={{ borderColor: COLORS.truth, opacity: 0.5 }} />
				<span>truth (<K tex="= 0" />)</span>
				<span className="mafs-line dashed" style={{ borderColor: COLORS.prior }} />
				<span>prior</span>
				<span className="mafs-swatch" style={{ background: COLORS.obs }} />
				<span>observations</span>
				<span className="mafs-line" style={{ background: COLORS.posterior }} />
				<span>posterior after <K tex={`n = ${n}`} /></span>
			</div>

			<div className="mafs-controls">
				<label>
					<span>obs <K tex="n" /></span>
					<input
						type="range"
						min="0"
						max={MAX_OBS}
						step="1"
						value={n}
						onChange={(e) => setN(Number(e.target.value))}
						style={{ accentColor: COLORS.posterior }}
					/>
					<output>{n}</output>
				</label>
				<label>
					<span><K tex="\sigma_\text{obs}" /></span>
					<input
						type="range"
						min="0.2"
						max="2.0"
						step="0.05"
						value={sigmaO}
						onChange={(e) => setSigmaO(Number(e.target.value))}
						style={{ accentColor: COLORS.obs }}
					/>
					<output>{sigmaO.toFixed(2)}</output>
				</label>
				<button type="button" className="mafs-reseed" onClick={() => setSeed((s) => s + 1)}>
					↻ resample
				</button>
			</div>

			<div className="mafs-readout">
				<K tex={`\\sigma_\\text{post} = ${final.sigma.toFixed(3)}`} />
				<K
					tex={
						n > 0
							? `\\sigma_\\text{obs}/\\sqrt{n} = ${theoreticalSigma.toFixed(3)}`
							: `\\sigma_\\text{obs}/\\sqrt{n} = \\text{—}`
					}
				/>
				<K tex={`\\mu_\\text{post} = ${final.mu.toFixed(3)}`} />
			</div>
		</div>
	);
}
