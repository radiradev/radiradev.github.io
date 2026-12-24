# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "scipy", "matplotlib", "pillow", "eccodes", "eccodeslib", "truststore"]
# ///
"""Hero image for the weather-models post.

IFS HRES total column water vapour (colour), with texture smeared along the
850 hPa wind (line integral convolution), on an orthographic globe.
Data: ECMWF open data, CC-BY-4.0. The portal only keeps the last few days of
runs, so pass a recent --date (or keep the --cache file) to re-render.

    uv run scripts/hres-hero.py --date 20261222 --out src/assets/posts/hres-water-vapour-atlantic.jpg
"""

import argparse, json, os, urllib.request
import numpy as np
from scipy.ndimage import map_coordinates as mc, gaussian_filter as gf
from matplotlib.colors import LinearSegmentedColormap as L
from PIL import Image


def fetch(date, step):
    """Range-request just the fields we need; return {name: 721x1440 array, lon from 0E}."""
    import eccodes as ec
    import truststore

    truststore.inject_into_ssl()  # verify TLS against the OS certificate store

    base = f"https://data.ecmwf.int/forecasts/{date}/00z/ifs/0p25/oper/{date}000000-{step}h-oper-fc"
    want = {("tcwv", None), ("lsm", None), ("u", "850"), ("v", "850")}
    out = {}
    for line in urllib.request.urlopen(base + ".index").read().decode().splitlines():
        m = json.loads(line)
        key = (m["param"], m.get("levelist"))
        if key not in want:
            continue
        rng = f"bytes={m['_offset']}-{m['_offset'] + m['_length'] - 1}"
        g = ec.codes_new_from_message(
            urllib.request.urlopen(urllib.request.Request(base + ".grib2", headers={"Range": rng})).read()
        )
        a = ec.codes_get_values(g).reshape(ec.codes_get(g, "Nj"), ec.codes_get(g, "Ni"))
        lon0 = ec.codes_get(g, "longitudeOfFirstGridPointInDegrees")
        out[key[0] + (key[1] or "")] = np.roll(a, -int(round((-lon0) % 360 / 0.25)), 1).astype("f4")
    return out


p = argparse.ArgumentParser()
p.add_argument("--date", required=True)
p.add_argument("--step", type=int, default=24)
p.add_argument("--out", required=True)
p.add_argument("--cache", help="optional .npz to save/reuse the fields")
p.add_argument("--lon", type=float, default=-38)
p.add_argument("--lat", type=float, default=38)
p.add_argument("--w", type=int, default=2000)
p.add_argument("--h", type=int, default=1125)
p.add_argument("--r", type=float, default=0.5, help="globe radius / width")
p.add_argument("--cx", type=float, default=0.52)
p.add_argument("--cy", type=float, default=0.74)
p.add_argument("--pal", default="blue")
a = p.parse_args()
W, H = a.w, a.h
f = np.load(a.cache) if a.cache and os.path.exists(a.cache) else fetch(a.date, a.step)
s = W / 900
if a.cache and not os.path.exists(a.cache):
    np.savez(a.cache, **f)
# Single hue, dark = dry. Climbs fast to ~35 kg/m2 so moisture plumes glow, then flattens
# so the tropics stay pale blue instead of blowing out. Keep in sync with weather-figures.py.
PAL = {
    "blue": [
        "#060b18",
        "#0c1b38",
        "#143761",
        "#25598c",
        "#4a87b3",
        "#86b7d3",
        "#98c3da",
        "#a3cbdf",
        "#aed3e4",
    ],
}
cm = L.from_list("x", PAL[a.pal], 1024)
y, x = np.mgrid[0:H, 0:W].astype("f4")
R = a.r * W
X = (x - a.cx * W) / R
Y = -(y - a.cy * H) / R
r2 = X * X + Y * Y
Z = np.sqrt(np.clip(1 - r2, 0, 1))
la0, lo0 = np.radians([a.lat, a.lon])
c, sn = np.cos(la0), np.sin(la0)
lat = np.arcsin(np.clip(Y * c + Z * sn, -1, 1))
lon = lo0 + np.arctan2(X, Z * c - Y * sn)
gj = (90 - np.degrees(lat)) * 4
gi = (np.degrees(lon) % 360) * 4


def smp(F, o=3):
    P = np.pad(F, ((0, 0), (8, 8)), mode="wrap")
    return mc(P, [gj, gi + 8], order=o, mode="nearest")


q = np.clip(smp(f["tcwv"]), 0, None)
u = smp(f["u850"], 1)
v = smp(f["v850"], 1)
land = smp(f["lsm"], 1)
# wind projected to screen
dl = lon - lo0
sx = u * np.cos(dl) - v * np.sin(lat) * np.sin(dl)
sy = u * sn * np.sin(dl) + v * (c * np.cos(lat) + sn * np.sin(lat) * np.cos(dl))
sp = np.hypot(sx, sy) + 1e-3
k = np.clip(sp / 14, 0.12, 1)  # streak length follows speed
vx, vy = sx / sp * k, -sy / sp * k
rng = np.random.default_rng(7)
n = gf(rng.standard_normal((H, W)).astype("f4"), 0.6 * s)
acc = n.copy()
wt = 1.0
N = 22
for sg in (1, -1):
    px, py = x.copy(), y.copy()
    for i in range(N):
        ux = mc(vx, [py, px], order=1, mode="nearest")
        uy = mc(vy, [py, px], order=1, mode="nearest")
        px += sg * ux * s * 1.1
        py += sg * uy * s * 1.1
        w = np.cos(np.pi / 2 * (i + 1) / (N + 1)) ** 2
        acc += w * mc(n, [py, px], order=1, mode="wrap")
        wt += w
acc /= gf(np.sqrt(gf(acc**2, 12 * s)), 6 * s) + 1e-6
t = np.clip((q / 66) ** 0.72, 0, 1)
acc *= 1 - 0.6 * np.clip((t - 0.7) / 0.2, 0, 1)  # calmer brushstrokes in the slack, humid tropics
hs = gf(t, 1.8 * s)
gy, gx = np.gradient(hs)
rel = 0.30 * np.tanh((-gx - gy) * s * 14)
rgb = cm(np.clip(t + 0.016 * acc, 0, 1))[..., :3]
rgb = rgb * (1 + 0.085 * np.clip(acc, -2.2, 2.2) + rel)[..., None]
# coast: thin pale line from land-sea mask
g = np.hypot(*np.gradient(gf(land, 0.6 * s))) * s
coast = np.clip(np.exp(-(((gf(land, 0.6 * s) - 0.5) / (np.maximum(g / s, 0.02) * 0.75 * s)) ** 2)), 0, 1) * (
    g > 0.02
)
rgb = rgb * (1 - 0.38 * coast[..., None]) + np.array([1, 0.97, 0.9]) * 0.38 * coast[..., None]
rgb *= (0.35 + 0.65 * np.clip(Z * 1.9, 0, 1) ** 0.7)[..., None]  # limb darkening
r = np.sqrt(r2)
fres = np.clip((r - 0.93) / 0.07, 0, 1) ** 2.5
rgb += np.array([0.35, 0.55, 0.68]) * fres[..., None] * 0.45
bg = np.array([0.030, 0.038, 0.065]) * np.ones((H, W, 1))
bg = (
    bg
    + np.array([0.25, 0.45, 0.62])
    * (np.exp(-np.clip(r - 1, 0, 9) / 0.022) * 0.55 + np.exp(-np.clip(r - 1, 0, 9) / 0.12) * 0.16)[..., None]
)
m = np.clip((1 - r) * R + 0.5, 0, 1)[..., None]
out = np.clip(rgb * m + bg * (1 - m), 0, 1)
Image.fromarray((out * 255 + rng.random(out.shape)).clip(0, 255).astype("u1")).save(a.out, quality=93)
print(a.out, "q max in view", q[r < 1].max())
