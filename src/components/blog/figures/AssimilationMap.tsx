import { useEffect, useState } from "react";

/*
 * One data-assimilation step on real data. The map walks through forecast → observations →
 * correction → corrected state; the scale underneath shows the blend at one weather balloon.
 * The corrected state is where the RolloutCompare forecast starts.
 * Images and balloons.json come from scripts/weather-figures.py.
 */

const DIR = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/images/assimilation`;

// x and y are fractions of the map; fc, obs and an are water vapor in kg/m².
type Balloon = { id: string; name: string; x: number; y: number; fc: number; obs: number; an: number };

const DEFAULT = "SZM00006610"; // Payerne, Switzerland
const STEPS = [
	{
		name: "Forecast",
		image: "forecast",
		text: "Start with a guess: the physics model's forecast from 12 hours ago.",
	},
	{
		name: "Observe",
		image: "forecast",
		text: "Use measurements from that time. Each circle is a weather balloon.",
	},
	{
		name: "Correct",
		image: "correction",
		text: "Correct the forecast to make it align better with those measurements.",
	},
	{
		name: "Corrected state",
		image: "analysis",
		text: "The result fills every grid point and should fit the measurements better. The next forecast uses this as its initial condition.",
	},
];

// Same palette and scaling as the maps (WATER in weather-figures.py).
const WATER = ["#060b18", "#0c1b38", "#143761", "#25598c", "#4a87b3", "#86b7d3", "#98c3da", "#a3cbdf", "#aed3e4"];
const colour = (kg: number) => {
	const t = Math.min(1, (Math.max(0, kg) / 66) ** 0.72) * (WATER.length - 1);
	const i = Math.min(WATER.length - 2, Math.floor(t));
	return `color-mix(in srgb, ${WATER[i + 1]} ${((t - i) * 100).toFixed(0)}%, ${WATER[i]})`;
};

function Blend({ b, step }: { b: Balloon; step: number }) {
	const lo = Math.min(b.fc, b.obs, b.an);
	const hi = Math.max(b.fc, b.obs, b.an);
	const pad = Math.max(0.25, (hi - lo) * 0.35);
	const at = (v: number) => `${(((v - lo + pad) / (hi - lo + 2 * pad)) * 100).toFixed(2)}%`;
	return (
		<div className="wx-blend">
			<div className="wx-label">
				Water vapor over <span className="wx-strong">{b.name}</span>, kg/m²
			</div>
			<div className="wx-blend-scale">
				<span className="wx-pin is-fc" style={{ left: at(b.fc) }}>
					<b>{b.fc.toFixed(1)}</b> forecast
				</span>
				<span className="wx-pin is-obs" style={{ left: at(b.obs), opacity: step >= 1 ? 1 : 0 }}>
					<b>{b.obs.toFixed(1)}</b> balloon
				</span>
				{/* starts at the forecast and slides to the corrected value */}
				<span className="wx-pin is-an" style={{ left: at(step >= 2 ? b.an : b.fc), opacity: step >= 2 ? 1 : 0 }}>
					<b>{b.an.toFixed(1)}</b> corrected
				</span>
			</div>
		</div>
	);
}

export default function AssimilationMap() {
	const [step, setStep] = useState(0);
	const [balloons, setBalloons] = useState<Balloon[]>([]);
	const [picked, setPicked] = useState<string | null>(null);

	useEffect(() => {
		fetch(`${DIR}/balloons.json`)
			.then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
			.then(setBalloons)
			.catch(() => {}); // the maps still work without the balloons
	}, []);

	const current = balloons.find((b) => b.id === picked) ?? balloons.find((b) => b.id === DEFAULT) ?? balloons[0];
	const last = step === STEPS.length - 1;
	const showDots = step === 1 || step === 2;

	return (
		<div className="wx-fig">
			<div className="wx-bar" style={{ marginTop: 0, marginBottom: 12 }}>
				<div className="wx-steps" role="group" aria-label="Assimilation step" style={{ marginBottom: 0 }}>
					{STEPS.map((s, k) => (
						<button
							key={s.name}
							type="button"
							className="wx-step"
							data-active={k === step}
							aria-pressed={k === step}
							onClick={() => setStep(k)}
							style={{ cursor: "pointer" }}
						>
							<b>{k + 1}</b>
							{s.name}
						</button>
					))}
				</div>
				<span className="spacer" />
				<button type="button" className="wx-btn primary" onClick={() => setStep(last ? 0 : step + 1)}>
					{last ? "Start over" : "Next"}
				</button>
			</div>
			<div className="wx-compare wx-fade">
				{["forecast", "correction", "analysis"].map((name) => {
					const on = STEPS[step].image === name;
					return (
						<img
							key={name}
							src={`${DIR}/${name}.webp`}
							width={960}
							height={480}
							alt={on ? `Map of the North Atlantic and Europe. ${STEPS[step].text}` : ""}
							aria-hidden={!on}
							style={{ opacity: on ? 1 : 0, filter: step === 1 ? "brightness(0.5) saturate(0.6)" : undefined }}
						/>
					);
				})}
				{showDots &&
					balloons.map((b) => (
						<button
							key={b.id}
							type="button"
							className="wx-balloon"
							aria-label={`Weather balloon at ${b.name}`}
							aria-pressed={b.id === current?.id}
							title={b.name}
							onClick={() => setPicked(b.id)}
							style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, background: colour(b.obs) }}
						/>
					))}
			</div>
			<p className="wx-narration wx-under" aria-live="polite">
				{STEPS[step].text}
			</p>
			{current && <Blend b={current} step={step} />}
		</div>
	);
}
