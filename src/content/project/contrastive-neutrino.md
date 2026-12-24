---
title: Contrastive learning for neutrino data
description: Learning representations of neutrino detector data that stay robust when real detectors differ from the simulation they were trained on.
date: 2025-02
image: /images/projects/contrastive-neutrino/event-display.webp
imageAlt: 3D event display of a simulated electron event in a liquid-argon TPC
links:
  - { kind: paper, label: Paper, href: "https://arxiv.org/abs/2502.07724" }
  - { kind: paper, label: Phys. Rev. D, href: "https://doi.org/10.1103/PhysRevD.111.092011" }
  - { kind: code, label: Code, href: "https://github.com/radiradev/contrastive-neutrino" }
  - { kind: code, label: Detector simulation, href: "https://github.com/radiradev/larpix-detector-sim" }
  - { kind: data, label: Dataset, href: "https://doi.org/10.5281/zenodo.10998285" }
---

Neutrino analyses use large simulated datasets, so a model must work when the real detector behaves a little differently. We train sparse 3D encoders with unsupervised and supervised contrastive learning, using physically motivated augmentations producing embeddings robust to detector effects.

We test this on a liquid-argon TPC and on a fine-grained plastic scintillator detector. In both, contrastive pre-training retains accuracy under shifts better than other methods.
