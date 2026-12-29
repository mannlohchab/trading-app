"""Score for the TradingGurukul film: 120 BPM, warm and clean, synthesized from synth.py."""

import json
import sys

import numpy as np

from synth import SR, bass_note, bell, clap, filt, hat, kick, midi, noise_sweep, pad_note, place, pluck, reverb, write_wav

rng = np.random.default_rng(11)
T = json.load(open(sys.argv[1]))
sec = lambda f: f / T["fps"]  # noqa: E731
S = {k: (sec(a), sec(b)) for k, (a, b) in T["scenes"].items()}
beat = sec(T["beat"])
total = S["close"][1]
N = int(total * SR) + SR
drums, bass, keys, pads, fx = (np.zeros((2, N)) for _ in range(5))

# F# minor colour: Dmaj7, E, F#m7, C#m7
PROG = [([50, 57, 61, 66], 38), ([52, 59, 64, 68], 40), ([54, 57, 61, 64], 42), ([49, 56, 59, 64], 37)]
logo, groove, lift, end = S["logo"][0], S["live"][0], S["indicators"][0], S["close"][0]
breakdown, drop = S["agent"][0], S["agent"][0] + 8 * beat
chord = lambda t: PROG[int(max(0.0, t - logo) / (beat * 8)) % 4]  # noqa: E731

t = 0.0
while t < end:
    notes, _ = chord(t)
    dur = min(beat * 8 if t >= logo else logo, end - t)
    for n in notes:
        place(pads, pad_note(midi(n), dur, attack=1.2 if t < logo else 0.2, release=1.0) * 0.085, t, pan=rng.uniform(-0.6, 0.6))
    t += dur
pads = np.stack([filt(pads[c], hi=1800) for c in range(2)])


def impact(at, gain=1.0):
    n = int(2.4 * SR)
    tt = np.arange(n) / SR
    boom = np.sin(2 * np.pi * np.cumsum(40 + 110 * np.exp(-tt / 0.05)) / SR) * np.exp(-tt / 0.8)
    crack = filt(rng.standard_normal(n), lo=900, hi=9000) * np.exp(-tt / 0.05)
    place(fx, np.tanh(2.0 * (boom + 0.3 * crack)) * 0.7 * gain, at)


# intro: a soft note per candle cluster, then a riser into the logo
for i in range(10):
    place(keys, pluck(midi([66, 69, 73, 76, 78][i % 5]), 1800 + i * 200) * 0.10, 0.15 + i * 0.22, pan=rng.uniform(-0.5, 0.5))
place(fx, noise_sweep(1.6, 300, 8000, lambda u: u**2.4) * 0.4, logo - 1.6)
impact(logo)
for m in (66, 73, 78):
    place(fx, bell(midi(m), 3.0) * 0.10, logo, pan=rng.uniform(-0.4, 0.4))

i, t = 0, groove
while t < end - 1e-6:
    notes, root = chord(t)
    quiet = breakdown <= t < drop
    if i % 2 == 0 and not quiet:
        place(drums, kick(0.42, f0=46, punch=130, tau=0.19) * 0.8, t)
    if i % 2 == 1 and not quiet:
        place(drums, hat(0.07, 0.018) * 0.18, t, pan=0.25)
        place(bass, bass_note(midi(root + (12 if i % 8 == 7 else 0)), beat * 0.45) * 0.42, t)
    if t >= lift and i % 4 == 2 and not quiet:
        place(drums, clap() * 0.18, t, pan=-0.1)
    if t >= lift or i % 4 == 0:
        seq = [notes[0] + 12, notes[2] + 12, notes[1] + 12, notes[3] + 12]
        place(keys, pluck(midi(seq[i % 4]), 1200 if quiet else 2800 + 900 * np.sin(i / 9)) * 0.12, t, pan=0.4 if i % 2 else -0.4)
    i += 1
    t += beat / 2

place(fx, noise_sweep(drop - breakdown, 300, 9000, lambda u: u**2.5) * 0.3, breakdown)
impact(drop, 0.6)
for name in ("indicators", "draw", "grid", "replay", "agent", "tester"):
    place(fx, noise_sweep(0.35, 700, 5000, lambda u: u**2) * 0.16, S[name][0] - 0.35)
for f in T["clicks"]:  # pointer clicks
    n = int(0.05 * SR)
    tick = filt(rng.standard_normal(n), lo=2500, hi=9000) * np.exp(-np.arange(n) / SR / 0.006)
    place(fx, tick * 0.55, sec(f))
for f in T["keys"]:  # typing
    n = int(0.03 * SR)
    place(fx, filt(rng.standard_normal(n), lo=1800, hi=7000) * np.exp(-np.arange(n) / SR / 0.004) * 0.3, sec(f), pan=rng.uniform(-0.2, 0.2))
for f, m in zip(T["steps"], (73, 78, 81)):  # the agent finishing each step
    place(fx, bell(midi(m), 1.4) * 0.09, sec(f))
impact(end, 0.9)
for m in (54, 66, 73, 78, 80):
    place(fx, bell(midi(m), 5.0) * 0.11, end, pan=rng.uniform(-0.5, 0.5))
    place(pads, pad_note(midi(m - 12), total - end, attack=0.05, release=2.5) * 0.08, end, pan=rng.uniform(-0.5, 0.5))

duck = np.ones(N)
k = int(0.2 * SR)
shape = 1 - 0.45 * np.exp(-np.arange(k) / SR / 0.07)
t = groove
while t < end:
    if not breakdown <= t < drop:
        a = int(t * SR)
        duck[a : a + k] = np.minimum(duck[a : a + k], shape[: len(duck[a : a + k])])
    t += beat

wet = reverb(keys + pads * 0.5 + fx * 0.2, seconds=2.4, damp=5500, seed=5)
mix = drums + (bass + keys + pads) * duck + fx + wet * 0.3
mix = np.tanh(mix * 1.4) / np.tanh(1.4)
fade = np.ones(N)
a, b = int((total - 2.2) * SR), int(total * SR)
fade[a:b] = np.linspace(1, 0, b - a) ** 2
fade[b:] = 0
write_wav(sys.argv[2], (mix * fade)[:, :b], -1.5)
