# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "scipy", "matplotlib", "pillow", "eccodes", "eccodeslib", "truststore"]
# ///
"""Images and data for the weather post's figures, all from 12 Dec 2026, 00 UTC onwards.

  rollout       RolloutCompare: ECMWF's AIFS Single (MSE-trained) vs. the IFS analysis, 10 days
  assimilation  AssimilationMap: 12 h forecast, correction (analysis - forecast), analysis
  balloons      AssimilationMap: radiosonde water vapor vs. forecast and analysis. Slow (~10 min):
                NOAA's IGRA archive serves one zip per station
  geneva        TrainingTarget: sea-level pressure at Geneva airport for 10 days: station readings,
                corrected states, and one forecast that is never corrected
  tensor        TensorStack: five global fields as sheets, plus their values on a 2 deg grid

ECMWF open data, CC-BY-4.0. Balloons: NOAA NCEI, IGRA v2. Geneva station: MeteoSwiss.

    uv run scripts/weather-figures.py [--only rollout assimilation balloons geneva tensor]
"""

import argparse
import csv
import datetime as dt
import io
import json
import os
import re
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from matplotlib.colors import LinearSegmentedColormap
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

BUCKET = "https://storage.googleapis.com/ecmwf-open-data"
T0 = dt.datetime(2026, 12, 12)
STEPS = list(range(0, 241, 12))
LON0, LAT0, NX, NY = 270, 72, 480, 240  # 90W-30E, 72N-12N at 0.25 deg: North Atlantic and Europe
W, H = 960, 480


def ramp(*colours):
    return LinearSegmentedColormap.from_list("x", colours, 1024)


# Total column water: same palette and scaling as hres-hero.py.
WATER = ramp(
    "#060b18", "#0c1b38", "#143761", "#25598c", "#4a87b3", "#86b7d3", "#98c3da", "#a3cbdf", "#aed3e4"
)  # fmt: skip


def water(a):
    return WATER(np.clip((np.clip(a, 0, None) / 66) ** 0.72, 0, 1))[..., :3]


def get(url, rng=None):
    req = urllib.request.Request(url, headers={"Range": rng} if rng else {})
    for attempt in range(4):
        try:
            return urllib.request.urlopen(req, timeout=60).read()
        except OSError:
            if attempt == 3:
                raise


def field(run, model, step, param="tcw", level=None):
    """One global 0.25 deg field, 90N first, longitudes from 0E."""
    import eccodes as ec

    base = f"{BUCKET}/{run:%Y%m%d}/{run:%H}z/{model}/0p25/oper/{run:%Y%m%d%H}0000-{step}h-oper-fc"
    index = map(json.loads, get(base + ".index").splitlines())
    m = next(r for r in index if r["param"] == param and r.get("levelist") == level)
    g = ec.codes_new_from_message(
        get(base + ".grib2", f"bytes={m['_offset']}-{m['_offset'] + m['_length'] - 1}")
    )
    a = ec.codes_get_values(g).reshape(721, 1440)
    lon0 = ec.codes_get(g, "longitudeOfFirstGridPointInDegrees")
    return np.roll(a, -int(round((-lon0) % 360 / 0.25)), 1).astype("f4")


def crop(a):
    return np.roll(a, -LON0 * 4, 1)[(90 - LAT0) * 4 : (90 - LAT0) * 4 + NY, :NX]


def upsample(a):
    y, x = np.mgrid[0:H, 0:W]
    return map_coordinates(a, [(y + 0.5) * NY / H - 0.5, (x + 0.5) * NX / W - 0.5], order=3, mode="nearest")


def coast_mask(land):
    ls = gaussian_filter(land, 1)
    g = np.hypot(*np.gradient(ls))
    return (np.exp(-(((ls - 0.5) / (np.maximum(g, 0.02) * 0.8)) ** 2)) * (g > 0.02) * 0.4)[..., None]


def save(rgb, coast, path, quality=72, adaptive=False):
    """Pale coastlines; with `adaptive`, dark ones where the map underneath is light."""
    line = np.array([1, 0.97, 0.9])
    if adaptive:
        light = gaussian_filter(rgb.mean(-1), 6)[..., None] > 0.5
        line = np.where(light, np.array([0.05, 0.07, 0.12]), line)
    rgb = rgb * (1 - coast) + line * coast
    Image.fromarray((rgb * 255).round().astype("u1")).save(path, quality=quality, method=6)


def rollout(out):
    with ThreadPoolExecutor(6) as ex:
        ai = list(ex.map(lambda s: crop(field(T0, "aifs-single", s)), STEPS))
        an = list(ex.map(lambda s: crop(field(T0 + dt.timedelta(hours=s), "ifs", 0)), STEPS))
    coast = coast_mask(upsample(crop(field(T0, "ifs", 0, "lsm"))))

    weight = np.cos(np.radians(LAT0 - np.arange(NY) * 0.25))[:, None] * np.ones(NX)
    small = lambda f: f - gaussian_filter(f, 4)  # structure finer than ~1 deg std
    mean = lambda f: float((f * weight).sum() / weight.sum())
    stats = []
    for s, a, t in zip(STEPS, ai, an):
        save(water(upsample(a)), coast, f"{out}/ai-{s:03d}.webp")
        save(water(upsample(t)), coast, f"{out}/truth-{s:03d}.webp")
        detail = mean(small(a) ** 2) / mean(small(t) ** 2)
        stats.append({"h": s, "detail": round(detail, 3), "rmse": round(mean((a - t) ** 2) ** 0.5, 2)})
    print(json.dumps(stats))


def assimilation(out):
    fc = upsample(crop(field(T0 - dt.timedelta(hours=12), "ifs", 12)))
    an = upsample(crop(field(T0, "ifs", 0)))
    coast = coast_mask(upsample(crop(field(T0, "ifs", 0, "lsm"))))
    # sienna = drier, blue = wetter, dark = unchanged; full colour at 8 kg/m2
    div = ramp("#ffb27a", "#b9502a", "#111827", "#2f7fb8", "#b4e0f4")
    save(water(fc), coast, f"{out}/forecast.webp")
    save(div(np.clip((an - fc) / 16 + 0.5, 0, 1))[..., :3], coast, f"{out}/correction.webp")
    save(water(an), coast, f"{out}/analysis.webp")
    print("assimilation: correction rms", round(float(np.sqrt(((an - fc) ** 2).mean())), 2), "kg/m2")


IGRA = "https://www.ncei.noaa.gov/pub/data/igra"


def column_vapour(text):
    """Water vapour (kg/m2) from the T0 sounding in an IGRA v2 station file, or None."""
    head = re.search(rf"^#\S+ {T0:%Y %m %d %H} .*$", text, re.M)
    if not head:
        return None
    n = int(head[0][32:36])
    levels = {}
    for line in text[head.end() + 1 :].split("\n", n)[:n]:
        pres, temp, rh, depression = (int(line[a:b]) for a, b in ((9, 15), (22, 27), (28, 33), (34, 39)))
        if pres <= 0 or temp <= -8888:
            continue
        magnus = lambda c: 6.112 * np.exp(17.67 * c / (c + 243.5))  # noqa: E731
        if depression > -8888:
            e = magnus((temp - depression) / 10)
        elif rh > -8888:
            e = rh / 1000 * magnus(temp / 10)
        else:
            continue
        levels[pres / 100] = 0.622 * e / (pres / 100 - 0.378 * e)
    p = np.array(sorted(levels, reverse=True))
    if len(p) < 8 or p[0] < 700 or p[-1] > 420:  # needs most of the moist layer
        return None
    return float(-np.trapezoid([levels[k] for k in p], p) * 100 / 9.80665)


def balloons(out):
    listing = get(f"{IGRA}/data/data-y2d/").decode()
    have = set(re.findall(rf"([A-Z0-9]{{11}})-data-beg{T0:%Y}", listing))
    stations = []
    for line in get(f"{IGRA}/igra2-station-list.txt").decode().splitlines():
        try:
            sid, lat, lon = line[:11], float(line[12:20]), float(line[21:30]) % 360
        except ValueError:
            continue
        if sid == "UVM00043243":  # Kavali, India: listed at 0.008E instead of 80E
            continue
        if sid in have and LAT0 - NY / 4 < lat < LAT0 and 0 < (lon - LON0) % 360 < NX / 4:
            stations.append((sid, lat, lon, line[41:71].strip()))

    def sounding(s):
        z = zipfile.ZipFile(io.BytesIO(get(f"{IGRA}/data/data-y2d/{s[0]}-data-beg{T0:%Y}.txt.zip")))
        return column_vapour(z.read(z.namelist()[0]).decode("ascii", "replace"))

    with ThreadPoolExecutor(5) as ex:
        write_balloons([(*s, v) for s, v in zip(stations, ex.map(sounding, stations)) if v is not None], out)


def place(name):
    """Readable station name: no upper case, qualifiers or airport suffixes."""
    name = re.sub(r"\s*[(;/].*", "", name)
    name = re.sub(r"( AWOS)?( A| UA| HI)$", "", name)
    name = "-".join(part.title() for part in name.split("-")).replace("'S", "'s").replace("'N", "'n")
    return {
        "Weather Forecast Office": "Guam",
        "Mcgrath": "McGrath",
        "Vandenberg Afb": "Vandenberg",
        "Payerne": "Payerne, Switzerland",
        "Sodankyla Arctic Research Cent": "Sodankyla",
        "Aerop.Internacional Merida": "Merida",
        "Oberschleia Heim": "Oberschleissheim",
        "S. Pietro Capofiume Rds": "San Pietro Capofiume",
        "Orland Iii": "Orland",
    }.get(name, name)


def write_balloons(soundings, out):
    fc = field(T0 - dt.timedelta(hours=12), "ifs", 12, "tcwv")
    an = field(T0, "ifs", 0, "tcwv")
    at = lambda a, lat, lon: float(map_coordinates(a, [[(90 - lat) * 4], [lon * 4]], order=1)[0])
    rows = [
        {
            "id": sid,
            "name": place(name),
            "x": round((lon - LON0) % 360 / (NX / 4), 4),
            "y": round((LAT0 - lat) / (NY / 4), 4),
            "fc": round(at(fc, lat, lon), 1),
            "obs": round(v, 1),
            "an": round(at(an, lat, lon), 1),
        }
        for sid, lat, lon, name, v in soundings
    ]
    with open(f"{out}/balloons.json", "w") as f:
        json.dump(rows, f, separators=(",", ":"))
    rms = lambda k: np.sqrt(np.mean([(r["obs"] - r[k]) ** 2 for r in rows]))
    print(f"balloons: {len(rows)}; rms vs forecast {rms('fc'):.2f}, vs analysis {rms('an'):.2f} kg/m2")


STATION = "https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/gve/ogd-smn_gve_t_recent.csv"
GENEVA = (46.2475, 6.1277)  # airport weather station


def geneva():
    """Writes src/data/geneva.json (hPa, every 6 h); the figure is drawn at build time."""
    lat, lon = GENEVA
    hours = range(0, 241, 6)
    times = [T0 + dt.timedelta(hours=h) for h in hours]
    at = lambda a: float(map_coordinates(a, [[(90 - lat) * 4], [lon * 4]], order=1)[0]) / 100  # noqa: E731
    with ThreadPoolExecutor(12) as ex:
        corrected = ex.map(lambda t: at(field(t, "ifs", 0, "msl")), times)
        free = ex.map(lambda h: at(field(T0, "ifs", h, "msl")), hours)
        first_guess = ex.map(lambda t: at(field(t, "ifs", 6, "msl")), times[:-1])
        rows = csv.DictReader(io.StringIO(get(STATION).decode("latin1")), delimiter=";")
        station = {r["reference_timestamp"]: r["pp0qffs0"] for r in rows}  # reduced to sea level
        obs = np.array([float(station[f"{t:%d.%m.%Y %H:%M}"]) for t in times])
        corrected, free, first_guess = (np.array(list(v)) for v in (corrected, free, first_guess))
    # Observation error from the mean product of the two misfits (Desroziers et al., 2005)
    sigma = float(np.sqrt(((obs - corrected)[1:] * (obs[1:] - first_guess)).mean()))
    data = {"sigma": round(sigma, 2)}
    data |= {k: [round(float(x), 1) for x in v] for k, v in (("measured", obs), ("corrected", corrected), ("free", free))}
    with open("src/data/geneva.json", "w") as f:
        json.dump(data, f, separators=(",", ":"))
    print(f"geneva: sigma {sigma:.2f} hPa")
    for name, v in (("corrected", corrected), ("free", free)):
        err = np.abs(v - obs)
        print(f"geneva: {name} mean error {err.mean():.1f}, largest {err.max():.1f} hPa")


# key: (param, level, add, multiply, low, high, palette, integer scale of the stored values)
SHEETS = {
    "water": ("tcw", None, 0, 1, None, None, None, 100),
    "temperature": (
        "2t", None, -273.15, 1, -40, 40,
        ramp("#16245a", "#2f6aa8", "#8fbedb", "#f4ecdc", "#eda36c", "#c0492b", "#6b1616"), 10,
    ),
    "pressure": (
        "msl", None, 0, 0.01, 978, 1048,
        ramp("#3a1d4f", "#7a559a", "#c4b0d3", "#f3ecdd", "#c3cf97", "#7c9445", "#3f541c"), 10,
    ),
    "wind": (
        "10u", None, 0, 1, -18, 18,
        ramp("#5a3208", "#a86a1f", "#e0bf86", "#f5f0e4", "#92cdc2", "#2f8f86", "#07463f"), 10,
    ),
    "height": (
        "gh", "500", 0, 1, 4900, 5920,
        ramp("#1b1238", "#4a2467", "#8f3a72", "#d1605f", "#f0a35e", "#f9dc96"), 5,
    ),
}  # fmt: skip
LEFT = 191  # western edge in deg E, so Europe sits in the middle


def tensor(out):
    centred = lambda a: np.roll(a, -LEFT * 4, 1)
    half = lambda a: a[:720].reshape(360, 2, 720, 2).mean((1, 3))
    coast = coast_mask(half(centred(field(T0, "ifs", 0, "lsm"))))
    packed = []
    for key, (param, level, add, mul, lo, hi, cmap, scale) in SHEETS.items():
        a = centred(field(T0, "ifs", 0, param, level)) * mul + add
        print(f"tensor: {key} {a.min():.1f} to {a.max():.1f}")
        f = half(a)
        rgb = water(f) if cmap is None else cmap(np.clip((f - lo) / (hi - lo), 0, 1))[..., :3]
        save(rgb, coast, f"{out}/{key}.webp", quality=80, adaptive=True)
        packed.append(
            np.round(a[4::8, ::8] * scale).astype("<i2")
        )  # 90 x 180, 89N first; includes 47N 7E, next to Payerne
    np.stack(packed).tofile(f"{out}/values.bin")


def main():
    figures = {"rollout": rollout, "assimilation": assimilation, "balloons": balloons, "geneva": geneva, "tensor": tensor}
    p = argparse.ArgumentParser()
    p.add_argument("--out", default="public/images")
    p.add_argument("--only", nargs="+", choices=figures, default=list(figures))
    a = p.parse_args()
    import truststore

    truststore.inject_into_ssl()  # verify TLS against the OS certificate store
    for name in a.only:
        if name == "geneva":
            geneva()
            continue
        folder = f"{a.out}/{'assimilation' if name == 'balloons' else name}"
        os.makedirs(folder, exist_ok=True)
        figures[name](folder)


if __name__ == "__main__":
    main()
