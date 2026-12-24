---
title: Varda-single-1.0
description: AI weather forecasting for the Alps at 1 km resolution and with hourly frequency.
date: 2026-10
featured: true
image: /images/projects/varda-single-1/wind-10m.webp
imageAlt: Varda-single 10 m wind speed forecast over Switzerland at 1 km, +12 h
links:
  - { kind: paper, label: Paper, href: "https://arxiv.org/abs/2610.01835" }
  - { kind: weights, label: Weights, href: "https://huggingface.co/MeteoSwiss/Varda-single-1.0" }
  - { kind: code, label: Evaluation code, href: "https://github.com/MeteoSwiss/evalml" }
  - { kind: code, label: Anemoi, href: "https://github.com/ecmwf/anemoi" }
---

MeteoSwiss' first AI forecast system. It consists of two forecasting models: a 6-hourly forecaster and a temporal downscaler to get to hourly resolution. These models run on nested 1 km regional grid and a 31 km grid globally.

It is pre-trained on ERA5, trained on MeteoSwiss' 20-year kilometre-scale regional reanalysis, then fine-tuned on operational analyses. It matches or outperforms the physical 1 km model and generally beats the 2 km physical model of MeteoSwiss.
