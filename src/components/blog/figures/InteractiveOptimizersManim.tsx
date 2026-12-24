import {
	AnimationGroup,
	Create,
	Dot3D,
	ParametricFunction,
	Surface3D,
	ThreeDAxes,
	ThreeDScene,
	type Vector3Tuple,
} from "manim-web";
import { useEffect, useRef, useState } from "react";

// Wong / Okabe-Ito — matches the rest of the post.
const COLORS = {
	sgd: "#0072B2",
	momentum: "#D55E00",
	rmsprop: "#009E73",
	adam: "#E69F00",
	surface1: "#cdb491",
	surface2: "#c2a884",
	axes: "#25201b",
	start: "#25201b",
	minimum: "#D55E00",
};

// Rosenbrock "banana" — the iconic optimizer-testing landscape:
//   L(x, y) = (1 - x)² + 5 (y - x²)²
// Single global minimum at (1, 1) where L = 0. The valley follows the
// parabola y = x², so the curvature is dramatic and unmistakable in 3D.
// Coefficient 5 (vs. the classic 100) softens the gradient enough that
// SGD with a moderate learning rate doesn't immediately diverge.
const ROSEN_B = 5;
const lossL = (x: number, y: number) =>
	(1 - x) * (1 - x) + ROSEN_B * (y - x * x) * (y - x * x);
const grad = (x: number, y: number): [number, number] => {
	const dx = -2 * (1 - x) - 4 * ROSEN_B * x * (y - x * x);
	const dy = 2 * ROSEN_B * (y - x * x);
	return [dx, dy];
};

// Soft display clamp: smoothly compresses very high loss values so the
// far corners don't dominate the z-axis. Uses tanh, which is continuously
// differentiable so contour rings stay smooth.
const Z_CAP = 8;
const visualZ = (x: number, y: number) => Z_CAP * Math.tanh(lossL(x, y) / Z_CAP);

// Iso-contour ellipses, parametrised in normalised (u, v) Rosenbrock
// coordinates that linearise the level set. Only the small levels fit in
// the display domain — the rest are clipped at draw time.
const CONTOUR_LEVELS = [0.05, 0.2, 0.5, 1.2, 2.5];

type Path = [number, number][];
function runSGD(x0: number, y0: number, eta: number, steps: number): Path {
	const out: Path = [[x0, y0]];
	let x = x0;
	let y = y0;
	for (let i = 0; i < steps; i++) {
		const [gx, gy] = grad(x, y);
		x -= eta * gx;
		y -= eta * gy;
		out.push([x, y]);
	}
	return out;
}
function runMomentum(x0: number, y0: number, eta: number, beta: number, steps: number): Path {
	const out: Path = [[x0, y0]];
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
		out.push([x, y]);
	}
	return out;
}
function runRMSProp(x0: number, y0: number, eta: number, rho: number, steps: number): Path {
	const out: Path = [[x0, y0]];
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
		out.push([x, y]);
	}
	return out;
}
function runAdam(
	x0: number,
	y0: number,
	eta: number,
	beta1: number,
	beta2: number,
	steps: number,
): Path {
	const out: Path = [[x0, y0]];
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
		out.push([x, y]);
	}
	return out;
}

const START: [number, number] = [-1.5, 1.4];
const MIN: [number, number] = [1, 1];
const X_RANGE: [number, number, number] = [-2, 2, 1];
const Y_RANGE: [number, number, number] = [-1, 2.6, 1];
const Z_RANGE: [number, number, number] = [0, Z_CAP * 1.05, 2];

export default function InteractiveOptimizersManim() {
	const containerRef = useRef<HTMLDivElement>(null);
	const sceneRef = useRef<ThreeDScene | null>(null);
	const [isPlaying, setIsPlaying] = useState(false);
	const [replayKey, setReplayKey] = useState(0);

	useEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		const scene = new ThreeDScene(el, {
			width: el.clientWidth,
			height: 460,
			backgroundColor: "transparent",
			backgroundOpacity: 0,
			fov: 32,
			phi: Math.PI * 0.42,
			theta: -Math.PI * 0.28,
			distance: 16,
			enableOrbitControls: true,
		});
		sceneRef.current = scene;
		return () => {
			scene.dispose();
			sceneRef.current = null;
		};
	}, []);

	useEffect(() => {
		const scene = sceneRef.current;
		if (!scene) return;
		let cancelled = false;

		(async () => {
			scene.clear();

			const axes = new ThreeDAxes({
				xRange: X_RANGE,
				yRange: Y_RANGE,
				zRange: Z_RANGE,
				axisColor: COLORS.axes,
				tickLength: 0.12,
				tipLength: 0.2,
				showLabels: true,
				labels: { x: "x", y: "y", z: "L" },
				labelFontSize: 28,
				labelBuffer: 0.45,
			});
			scene.add(axes);

			// High-resolution Gaussian basin. Vertical extent multiplied by
			// Z_SCALE so the dip reads as 3D.
			const surface = new Surface3D({
				func: (u, v) => {
					const x = X_RANGE[0] + u * (X_RANGE[1] - X_RANGE[0]);
					const y = Y_RANGE[0] + v * (Y_RANGE[1] - Y_RANGE[0]);
					return axes.coordsToPoint(x, y, visualZ(x, y));
				},
				uResolution: 140,
				vResolution: 70,
				opacity: 0.55,
				checkerboardColors: [COLORS.surface1, COLORS.surface2],
				wireframe: false,
				doubleSided: true,
			});
			scene.add(surface);

			// Iso-contour rings on the Rosenbrock surface. The level set
			// L = c can be parametrised by θ ∈ [0, 2π]:
			//   x(θ) = 1 - √c · cos θ,
			//   y(θ) = x² + √(c / b) · sin θ.
			// We draw each ring as a parametric curve lifted onto the
			// scaled surface — they pop out the banana's curvature.
			for (const c of CONTOUR_LEVELS) {
				const rx = Math.sqrt(c);
				const ry = Math.sqrt(c / ROSEN_B);
				const contour = new ParametricFunction({
					func: (t: number): Vector3Tuple => {
						const x = 1 - rx * Math.cos(t);
						const y = x * x + ry * Math.sin(t);
						return axes.coordsToPoint(x, y, visualZ(x, y) + 0.02);
					},
					tRange: [0, 2 * Math.PI],
					numSamples: 160,
					strokeWidth: 1.5,
					color: COLORS.axes,
				});
				scene.add(contour);
			}

			// Start and minimum markers — bright dots so the eye anchors fast.
			scene.add(
				new Dot3D({
					point: axes.coordsToPoint(START[0], START[1], visualZ(START[0], START[1]) + 0.04),
					color: COLORS.start,
					radius: 0.09,
					glow: true,
				}),
			);
			scene.add(
				new Dot3D({
					point: axes.coordsToPoint(MIN[0], MIN[1], 0),
					color: COLORS.minimum,
					radius: 0.09,
					glow: true,
				}),
			);

			const STEPS = 220;
			const ETA = 0.012;
			const B1 = 0.9;
			const B2 = 0.999;
			const paths = {
				sgd: runSGD(START[0], START[1], ETA, STEPS),
				momentum: runMomentum(START[0], START[1], ETA, B1, STEPS),
				rmsprop: runRMSProp(START[0], START[1], ETA, B2, STEPS),
				adam: runAdam(START[0], START[1], ETA, B1, B2, STEPS),
			};

			// Trajectories sit on the scaled surface. Tiny +0.04 lift above
			// (visualZ) keeps them from z-fighting with the mesh.
			const surfaceTrace = (pts: Path, color: string) =>
				new ParametricFunction({
					func: (t: number): Vector3Tuple => {
						const idx = Math.min(Math.floor(t * (pts.length - 1)), pts.length - 1);
						const [x, y] = pts[idx];
						const clampedX = Math.max(X_RANGE[0], Math.min(X_RANGE[1], x));
						const clampedY = Math.max(Y_RANGE[0], Math.min(Y_RANGE[1], y));
						return axes.coordsToPoint(clampedX, clampedY, visualZ(clampedX, clampedY) + 0.04);
					},
					tRange: [0, 1],
					numSamples: pts.length,
					strokeWidth: 5,
					color,
				});

			const traces = [
				surfaceTrace(paths.sgd, COLORS.sgd),
				surfaceTrace(paths.momentum, COLORS.momentum),
				surfaceTrace(paths.rmsprop, COLORS.rmsprop),
				surfaceTrace(paths.adam, COLORS.adam),
			];

			if (cancelled) return;
			setIsPlaying(true);
			try {
				await scene.play(
					new AnimationGroup(
						traces.map((m) => new Create(m, { duration: 2.6 })),
					),
				);
			} catch {
				// disposed mid-animation
			}
			if (!cancelled) setIsPlaying(false);
		})();

		return () => {
			cancelled = true;
		};
	}, [replayKey]);

	return (
		<div className="mafs-figure">
			<div ref={containerRef} className="manim-canvas" style={{ width: "100%", height: 460 }} />

			<div className="mafs-legend">
				<span className="mafs-line" style={{ background: COLORS.sgd }} />
				<span>SGD</span>
				<span className="mafs-line" style={{ background: COLORS.momentum }} />
				<span>momentum</span>
				<span className="mafs-line" style={{ background: COLORS.rmsprop }} />
				<span>RMSProp</span>
				<span className="mafs-line" style={{ background: COLORS.adam }} />
				<span>Adam</span>
				<span className="mafs-swatch" style={{ background: COLORS.start }} />
				<span>start</span>
				<span className="mafs-swatch" style={{ background: COLORS.minimum }} />
				<span>minimum</span>
			</div>

			<div className="mafs-player">
				<button
					type="button"
					className="mafs-player-btn primary"
					onClick={() => setReplayKey((k) => k + 1)}
					disabled={isPlaying}
				>
					{isPlaying ? "▶ playing…" : "↻ replay"}
				</button>
				<span className="mafs-player-step manim-hint">
					drag to orbit · scroll to zoom
				</span>
			</div>
		</div>
	);
}
