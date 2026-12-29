"""Synth primitives (numpy only, no samples)."""

import json
import os
import sys
import wave

import numpy as np

SR = 48000
rng = np.random.default_rng(7)


# ---------------------------------------------------------------- primitives


def midi(n):
    return 440.0 * 2 ** ((n - 69) / 12)


def saw(freq, n, phase0=0.0):
    """Band-limited sawtooth (polyBLEP)."""
    dt = freq / SR
    ph = (phase0 + np.arange(n) * dt) % 1.0
    y = 2 * ph - 1
    m = ph < dt
    x = ph[m] / dt
    y[m] -= x + x - x * x - 1
    m = ph > 1 - dt
    x = (ph[m] - 1) / dt
    y[m] -= x * x + x + x + 1
    return y


def env(n, pts):
    t = np.arange(n) / SR
    return np.interp(t, [p[0] for p in pts], [p[1] for p in pts])


def expdec(n, tau):
    return np.exp(-np.arange(n) / SR / tau)


def _mag(f, lo=None, hi=None, order=2):
    h = np.ones_like(f)
    if hi is not None:
        h /= np.sqrt(1 + (f / hi) ** (2 * order))
    if lo is not None:
        with np.errstate(divide="ignore"):
            h /= np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** (2 * order))
    return h


def filt(x, lo=None, hi=None, order=2):
    """Zero-phase Butterworth-magnitude filter via FFT."""
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.fft.irfft(X * _mag(f, lo, hi, order), len(x))


def tv_lowpass(x, cutoff, order=2, nfft=4096, hop=1024):
    """Time-varying lowpass: STFT, a mask per frame, overlap-add. cutoff(t_seconds) -> Hz."""
    win = np.hanning(nfft + 1)[:-1]
    pad = np.concatenate([np.zeros(nfft), x, np.zeros(nfft)])
    out = np.zeros_like(pad)
    f = np.fft.rfftfreq(nfft, 1 / SR)
    for s in range(0, len(pad) - nfft, hop):
        t = (s + nfft / 2 - nfft) / SR
        seg = np.fft.rfft(pad[s : s + nfft] * win)
        out[s : s + nfft] += np.fft.irfft(seg * _mag(f, hi=max(40.0, cutoff(t)), order=order), nfft)
    return out[nfft : nfft + len(x)] / (win.sum() / hop)


def place(bus, y, t, gain=1.0, pan=0.0):
    """Add mono y into stereo bus at time t (s), constant-power pan in [-1, 1]."""
    i = int(round(t * SR))
    if i >= bus.shape[1] or i + len(y) <= 0:
        return
    if i < 0:
        y = y[-i:]
        i = 0
    y = y[: bus.shape[1] - i]
    a = (pan + 1) * np.pi / 4
    bus[0, i : i + len(y)] += y * gain * np.cos(a)
    bus[1, i : i + len(y)] += y * gain * np.sin(a)


def reverb(x, seconds=2.4, damp=5000, seed=3):
    """Stereo FFT-convolution reverb with a decaying-noise impulse response."""
    r = np.random.default_rng(seed)
    n = int(seconds * SR)
    t = np.arange(n) / SR
    decay = np.exp(-6.9 * t / seconds)
    ir = np.stack([filt(r.standard_normal(n), lo=180, hi=damp) * decay for _ in range(2)])
    ir[:, : int(0.012 * SR)] *= np.linspace(0, 1, int(0.012 * SR))
    ir /= np.sqrt((ir**2).sum(axis=1, keepdims=True))
    m = 1 << int(np.ceil(np.log2(x.shape[1] + n)))
    out = np.empty_like(x)
    for c in range(2):
        out[c] = np.fft.irfft(np.fft.rfft(x[c], m) * np.fft.rfft(ir[c], m), m)[: x.shape[1]]
    return out


def write_wav(path, x, peak_db=-1.0):
    if x.ndim == 1:
        x = np.stack([x, x])
    peak = np.abs(x).max()
    if peak > 0:
        x = x / peak * 10 ** (peak_db / 20)
    data = (np.clip(x.T, -1, 1) * 32767).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())


# ---------------------------------------------------------------- voices


def kick(dur=0.5, f0=48, punch=120, tau=0.26):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = f0 + punch * np.exp(-t / 0.028)
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / tau)
    click = filt(rng.standard_normal(n), lo=1500) * np.exp(-t / 0.0025) * 0.25
    return np.tanh(1.6 * (y + click)) / np.tanh(1.6)


def clap(dur=0.35):
    n = int(dur * SR)
    t = np.arange(n) / SR
    burst = sum(np.exp(-np.maximum(t - d, 0) / 0.006) * (t >= d) for d in (0, 0.011, 0.022))
    body = np.exp(-t / 0.11)
    return filt(rng.standard_normal(n), lo=900, hi=4200) * (0.6 * burst + 0.5 * body)


def hat(dur=0.08, tau=0.022):
    n = int(dur * SR)
    return filt(rng.standard_normal(n), lo=7000, hi=15000) * expdec(n, tau)


def pad_note(freq, dur, attack=0.5, release=1.2):
    n = int((dur + release) * SR)
    y = sum(saw(freq * 2 ** (c / 1200), n, rng.random()) for c in (-7, 0, 7)) / 3
    return y * env(n, [(0, 0), (attack, 1), (dur, 0.85), (dur + release, 0)])


def bass_note(freq, dur=0.22):
    n = int((dur + 0.05) * SR)
    y = np.sin(2 * np.pi * freq * np.arange(n) / SR) + 0.35 * filt(saw(freq, n), hi=600)
    return y * env(n, [(0, 0), (0.004, 1), (dur * 0.6, 0.7), (dur + 0.05, 0)])


def pluck(freq, cutoff, dur=0.32):
    n = int(dur * SR)
    y = 0.7 * saw(freq, n) + 0.3 * saw(freq * 2.0005, n)
    y = filt(y, lo=120, hi=cutoff)
    return y * env(n, [(0, 0), (0.002, 1), (dur, 0)]) * expdec(n, 0.12)


def bell(freq, dur=2.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    parts = [(1, 1.0, 1.2), (2.0, 0.35, 0.7), (2.76, 0.22, 0.5), (5.4, 0.08, 0.25)]
    return sum(a * np.sin(2 * np.pi * freq * k * t) * np.exp(-t / d) for k, a, d in parts) * env(n, [(0, 0), (0.003, 1), (dur, 1)])


def noise_sweep(dur, f_from, f_to, shape, width=1.6):
    """Band of noise whose centre moves f_from -> f_to; shape(u) is the amplitude curve."""
    n = int(dur * SR)
    x = rng.standard_normal(n)
    u = np.arange(n) / n
    centre = lambda t: f_from * (f_to / f_from) ** min(1, max(0, t / dur))  # noqa: E731
    lp = tv_lowpass(x, lambda t: centre(t) * width, order=3, nfft=2048, hop=256)
    hp = lp - tv_lowpass(x, lambda t: centre(t) / width, order=3, nfft=2048, hop=256)
    return hp * shape(u)


# ---------------------------------------------------------------- harmony

# D minor, moving to its relative major at the very end.
CHORDS = {
    "Dm9": [50, 57, 60, 64, 65],  # D3 A3 C4 E4 F4
    "Bbmaj9": [46, 53, 57, 60, 62],  # Bb2 F3 A3 C4 D4
    "Fmaj9": [53, 57, 60, 64, 67],  # F3 A3 C4 E4 G4
    "Cadd9": [48, 55, 62, 64, 67],  # C3 G3 D4 E4 G4
}
PROG = ["Dm9", "Bbmaj9", "Fmaj9", "Cadd9"]
ROOT = {"Dm9": 38, "Bbmaj9": 34, "Fmaj9": 41, "Cadd9": 36}  # bass, octave 2


# ---------------------------------------------------------------- score


