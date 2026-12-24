import { Coordinates, Mafs, Point, Polyline } from "mafs";
import { useEffect, useMemo, useRef, useState } from "react";

import K from "./K";
import "mafs/core.css";

// Wong / Okabe-Ito palette
const COLORS = {
	sgd: "#0072B2",       // blue
	momentum: "#D55E00",  // vermillion
	rmsprop: "#009E73",   // bluish green
	adam: "#E69F00",      // orange
	contour: "#25201b",
	start: "#25201b",
	minimum: "#D55E00",
};

// Anisotropic quadratic: L(x, y) = ½ (x² + A y²)  →  minimum at (0, 0).
// A controls the condition number; large A makes the valley narrow.
const A = 20;
const lossL = (x: number, y: number) => 0.5 * (x * x + A * y * y);
const grad = (x: number, y: number): [number, number] => [x, A * y];

type Path = [number, number][];

function runSGD(x0: number, y0: number, eta: number, steps: number): Path {
	const path: Path = [[x0, y0]];
	let x = x0;
	let y = y0;
	for (let i = 0; i < steps; i++) {
		const [gx, gy] = grad(x, y);
		x -= eta * gx;
		y -= eta * gy;
		path.push([x, y]);
	}
	return path;
}

function runMomentum(x0: number, y0: number, eta: number, beta: number, steps: number): Path {
	const path: Path = [[x0, y0]];
	let x = x0;
	let y = y0;
	let vx = 0;
	let vy = 0;
	for (let i = 0; i < steps; i++) {
		const [gx, gy] = grad(x, y);
		vx = beta * vx + gx;
		vy = beta * vy + gy;
		x -= eta * vx;
		y -= eta * vy;
		path.push([x, y]);
	}
	return path;
}

function runRMSProp(x0: number, y0: number, eta: number, rho: number, steps: number): Path {
	const path: Path = [[x0, y0]];
	let x = x0;
	let y = y0;
	let sx = 0;
	let sy = 0;
	const eps = 1e-8;
	for (let i = 0; i < steps; i++) {
		const [gx, gy] = grad(x, y);
		sx = rho * sx + (1 - rho) * gx * gx;
		sy = rho * sy + (1 - rho) * gy * gy;
		x -= (eta * gx) / (Math.sqrt(sx) + eps);
		y -= (eta * gy) / (Math.sqrt(sy) + eps);
		path.push([x, y]);
	}
	return path;
}

function runAdam(
	x0: number,
	y0: number,
	eta: number,
	beta1: number,
	beta2: number,
	steps: number,
): Path {
	const path: Path = [[x0, y0]];
	let x = x0;
	let y = y0;
	let mx = 0;
	let my = 0;
	let vx = 0;
	let vy = 0;
	const eps = 1e-8;
	for (let i = 0; i < steps; i++) {
		const t = i + 1;
		const [gx, gy] = grad(x, y);
		mx = beta1 * mx + (1 - beta1) * gx;
		my = beta1 * my + (1 - beta1) * gy;
		vx = beta2 * vx + (1 - beta2) * gx * gx;
		vy = beta2 * vy + (1 - beta2) * gy * gy;
		const mhx = mx / (1 - beta1 ** t);
		const mhy = my / (1 - beta1 ** t);
		const vhx = vx / (1 - beta2 ** t);
		const vhy = vy / (1 - beta2 ** t);
		x -= (eta * mhx) / (Math.sqrt(vhx) + eps);
		y -= (eta * mhy) / (Math.sqrt(vhy) + eps);
		path.push([x, y]);
	}
	return path;
}

// Build elliptical contour at level c: x² + A y² = 2c.
function contour(c: number, samples = 80): Path {
	const a = Math.sqrt(2 * c);
	const b = Math.sqrt((2 * c) / A);
	const pts: Path = [];
	for (let i = 0; i <= samples; i++) {
		const theta = (i / samples) * 2 * Math.PI;
		pts.push([a * Math.cos(theta), b * Math.sin(theta)]);
	}
	return pts;
}

const START: [number, number] = [-2.6, 0.85];
const VIEWBOX = { x: [-3.2, 3.2] as [number, number], y: [-1.1, 1.1] as [number, number] };

const CONTOUR_LEVELS = [0.05, 0.2, 0.5, 1.0, 1.8, 3.0, 4.5];

export default function InteractiveOptimizers() {
	const [eta, setEta] = useState(0.07);
	const [steps, setSteps] = useState(60);
	const [beta1, setBeta1] = useState(0.9);
	const [beta2, setBeta2] = useState(0.999);
	const [isPlaying, setIsPlaying] = useState(false);
	const [currentStep, setCurrentStep] = useState(60);
	const playStartedRef = useRef<number | null>(null);

	const trajectories = useMemo(() => {
		const sgd = runSGD(START[0], START[1], eta, steps);
		const momentum = runMomentum(START[0], START[1], eta, beta1, steps);
		const rmsprop = runRMSProp(START[0], START[1], eta, beta2, steps);
		const adam = runAdam(START[0], START[1], eta, beta1, beta2, steps);
		return { sgd, momentum, rmsprop, adam };
	}, [eta, steps, beta1, beta2]);

	// Snap currentStep to fit when params change.
	useEffect(() => {
		setCurrentStep((c) => Math.min(c, steps));
	}, [steps]);

	// Animation loop — advance currentStep at a fixed rate while playing.
	useEffect(() => {
		if (!isPlaying) {
			playStartedRef.current = null;
			return;
		}
		const STEPS_PER_SECOND = 30;
		let raf = 0;
		let last = performance.now();
		let accumulator = 0;
		const tick = (now: number) => {
			accumulator += (now - last) * (STEPS_PER_SECOND / 1000);
			last = now;
			const inc = Math.floor(accumulator);
			if (inc > 0) {
				accumulator -= inc;
				setCurrentStep((c) => {
					const next = Math.min(c + inc, steps);
					if (next >= steps) setIsPlaying(false);
					return next;
				});
			}
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [isPlaying, steps]);

	const visible = useMemo(
		() => ({
			sgd: trajectories.sgd.slice(0, currentStep + 1),
			momentum: trajectories.momentum.slice(0, currentStep + 1),
			rmsprop: trajectories.rmsprop.slice(0, currentStep + 1),
			adam: trajectories.adam.slice(0, currentStep + 1),
		}),
		[trajectories, currentStep],
	);

	const final = (p: Path) => p[p.length - 1] ?? p[0];
	const finalLoss = (p: Path) => lossL(...final(p));
	const togglePlay = () => {
		if (currentStep >= steps) setCurrentStep(0);
		setIsPlaying((p) => !p);
	};
	const reset = () => {
		setIsPlaying(false);
		setCurrentStep(0);
	};
	const goToEnd = () => {
		setIsPlaying(false);
		setCurrentStep(steps);
	};

	return (
		<div className="mafs-figure">
			<Mafs
				viewBox={VIEWBOX}
				preserveAspectRatio={false}
				height={320}
				pan={false}
			>
				<Coordinates.Cartesian
					xAxis={{ axis: true, labels: (k) => (k % 1 === 0 ? `${k}` : ""), lines: false }}
					yAxis={{ axis: false, labels: false, lines: false }}
				/>

				{/* Loss contours — concentric ellipses of constant L */}
				{CONTOUR_LEVELS.map((c) => (
					<Polyline
						key={`contour-${c}`}
						points={contour(c)}
						color={COLORS.contour}
						strokeOpacity={0.18}
						weight={1}
					/>
				))}

				{/* Optimizer trajectories — sliced to the current animation step */}
				<Polyline points={visible.sgd} color={COLORS.sgd} weight={2} />
				<Polyline points={visible.momentum} color={COLORS.momentum} weight={2} />
				<Polyline points={visible.rmsprop} color={COLORS.rmsprop} weight={2} />
				<Polyline points={visible.adam} color={COLORS.adam} weight={2} />

				{/* Start + minimum markers */}
				<Point x={START[0]} y={START[1]} color={COLORS.start} />
				<Point x={0} y={0} color={COLORS.minimum} opacity={0.9} />

				{/* Current head positions */}
				<Point x={final(visible.sgd)[0]} y={final(visible.sgd)[1]} color={COLORS.sgd} />
				<Point x={final(visible.momentum)[0]} y={final(visible.momentum)[1]} color={COLORS.momentum} />
				<Point x={final(visible.rmsprop)[0]} y={final(visible.rmsprop)[1]} color={COLORS.rmsprop} />
				<Point x={final(visible.adam)[0]} y={final(visible.adam)[1]} color={COLORS.adam} />
			</Mafs>

			<div className="mafs-legend">
				<span className="mafs-line" style={{ background: COLORS.sgd }} />
				<span>SGD</span>
				<span className="mafs-line" style={{ background: COLORS.momentum }} />
				<span>momentum</span>
				<span className="mafs-line" style={{ background: COLORS.rmsprop }} />
				<span>RMSProp</span>
				<span className="mafs-line" style={{ background: COLORS.adam }} />
				<span>Adam</span>
				<span className="mafs-swatch" style={{ background: COLORS.minimum }} />
				<span>minimum</span>
			</div>

			<div className="mafs-player">
				<button
					type="button"
					className="mafs-player-btn primary"
					onClick={togglePlay}
					aria-label={isPlaying ? "Pause animation" : "Play animation"}
				>
					{isPlaying ? "⏸ pause" : currentStep >= steps ? "↻ replay" : "▶ play"}
				</button>
				<button type="button" className="mafs-player-btn" onClick={reset}>
					⏮ reset
				</button>
				<button type="button" className="mafs-player-btn" onClick={goToEnd}>
					⏭ end
				</button>
				<input
					type="range"
					className="mafs-player-scrub"
					min="0"
					max={steps}
					step="1"
					value={currentStep}
					onChange={(e) => {
						setIsPlaying(false);
						setCurrentStep(Number(e.target.value));
					}}
				/>
				<span className="mafs-player-step">
					<K tex={`t = ${currentStep}/${steps}`} />
				</span>
			</div>

			<div className="mafs-controls">
				<label>
					<span>step <K tex="\eta" /></span>
					<input
						type="range"
						min="0.005"
						max="0.18"
						step="0.005"
						value={eta}
						onChange={(e) => setEta(Number(e.target.value))}
					/>
					<output>{eta.toFixed(3)}</output>
				</label>
				<label>
					<span>steps <K tex="T" /></span>
					<input
						type="range"
						min="5"
						max="200"
						step="5"
						value={steps}
						onChange={(e) => setSteps(Number(e.target.value))}
					/>
					<output>{steps}</output>
				</label>
				<label>
					<span><K tex="\beta_1" /></span>
					<input
						type="range"
						min="0"
						max="0.99"
						step="0.01"
						value={beta1}
						onChange={(e) => setBeta1(Number(e.target.value))}
					/>
					<output>{beta1.toFixed(2)}</output>
				</label>
				<label>
					<span><K tex="\beta_2" /></span>
					<input
						type="range"
						min="0.9"
						max="0.9999"
						step="0.0001"
						value={beta2}
						onChange={(e) => setBeta2(Number(e.target.value))}
					/>
					<output>{beta2.toFixed(4)}</output>
				</label>
			</div>

			<div className="mafs-readout">
				<span style={{ color: COLORS.sgd }}>
					<K tex={`L_\\text{SGD} = ${finalLoss(visible.sgd).toExponential(2)}`} />
				</span>
				<span style={{ color: COLORS.momentum }}>
					<K tex={`L_\\text{mom} = ${finalLoss(visible.momentum).toExponential(2)}`} />
				</span>
				<span style={{ color: COLORS.rmsprop }}>
					<K tex={`L_\\text{RMS} = ${finalLoss(visible.rmsprop).toExponential(2)}`} />
				</span>
				<span style={{ color: COLORS.adam }}>
					<K tex={`L_\\text{Adam} = ${finalLoss(visible.adam).toExponential(2)}`} />
				</span>
			</div>
		</div>
	);
}
