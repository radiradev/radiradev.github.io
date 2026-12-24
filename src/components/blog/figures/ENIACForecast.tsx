import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

import K from "./K";

// ===========================================================================
// Barotropic vorticity equation on the SPHERE, initialised from a real
// ERA5 snapshot (1990-01-05 12 UTC, 500 hPa, 64×32 equiangular grid from
// WeatherBench2's downsampled archive). Plain JavaScript, no jax-js —
// the per-step cost on a 64×32 grid is small enough that the WebGPU/Wasm
// boundary crossings would dominate.
//
// Math:
//   ∂ζ/∂t = -J(ψ, ζ + f),     ζ = ∇²_sphere ψ
//
// Discretisation:
//   - Lat-lon grid with longitude FFT (periodic) and tridiagonal Poisson
//     solve per zonal wavenumber in latitude.
//   - Sphere-aware Jacobian using metric factors 1/(a² cos φ).
//   - Pole points are excluded from the Poisson solve (set to zero
//     boundary condition for m ≥ 1; for m = 0 we leave the polar mean as
//     a "boundary" that gets diagnosed by enstrophy conservation).
//
// References: Charney–Fjørtoft–von Neumann 1950, Bourke 1972 (spectral
// approach), Arakawa 1966 (energy/enstrophy-conserving Jacobian).
// ===========================================================================

const NLON = 64;
const NLAT = 32;
const A_EARTH = 6.371e6;             // m
const OMEGA = 7.2921e-5;             // rad/s, Earth's rotation
const DLON = (2 * Math.PI) / NLON;   // rad
const DLAT = Math.PI / (NLAT - 1);   // rad (equiangular with poles)
const F0 = 2 * OMEGA * Math.sin((45 * Math.PI) / 180);

// Time integration
const DT = 1200;             // seconds (20 minutes)
const TOTAL_HOURS = 72;      // total forecast length
const TOTAL_STEPS = (TOTAL_HOURS * 3600) / DT;
const SAVE_EVERY = 6;        // 2 model hours per saved frame

// Robert–Asselin filter coefficient (damps leapfrog computational mode)
const RA_NU = 0.05;

// Grid coordinate arrays
const LAT_RAD = new Float32Array(NLAT);
const LON_RAD = new Float32Array(NLON);
const COS_LAT = new Float32Array(NLAT);
const SIN_LAT = new Float32Array(NLAT);
const TAN_LAT = new Float32Array(NLAT);
const CORIOLIS = new Float32Array(NLAT);
for (let j = 0; j < NLAT; j++) {
	// Equiangular with poles: φ_0 = -π/2, φ_{NLAT-1} = +π/2
	LAT_RAD[j] = -Math.PI / 2 + j * DLAT;
	const cosj = Math.cos(LAT_RAD[j]);
	const sinj = Math.sin(LAT_RAD[j]);
	COS_LAT[j] = Math.abs(cosj) < 1e-6 ? 1e-6 : cosj;
	SIN_LAT[j] = sinj;
	TAN_LAT[j] = sinj / COS_LAT[j];
	CORIOLIS[j] = 2 * OMEGA * sinj;
}
for (let i = 0; i < NLON; i++) LON_RAD[i] = i * DLON;

const idx = (i: number, j: number) => i * NLAT + j;

// ---------------------------------------------------------------------------
// Cooley–Tukey radix-2 FFT for 1-D arrays. We do the longitudinal FFT row
// by row (one per latitude); 64 points is power-of-two so this is exact.
// ---------------------------------------------------------------------------
const FFT_N = NLON;
const FFT_LOG_N = Math.log2(FFT_N);
function fft1d(re: Float32Array, im: Float32Array, inverse: boolean) {
	// bit-reversal permutation
	for (let i = 1, j = 0; i < FFT_N; i++) {
		let bit = FFT_N >> 1;
		while (j & bit) {
			j ^= bit;
			bit >>= 1;
		}
		j ^= bit;
		if (i < j) {
			[re[i], re[j]] = [re[j], re[i]];
			[im[i], im[j]] = [im[j], im[i]];
		}
	}
	// Danielson–Lanczos butterflies
	for (let s = 1; s <= FFT_LOG_N; s++) {
		const m = 1 << s;
		const m2 = m >> 1;
		const theta = (inverse ? 2 : -2) * Math.PI / m;
		const wmReal = Math.cos(theta);
		const wmImag = Math.sin(theta);
		for (let k = 0; k < FFT_N; k += m) {
			let wRe = 1;
			let wIm = 0;
			for (let j = 0; j < m2; j++) {
				const tRe = wRe * re[k + j + m2] - wIm * im[k + j + m2];
				const tIm = wRe * im[k + j + m2] + wIm * re[k + j + m2];
				const uRe = re[k + j];
				const uIm = im[k + j];
				re[k + j] = uRe + tRe;
				im[k + j] = uIm + tIm;
				re[k + j + m2] = uRe - tRe;
				im[k + j + m2] = uIm - tIm;
				const nextRe = wRe * wmReal - wIm * wmImag;
				const nextIm = wRe * wmImag + wIm * wmReal;
				wRe = nextRe;
				wIm = nextIm;
			}
		}
	}
	if (inverse) {
		for (let i = 0; i < FFT_N; i++) {
			re[i] /= FFT_N;
			im[i] /= FFT_N;
		}
	}
}

// FFT in longitude for each latitude row. Field stored as [NLON, NLAT]
// (i.e. C-order with longitude outermost — matches the ERA5 file layout).
function fftLon(field: Float32Array): { re: Float32Array; im: Float32Array } {
	const re = new Float32Array(NLON * NLAT);
	const im = new Float32Array(NLON * NLAT);
	const rowR = new Float32Array(NLON);
	const rowI = new Float32Array(NLON);
	for (let j = 0; j < NLAT; j++) {
		for (let i = 0; i < NLON; i++) {
			rowR[i] = field[idx(i, j)];
			rowI[i] = 0;
		}
		fft1d(rowR, rowI, false);
		for (let m = 0; m < NLON; m++) {
			re[m * NLAT + j] = rowR[m];
			im[m * NLAT + j] = rowI[m];
		}
	}
	return { re, im };
}
function ifftLon(re: Float32Array, im: Float32Array): Float32Array {
	const out = new Float32Array(NLON * NLAT);
	const rowR = new Float32Array(NLON);
	const rowI = new Float32Array(NLON);
	for (let j = 0; j < NLAT; j++) {
		for (let m = 0; m < NLON; m++) {
			rowR[m] = re[m * NLAT + j];
			rowI[m] = im[m * NLAT + j];
		}
		fft1d(rowR, rowI, true);
		for (let i = 0; i < NLON; i++) out[idx(i, j)] = rowR[i];
	}
	return out;
}

// ---------------------------------------------------------------------------
// Sphere-aware Laplacian (forward direction). Given ψ, compute
//   ζ = (1/(a² cos² φ)) ∂²ψ/∂λ² + (1/(a² cos φ)) ∂/∂φ(cos φ ∂ψ/∂φ).
// 5-point stencil in latitude, periodic in longitude. Pole rows are set
// to the nearest interior row (no flux at the boundary).
// ---------------------------------------------------------------------------
function sphereLaplacian(psi: Float32Array): Float32Array {
	const out = new Float32Array(NLON * NLAT);
	const a2 = A_EARTH * A_EARTH;
	const dlon2 = DLON * DLON;
	const dlat2 = DLAT * DLAT;
	for (let j = 1; j < NLAT - 1; j++) {
		const cosj = COS_LAT[j];
		const cosjm = COS_LAT[j - 1];
		const cosjp = COS_LAT[j + 1];
		const cosFaceM = 0.5 * (cosj + cosjm);
		const cosFaceP = 0.5 * (cosj + cosjp);
		for (let i = 0; i < NLON; i++) {
			const ip = (i + 1) % NLON;
			const im = (i - 1 + NLON) % NLON;
			const lonPart =
				(psi[idx(ip, j)] - 2 * psi[idx(i, j)] + psi[idx(im, j)]) /
				(a2 * cosj * cosj * dlon2);
			// d/dφ (cos φ dψ/dφ) on a staggered cos at half-latitudes
			const fluxP = cosFaceP * (psi[idx(i, j + 1)] - psi[idx(i, j)]);
			const fluxM = cosFaceM * (psi[idx(i, j)] - psi[idx(i, j - 1)]);
			const latPart = (fluxP - fluxM) / (a2 * cosj * dlat2);
			out[idx(i, j)] = lonPart + latPart;
		}
	}
	// Pole rows: copy from nearest interior row (sets ∂ψ/∂φ = 0 at poles)
	for (let i = 0; i < NLON; i++) {
		out[idx(i, 0)] = out[idx(i, 1)];
		out[idx(i, NLAT - 1)] = out[idx(i, NLAT - 2)];
	}
	return out;
}

// ---------------------------------------------------------------------------
// Sphere-aware Poisson solver: given ζ, return ψ such that ∇²ψ = ζ.
// Use FFT in longitude → per-zonal-mode tridiagonal in latitude.
//
// After Fourier in λ, the operator per mode m is:
//   L_m ψ_m = (1/a²) [ψ_m'' - tan(φ) ψ_m' - (m²/cos²φ) ψ_m]
//
// Discretise on interior latitudes j = 1..NLAT-2 with Dirichlet BC at the
// poles (ψ_m(j=0) = ψ_m(j=NLAT-1) = 0 for m ≥ 1). For m = 0 the BC is the
// global ψ mean — fixed at zero (only gradients matter dynamically).
// ---------------------------------------------------------------------------
function tridiagSolve(
	a: Float32Array,
	b: Float32Array,
	c: Float32Array,
	d: Float32Array,
): Float32Array {
	const n = b.length;
	const cp = new Float32Array(n);
	const dp = new Float32Array(n);
	cp[0] = c[0] / b[0];
	dp[0] = d[0] / b[0];
	for (let i = 1; i < n; i++) {
		const denom = b[i] - a[i] * cp[i - 1];
		cp[i] = i < n - 1 ? c[i] / denom : 0;
		dp[i] = (d[i] - a[i] * dp[i - 1]) / denom;
	}
	const x = new Float32Array(n);
	x[n - 1] = dp[n - 1];
	for (let i = n - 2; i >= 0; i--) x[i] = dp[i] - cp[i] * x[i + 1];
	return x;
}

function spherePoisson(zeta: Float32Array): Float32Array {
	const { re: zetaRe, im: zetaIm } = fftLon(zeta);
	const psiRe = new Float32Array(NLON * NLAT);
	const psiIm = new Float32Array(NLON * NLAT);
	const a2 = A_EARTH * A_EARTH;
	const dlat = DLAT;
	const interiorN = NLAT - 2;

	// Pre-compute zonal wavenumbers (signed). Numpy FFT convention:
	// mode index m ↔ wavenumber m for m ≤ N/2, else m - N.
	for (let mIdx = 0; mIdx < NLON; mIdx++) {
		const m = mIdx <= NLON / 2 ? mIdx : mIdx - NLON;
		const m2 = m * m;
		// Build tridiagonal system on interior latitudes (j = 1..NLAT-2)
		const sub = new Float32Array(interiorN);
		const diag = new Float32Array(interiorN);
		const sup = new Float32Array(interiorN);
		const rhsR = new Float32Array(interiorN);
		const rhsI = new Float32Array(interiorN);
		for (let k = 0; k < interiorN; k++) {
			const j = k + 1;
			const t = TAN_LAT[j];
			const c2 = COS_LAT[j] * COS_LAT[j];
			sub[k] = 1 / (dlat * dlat) + t / (2 * dlat);
			diag[k] = -2 / (dlat * dlat) - m2 / c2;
			sup[k] = 1 / (dlat * dlat) - t / (2 * dlat);
			rhsR[k] = a2 * zetaRe[mIdx * NLAT + j];
			rhsI[k] = a2 * zetaIm[mIdx * NLAT + j];
		}
		// Special-case m = 0: the operator has a null space (constants).
		// Set rhs[0] to 0 (anchor) and zero the sub-diagonal at boundary.
		if (m === 0) {
			diag[0] = 1;
			sup[0] = 0;
			rhsR[0] = 0;
			rhsI[0] = 0;
		}
		const xR = tridiagSolve(sub, diag, sup, rhsR);
		const xI = tridiagSolve(sub, diag, sup, rhsI);
		// Poles: ψ_m = 0 for m ≠ 0; for m = 0, copy from nearest interior
		psiRe[mIdx * NLAT + 0] = m === 0 ? xR[0] : 0;
		psiIm[mIdx * NLAT + 0] = m === 0 ? xI[0] : 0;
		psiRe[mIdx * NLAT + NLAT - 1] = m === 0 ? xR[interiorN - 1] : 0;
		psiIm[mIdx * NLAT + NLAT - 1] = m === 0 ? xI[interiorN - 1] : 0;
		for (let k = 0; k < interiorN; k++) {
			psiRe[mIdx * NLAT + k + 1] = xR[k];
			psiIm[mIdx * NLAT + k + 1] = xI[k];
		}
	}
	return ifftLon(psiRe, psiIm);
}

// ---------------------------------------------------------------------------
// Sphere-aware Jacobian:
//   J(ψ, q) = (1/(a² cos φ)) [(∂ψ/∂λ)(∂q/∂φ) - (∂ψ/∂φ)(∂q/∂λ)]
//
// Centred finite differences in both directions, periodic in λ. Pole rows
// have the Jacobian set to zero (no horizontal advection at the singular
// point).
// ---------------------------------------------------------------------------
function sphereJacobian(psi: Float32Array, q: Float32Array): Float32Array {
	const out = new Float32Array(NLON * NLAT);
	for (let j = 1; j < NLAT - 1; j++) {
		const cosj = COS_LAT[j];
		const denom = A_EARTH * A_EARTH * cosj;
		for (let i = 0; i < NLON; i++) {
			const ip = (i + 1) % NLON;
			const im = (i - 1 + NLON) % NLON;
			const dpsi_dlam = (psi[idx(ip, j)] - psi[idx(im, j)]) / (2 * DLON);
			const dq_dphi = (q[idx(i, j + 1)] - q[idx(i, j - 1)]) / (2 * DLAT);
			const dpsi_dphi = (psi[idx(i, j + 1)] - psi[idx(i, j - 1)]) / (2 * DLAT);
			const dq_dlam = (q[idx(ip, j)] - q[idx(im, j)]) / (2 * DLON);
			out[idx(i, j)] = (dpsi_dlam * dq_dphi - dpsi_dphi * dq_dlam) / denom;
		}
	}
	// Poles: zero (no advection at the singular pole point)
	return out;
}

// ---------------------------------------------------------------------------
// Initial condition from ERA5 binary file.
// Layout: [u32 nlon][u32 nlat][f32 lon[nlon]][f32 lat[nlat]]
//         [f32 z[nlon,nlat]][f32 u[nlon,nlat]][f32 v[nlon,nlat]]
// ---------------------------------------------------------------------------
async function loadERA5(url: string): Promise<{
	psi: Float32Array;
	z: Float32Array;
	meta: { time: string; source: string };
}> {
	const buf = await fetch(url).then((r) => r.arrayBuffer());
	const dv = new DataView(buf);
	const nlon = dv.getUint32(0, true);
	const nlat = dv.getUint32(4, true);
	if (nlon !== NLON || nlat !== NLAT) {
		throw new Error(`expected ${NLON}x${NLAT}, got ${nlon}x${nlat}`);
	}
	const offLon = 8;
	const offLat = offLon + nlon * 4;
	const offZ = offLat + nlat * 4;
	// We don't actually need lon/lat from the file (we know they're equiangular
	// with poles), but we read them to advance the offset.
	const z = new Float32Array(buf, offZ, nlon * nlat).slice();
	// Build streamfunction from geopotential: ψ = (z - mean) / f₀.
	// Geostrophic approximation at the reference latitude.
	let sum = 0;
	for (let k = 0; k < z.length; k++) sum += z[k];
	const meanZ = sum / z.length;
	const psi = new Float32Array(nlon * nlat);
	for (let k = 0; k < z.length; k++) psi[k] = (z[k] - meanZ) / F0;
	// Pull JSON metadata
	let meta = { time: "1990-01-05T12:00:00", source: "ERA5 64x32" };
	try {
		const j = await fetch(`${url}.json`).then((r) => r.json());
		meta = { time: j.time, source: j.source };
	} catch {
		// not present is OK
	}
	return { psi, z, meta };
}

// ---------------------------------------------------------------------------
// One leapfrog step. Returns the new vorticity field.
// ---------------------------------------------------------------------------
function rhs(zeta: Float32Array, psi: Float32Array): Float32Array {
	// q = ζ + f
	const q = new Float32Array(NLON * NLAT);
	for (let i = 0; i < NLON; i++) {
		for (let j = 0; j < NLAT; j++) {
			q[idx(i, j)] = zeta[idx(i, j)] + CORIOLIS[j];
		}
	}
	const J = sphereJacobian(psi, q);
	// dζ/dt = -J(ψ, ζ + f)
	for (let k = 0; k < J.length; k++) J[k] = -J[k];
	return J;
}

function runForecast(psi0In: Float32Array): Float32Array[] {
	const psi0 = new Float32Array(psi0In);
	const zeta0 = sphereLaplacian(psi0);
	const frames: Float32Array[] = [new Float32Array(psi0)];

	// Declared as Float32Array (no generic) so reassignment from any returned
	// Float32Array<ArrayBuffer | ArrayBufferLike> is accepted by TS.
	let psiCur: Float32Array = psi0;
	let zetaCur: Float32Array = zeta0;
	let zetaPrev: Float32Array = new Float32Array(zeta0);

	for (let s = 1; s <= TOTAL_STEPS; s++) {
		const tend = rhs(zetaCur, psiCur);
		const zetaNext = new Float32Array(NLON * NLAT);
		if (s === 1) {
			for (let k = 0; k < tend.length; k++) zetaNext[k] = zetaCur[k] + DT * tend[k];
		} else {
			for (let k = 0; k < tend.length; k++) zetaNext[k] = zetaPrev[k] + 2 * DT * tend[k];
		}
		// Robert–Asselin filter on the current step
		if (s > 1) {
			for (let k = 0; k < zetaCur.length; k++) {
				zetaCur[k] += RA_NU * (zetaPrev[k] - 2 * zetaCur[k] + zetaNext[k]);
			}
		}
		const psiNext = spherePoisson(zetaNext);
		zetaPrev = zetaCur;
		zetaCur = zetaNext;
		psiCur = psiNext;
		if (s % SAVE_EVERY === 0) frames.push(new Float32Array(psiCur));
	}
	return frames;
}

// ---------------------------------------------------------------------------
// Visualisation. Equirectangular canvas: 720×360 device pixels (2:1).
// We resample the 64×32 field via bilinear interpolation when drawing.
// ---------------------------------------------------------------------------
// Bright divergent palette — like RdYlBu_r but cranked up. Five stops so we
// pass through a saturated cyan, near-white, and a warm yellow, ending in
// vivid red. Reads punchier on a 3D sphere than the muted ColorBrewer RdBu.
const COLORSTOPS: [number, [number, number, number]][] = [
	[0.0, [15, 90, 215]],     // deep saturated blue
	[0.25, [80, 175, 240]],   // bright sky blue
	[0.5, [248, 248, 240]],   // near-white pivot
	[0.75, [255, 165, 75]],   // warm orange
	[1.0, [225, 50, 55]],     // vivid red
];

function rdbu(t: number): [number, number, number] {
	const x = Math.max(0, Math.min(1, t));
	for (let i = 1; i < COLORSTOPS.length; i++) {
		const [t1, c1] = COLORSTOPS[i];
		if (x <= t1) {
			const [t0, c0] = COLORSTOPS[i - 1];
			const a = (x - t0) / (t1 - t0);
			return [
				Math.round(c0[0] + (c1[0] - c0[0]) * a),
				Math.round(c0[1] + (c1[1] - c0[1]) * a),
				Math.round(c0[2] + (c1[2] - c0[2]) * a),
			];
		}
	}
	return COLORSTOPS[COLORSTOPS.length - 1][1];
}

function drawEquirectangular(
	canvas: HTMLCanvasElement,
	field: Float32Array,
	vmin: number,
	vmax: number,
) {
	const W = canvas.width;
	const H = canvas.height;
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const img = ctx.createImageData(W, H);
	const range = Math.max(1e-9, vmax - vmin);
	for (let py = 0; py < H; py++) {
		// Top of canvas = north pole. Latitude index increases northward.
		const lat = 90 - (py / (H - 1)) * 180;
		const jf = ((lat + 90) / 180) * (NLAT - 1);
		const j0 = Math.floor(jf);
		const j1 = Math.min(NLAT - 1, j0 + 1);
		const tj = jf - j0;
		for (let px = 0; px < W; px++) {
			const lon = (px / W) * 360;
			const ifr = (lon / 360) * NLON;
			const i0 = Math.floor(ifr) % NLON;
			const i1 = (i0 + 1) % NLON;
			const ti = ifr - Math.floor(ifr);
			const v00 = field[i0 * NLAT + j0];
			const v01 = field[i0 * NLAT + j1];
			const v10 = field[i1 * NLAT + j0];
			const v11 = field[i1 * NLAT + j1];
			const v = (1 - ti) * ((1 - tj) * v00 + tj * v01) +
				ti * ((1 - tj) * v10 + tj * v11);
			const t = (v - vmin) / range;
			const [r, g, b] = rdbu(t);
			const k = (py * W + px) * 4;
			img.data[k] = r;
			img.data[k + 1] = g;
			img.data[k + 2] = b;
			img.data[k + 3] = 255;
		}
	}
	ctx.putImageData(img, 0, 0);

	// Grid lines every 30° lon / lat
	ctx.strokeStyle = "rgba(37, 32, 27, 0.18)";
	ctx.lineWidth = 1;
	ctx.beginPath();
	for (let lon = 30; lon < 360; lon += 30) {
		const x = (lon / 360) * W;
		ctx.moveTo(x, 0);
		ctx.lineTo(x, H);
	}
	for (let lat = -60; lat <= 60; lat += 30) {
		const y = ((90 - lat) / 180) * H;
		ctx.moveTo(0, y);
		ctx.lineTo(W, y);
	}
	ctx.stroke();
	// Equator
	ctx.strokeStyle = "rgba(37, 32, 27, 0.45)";
	ctx.lineWidth = 1.2;
	ctx.beginPath();
	ctx.moveTo(0, H / 2);
	ctx.lineTo(W, H / 2);
	ctx.stroke();

	// Axis labels
	ctx.fillStyle = "rgba(37, 32, 27, 0.6)";
	ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
	ctx.textBaseline = "top";
	ctx.fillText("0°", 4, 4);
	ctx.fillText("90°E", W * 0.25 + 4, 4);
	ctx.fillText("180°", W * 0.5 + 4, 4);
	ctx.fillText("90°W", W * 0.75 + 4, 4);
	ctx.textBaseline = "bottom";
	ctx.fillText("90°N", 4, H * 0.0 + 14);
	ctx.fillText("30°N", 4, H * (60 / 180));
	ctx.fillText("30°S", 4, H * (120 / 180));
	ctx.fillText("90°S", 4, H - 4);
}

// ===========================================================================
// React component
// ===========================================================================
export default function ENIACForecast() {
	const globeRef = useRef<HTMLDivElement>(null);
	const textureCanvasRef = useRef<HTMLCanvasElement | null>(null);
	const threeRef = useRef<{
		texture: THREE.CanvasTexture;
		renderer: THREE.WebGLRenderer;
		dispose: () => void;
	} | null>(null);

	const [status, setStatus] = useState<"loading" | "computing" | "ready" | "error">(
		"loading",
	);
	const [error, setError] = useState<string | null>(null);
	const [snapshots, setSnapshots] = useState<Float32Array[] | null>(null);
	const [meta, setMeta] = useState<{ time: string; source: string } | null>(null);
	const [frame, setFrame] = useState(0);
	const [isPlaying, setIsPlaying] = useState(false);
	const rafRef = useRef<number | null>(null);

	// Load + integrate on mount.
	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const { psi, meta } = await loadERA5("/data/era5_500_1990-01-05T12.bin");
				if (cancelled) return;
				setMeta(meta);
				setStatus("computing");
				// Yield to the event loop so the spinner can paint
				await new Promise((r) => setTimeout(r, 30));
				const frames = runForecast(psi);
				if (cancelled) return;
				setSnapshots(frames);
				setStatus("ready");
			} catch (e) {
				if (cancelled) return;
				setError(e instanceof Error ? e.message : String(e));
				setStatus("error");
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	const { vmin, vmax } = useMemo(() => {
		if (!snapshots) return { vmin: -1, vmax: 1 };
		let maxAbs = 0;
		for (const s of snapshots) {
			for (const v of s) {
				const a = Math.abs(v);
				if (a > maxAbs) maxAbs = a;
			}
		}
		return { vmin: -maxAbs, vmax: maxAbs };
	}, [snapshots]);

	// Initialise the offscreen texture canvas exactly once.
	if (!textureCanvasRef.current && typeof document !== "undefined") {
		const c = document.createElement("canvas");
		c.width = 1024;
		c.height = 512;
		textureCanvasRef.current = c;
	}

	// Set up the three.js scene (sphere + orbit controls) once on mount.
	useEffect(() => {
		const container = globeRef.current;
		const tex = textureCanvasRef.current;
		if (!container || !tex) return;

		const width = container.clientWidth;
		const height = 480;

		const scene = new THREE.Scene();
		const camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 100);
		// Pulled back a bit + tilted toward the north pole — the 1990-01-05
		// init has its most dramatic features at high northern latitudes.
		camera.position.set(0, 2.5, 3.3);

		const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
		renderer.setPixelRatio(Math.min(window.devicePixelRatio ?? 1, 2));
		renderer.setSize(width, height);
		renderer.setClearColor(0x000000, 0);
		container.appendChild(renderer.domElement);
		renderer.domElement.style.display = "block";
		renderer.domElement.style.width = "100%";

		const texture = new THREE.CanvasTexture(tex);
		texture.colorSpace = THREE.SRGBColorSpace;
		texture.wrapS = THREE.RepeatWrapping;

		const sphere = new THREE.Mesh(
			new THREE.SphereGeometry(1, 128, 64),
			new THREE.MeshBasicMaterial({ map: texture }),
		);
		// In three.js's default SphereGeometry UVs, the texture's left edge
		// (u = 0) ends up at the BACK of the sphere. Rotate the mesh so
		// longitude 0° sits front-of-camera at the initial view.
		sphere.rotation.y = Math.PI;
		scene.add(sphere);

		// Subtle dark wireframe outline for graticule cue.
		const wire = new THREE.Mesh(
			new THREE.SphereGeometry(1.001, 24, 12),
			new THREE.MeshBasicMaterial({
				color: 0x25201b,
				wireframe: true,
				transparent: true,
				opacity: 0.06,
			}),
		);
		scene.add(wire);

		const controls = new OrbitControls(camera, renderer.domElement);
		controls.enableDamping = true;
		controls.dampingFactor = 0.07;
		controls.enablePan = false;
		controls.minDistance = 1.6;
		controls.maxDistance = 7;
		controls.target.set(0, 0, 0);
		controls.rotateSpeed = 0.55;

		let raf = 0;
		const loop = () => {
			controls.update();
			renderer.render(scene, camera);
			raf = requestAnimationFrame(loop);
		};
		raf = requestAnimationFrame(loop);

		const onResize = () => {
			const w = container.clientWidth;
			renderer.setSize(w, height);
			camera.aspect = w / height;
			camera.updateProjectionMatrix();
		};
		window.addEventListener("resize", onResize);

		threeRef.current = {
			texture,
			renderer,
			dispose: () => {
				cancelAnimationFrame(raf);
				window.removeEventListener("resize", onResize);
				controls.dispose();
				sphere.geometry.dispose();
				(sphere.material as THREE.Material).dispose();
				wire.geometry.dispose();
				(wire.material as THREE.Material).dispose();
				texture.dispose();
				renderer.dispose();
				if (renderer.domElement.parentElement === container) {
					container.removeChild(renderer.domElement);
				}
			},
		};
		return () => {
			threeRef.current?.dispose();
			threeRef.current = null;
		};
	}, []);

	// Repaint the texture canvas + mark texture dirty whenever the frame changes.
	useEffect(() => {
		if (!snapshots || !textureCanvasRef.current || !threeRef.current) return;
		const f = snapshots[Math.min(frame, snapshots.length - 1)];
		drawEquirectangular(textureCanvasRef.current, f, vmin, vmax);
		threeRef.current.texture.needsUpdate = true;
	}, [snapshots, frame, vmin, vmax]);

	useEffect(() => {
		if (!isPlaying || !snapshots) return;
		let last = performance.now();
		const fps = 12;
		const tick = (now: number) => {
			if (now - last >= 1000 / fps) {
				last = now;
				setFrame((f) => {
					if (f >= snapshots.length - 1) {
						setIsPlaying(false);
						return snapshots.length - 1;
					}
					return f + 1;
				});
			}
			rafRef.current = requestAnimationFrame(tick);
		};
		rafRef.current = requestAnimationFrame(tick);
		return () => {
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
		};
	}, [isPlaying, snapshots]);

	const togglePlay = () => {
		if (!snapshots) return;
		if (frame >= snapshots.length - 1) setFrame(0);
		setIsPlaying((p) => !p);
	};
	const reset = () => {
		setIsPlaying(false);
		setFrame(0);
	};
	const goToEnd = () => {
		setIsPlaying(false);
		if (snapshots) setFrame(snapshots.length - 1);
	};

	const hoursAt = useMemo(() => {
		if (!snapshots) return 0;
		return (frame / Math.max(1, snapshots.length - 1)) * TOTAL_HOURS;
	}, [frame, snapshots]);

	return (
		<div className="mafs-figure eniac-figure">
			<div className="eniac-canvas-wrap eniac-globe-wrap">
				<div
					ref={globeRef}
					className="eniac-globe"
					style={{ width: "100%", height: 480 }}
				/>
				{status !== "ready" && (
					<div
						className={`eniac-overlay${status === "error" ? " eniac-overlay--error" : ""}`}
					>
						{status === "loading" && "loading ERA5…"}
						{status === "computing" && "integrating barotropic vorticity equation…"}
						{status === "error" && (
							<>
								failed to load forecast
								<br />
								<span style={{ opacity: 0.6 }}>{error}</span>
							</>
						)}
					</div>
				)}
			</div>

			<div className="mafs-legend">
				<span className="mafs-swatch" style={{ background: "rgb(15, 90, 215)" }} />
				<span>trough (low pressure)</span>
				<span className="mafs-swatch" style={{ background: "rgb(248, 248, 240)" }} />
				<span>neutral</span>
				<span className="mafs-swatch" style={{ background: "rgb(225, 50, 55)" }} />
				<span>ridge (high pressure)</span>
			</div>

			{meta && (
				<div className="mafs-readout">
					<K
						tex={`\\text{init}: \\text{${meta.time.slice(0, 16).replace("T", "\\,")}\\,UTC}`}
					/>
					<K tex={"\\text{level}: 500\\,\\text{hPa}"} />
					<K tex={"\\text{grid}: 64\\times 32"} />
				</div>
			)}

			<div className="mafs-player">
				<button
					type="button"
					className="mafs-player-btn primary"
					onClick={togglePlay}
					disabled={status !== "ready"}
				>
					{isPlaying
						? "⏸ pause"
						: frame >= (snapshots?.length ?? 1) - 1
							? "↻ replay"
							: "▶ play"}
				</button>
				<button
					type="button"
					className="mafs-player-btn"
					onClick={reset}
					disabled={status !== "ready"}
				>
					⏮ reset
				</button>
				<button
					type="button"
					className="mafs-player-btn"
					onClick={goToEnd}
					disabled={status !== "ready"}
				>
					⏭ end
				</button>
				<input
					type="range"
					className="mafs-player-scrub"
					min="0"
					max={(snapshots?.length ?? 1) - 1}
					step="1"
					value={frame}
					onChange={(e) => {
						setIsPlaying(false);
						setFrame(Number(e.target.value));
					}}
					disabled={status !== "ready"}
				/>
				<span className="mafs-player-step">
					<K tex={`t = +${hoursAt.toFixed(0)}\\,\\text{h}`} />
				</span>
			</div>
		</div>
	);
}
