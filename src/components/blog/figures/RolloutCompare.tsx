import { useEffect, useState } from "react";

/*
 * A real autoregressive rollout against what happened. One map, split by a draggable
 * divider: the verifying IFS analysis on the left, ECMWF's AIFS Single on the right.
 * Frames and the numbers below come from scripts/weather-figures.py.
 */

const DIR = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/images/rollout`;
const HOURS = 12; // between frames; the model itself takes 6 h steps
// Fine-scale variance (structure finer than ~1°) relative to the analysis, and RMSE in kg/m².
const DETAIL = [0.873, 0.658, 0.599, 0.565, 0.507, 0.483, 0.42, 0.414, 0.488, 0.508, 0.517, 0.539, 0.472, 0.46, 0.468, 0.439, 0.391, 0.372, 0.362, 0.467, 0.524];
const RMSE = [0.35, 1.13, 1.42, 1.68, 1.85, 1.97, 2.39, 2.81, 3.25, 3.49, 4.01, 4.24, 3.97, 4.08, 4.61, 5.69, 6.84, 7.75, 8.05, 7.18, 6.02];
const LAST = DETAIL.length - 1;

const src = (kind: "truth" | "ai", k: number) => `${DIR}/${kind}-${String(k * HOURS).padStart(3, "0")}.webp`;
const lead = (k: number) => `+${String(k * HOURS).padStart(3, "0")}h`;

export default function RolloutCompare() {
	const [frame, setFrame] = useState(10);
	const [split, setSplit] = useState(50);
	const [playing, setPlaying] = useState(false);

	// Warm the cache so scrubbing doesn't flash.
	useEffect(() => {
		for (let k = 0; k <= LAST; k++)
			for (const kind of ["truth", "ai"] as const) new Image().src = src(kind, k);
	}, []);

	useEffect(() => {
		if (!playing) return;
		if (frame >= LAST) {
			setPlaying(false);
			return;
		}
		const id = setTimeout(() => setFrame(frame + 1), 420);
		return () => clearTimeout(id);
	}, [playing, frame]);

	const toggle = () => {
		if (!playing && frame >= LAST) setFrame(0);
		setPlaying(!playing);
	};

	return (
		<div className="wx-fig">
			<div className="wx-compare">
				<img src={src("ai", frame)} width={960} height={480} alt="AIFS forecast of atmospheric water over the North Atlantic and Europe: the same large storms, with smooth, blurred edges." />
				<img src={src("truth", frame)} width={960} height={480} alt="ECMWF's analysis: the same region with sharp fronts and fine filaments." style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
				<span className="wx-tag" style={{ left: 10 }}>ECMWF's analysis</span>
				<span className="wx-tag" style={{ right: 10 }}>AIFS forecast</span>
				<div className="wx-divider" style={{ left: `${split}%` }} aria-hidden="true" />
				<input
					type="range"
					min={0}
					max={100}
					step={0.5}
					value={split}
					onChange={(e) => setSplit(Number(e.target.value))}
					aria-label="Divider between ECMWF's analysis and the AIFS forecast"
				/>
			</div>
			<div className="wx-bar wx-timeline">
				<button type="button" className="wx-btn primary" onClick={toggle}>
					{playing ? "Pause" : "Play"}
				</button>
				<input
					type="range"
					min={0}
					max={LAST}
					value={frame}
					onChange={(e) => {
						setPlaying(false);
						setFrame(Number(e.target.value));
					}}
					aria-label="Forecast lead time"
					aria-valuetext={lead(frame)}
				/>
				<span className="wx-strong wx-lead">{lead(frame)}</span>
			</div>
			<div className="wx-bar wx-readout">
				<span>
					Model steps <b className="wx-strong">{(frame * HOURS) / 6}</b>
				</span>

				<span>
					Error <b className="wx-strong">{RMSE[frame].toFixed(1)} kg/m²</b>
				</span>
			</div>
		</div>
	);
}
