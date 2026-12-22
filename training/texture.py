"""Extract coarse audio descriptors and train a tiny stochastic texture model."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import struct
import subprocess
import zlib

import numpy as np

RATE = 16000
FIELDS = ["level", "low", "body", "air", "frequency", "tonality", "grain",
          "width", "tail", "motion"]
N, HIDDEN, STYLES = len(FIELDS), 24, 3


def decode(path):
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-nostdin", "-i", str(path), "-t", "75",
         "-vn", "-ac", "2", "-ar", str(RATE), "-f", "f32le", "-"],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(pcm, dtype="<f4").reshape(-1, 2)


def descriptors(samples):
    window_len, hop, fft_size = 8192, 3200, 8192
    window = np.hanning(window_len)
    bins = np.fft.rfftfreq(fft_size, 1 / RATE)
    band = lambda lo, hi: (bins >= lo) & (bins < hi)
    valid_bins = band(50, 7600)
    bass_bins, body_bins, air_bins = band(50, 255), band(255, 1100), band(2800, 7600)
    partials = band(105, 2400)
    output, levels = [], []
    prior_spectrum = None
    for at in range(0, len(samples) - window_len + 1, hop):
        frame = samples[at:at + window_len]
        mono = frame.mean(axis=1)
        side = (frame[:, 0] - frame[:, 1]) * 0.5
        rms = float(np.sqrt(np.mean(frame ** 2)))
        level = 20 * np.log10(max(rms, 1e-7))
        a = np.fft.rfft(mono * window, n=fft_size)
        b = np.fft.rfft(side * window, n=fft_size)
        power = abs(a) ** 2 + abs(b) ** 2
        total = power[valid_bins].sum() + 1e-10
        norm = np.sqrt(power[valid_bins] / total)
        loudness_segments = np.sqrt(np.mean(frame.reshape(16, -1, 2) ** 2, axis=(1, 2)))
        peak = float(bins[partials][power[partials].argmax()])
        tonal_share = np.partition(power[valid_bins], -16)[-16:].sum() / total
        span = np.percentile(loudness_segments, [20, 90])
        flutter = (span[1] - span[0]) / (span[1] + 1e-6)
        carry = loudness_segments[-4:].mean() / (loudness_segments.max() + 1e-6)
        spectral_flux = 0 if prior_spectrum is None else np.linalg.norm(norm - prior_spectrum)
        prior_spectrum = norm
        levels.append(level)
        output.append([
            level, np.sqrt(power[bass_bins].sum() / total),
            np.sqrt(power[body_bins].sum() / total), np.sqrt(power[air_bins].sum() / total),
            np.log(peak / 105) / np.log(2400 / 105), tonal_share, flutter,
            np.sqrt(np.mean(side ** 2)) / max(rms, 1e-7), carry, np.clip(spectral_flux / 1.10, 0, 1),
        ])
    series = np.asarray(output, dtype=np.float32)
    if len(series) < 12 or np.percentile(levels, 90) < -62:
        raise ValueError("Reference is too short or nearly silent.")
    top = np.percentile(levels, 92)
    series[:, 0] = np.clip((series[:, 0] - top + 22) / 24, 0.01, 0.98)
    # Quiet spans can carry real structure; damp their unreliable pitch and stereo measurements.
    quiet = np.asarray(levels) < max(-64, top - 32)
    series[quiet, 1:] = np.median(series[~quiet, 1:], axis=0)
    kernel = np.array([1, 2, 3, 2, 1], dtype=np.float32) / 9
    padded = np.pad(series, ((2, 2), (0, 0)), mode="edge")
    filtered = sum(w * padded[i:i + len(series)] for i, w in enumerate(kernel))
    return filtered, np.asarray(levels)


def features_from_recording(path):
    features, _ = descriptors(decode(path))
    return features


def style_centers(scenes):
    # Fit three spectral clusters using low / air balance and tonal concentration.
    shape_fields = [1, 2, 3, 5]
    descriptors = np.concatenate(scenes, axis=0)[:, shape_fields]
    centers = np.asarray([descriptors[np.argmax(descriptors[:, 0])],
                          descriptors[np.argmax(descriptors[:, 3] - descriptors[:, 0] * 0.40)],
                          descriptors[np.argmax(descriptors[:, 2])]])
    scale = np.asarray([1.6, 1, 1.25, 1.25], dtype=np.float32)
    for _ in range(20):
        distance = (((descriptors[:, None] - centers[None]) * scale) ** 2).sum(axis=2)
        group = distance.argmin(axis=1)
        if np.any(np.bincount(group, minlength=STYLES) == 0):
            raise ValueError("Texture training needs recordings with three distinct spectral groups.")
        centers = np.array([descriptors[group == j].mean(axis=0) for j in range(STYLES)])
    dark = int(np.argmax(centers[:, 0]))
    other = [i for i in range(STYLES) if i != dark]
    resonant = max(other, key=lambda i: centers[i, 3])
    diffuse = next(i for i in other if i != resonant)
    centers = centers[[dark, resonant, diffuse]]
    return shape_fields, scale, centers


def examples(scenes, assignment):
    shape_fields, scale, centers = assignment
    inputs, targets, groups, stations = [], [], [], []
    for scene in scenes:
        previous, current, following = scene[:-2], scene[1:-1], scene[2:]
        # A one-second local spectral context reduces unstable mode switching.
        smoothed = np.stack([np.mean(scene[max(0, i - 3):i + 3], axis=0)
                             for i in range(1, len(scene) - 1)])
        distance = (((smoothed[:, None, shape_fields] - centers) * scale) ** 2).sum(axis=2)
        group = distance.argmin(axis=1)
        one_hot = np.eye(STYLES, dtype=np.float32)[group]
        inputs.append(np.concatenate((2 * current - 1, 4 * (current - previous), one_hot), axis=1))
        targets.append(following - current)
        groups.append(group)
        stations.append(current)
    return [np.concatenate(x, axis=0) for x in (inputs, targets, groups, stations)]


def train(train_set, validation):
    rng = np.random.default_rng(1267)
    grouping = style_centers(train_set)
    x, y, groups, stations = examples(train_set, grouping)
    vx, vy, _, _ = examples(validation, grouping)
    weights = [
        rng.normal(0, 0.23, (2 * N + STYLES, HIDDEN)).astype(np.float32),
        np.zeros(HIDDEN, np.float32),
        rng.normal(0, 0.06, (HIDDEN, N)).astype(np.float32),
        np.zeros(N, np.float32),
    ]
    first = [np.zeros_like(w) for w in weights]
    second = [np.zeros_like(w) for w in weights]

    def forward(v, w):
        hidden = np.tanh(v @ w[0] + w[1])
        return hidden, (hidden @ w[2] + w[3]) * 0.16

    best, best_loss, step = [w.copy() for w in weights], float("inf"), 0
    for epoch in range(132):
        for batch in np.array_split(rng.permutation(len(x)), max(1, len(x) // 96)):
            inp = x[batch]
            hidden, pred = forward(inp, weights)
            # Slightly jitter controls to improve free-running stability.
            inp = inp + rng.normal(0, 0.009, inp.shape).astype(np.float32)
            hidden, pred = forward(inp, weights)
            error = (pred - y[batch]) * (0.16 / len(batch))
            hidden_error = (error @ weights[2].T) * (1 - hidden ** 2)
            gradients = [inp.T @ hidden_error, hidden_error.sum(0),
                         hidden.T @ error, error.sum(0)]
            step += 1
            rate = 0.0025 if epoch < 78 else 0.0012
            for w, m, v, g in zip(weights, first, second, gradients):
                m += 0.1 * (g - m)
                v += 0.001 * (g ** 2 - v)
                w -= rate * (m / (1 - 0.9 ** step)) / (np.sqrt(v / (1 - 0.999 ** step)) + 1e-8)
        score = float(np.mean((forward(vx, weights)[1] - vy) ** 2))
        if score < best_loss:
            best_loss = score
            best = [w.copy() for w in weights]

    payload = bytearray(b"QRT1")
    quantized = []
    for matrix, bias in (best[:2], best[2:]):
        scale = np.float32(max(abs(matrix).max(), abs(bias).max()) / 127)
        payload.extend(struct.pack("<f", scale))
        for a in (matrix, bias):
            q = np.rint(a / scale).clip(-127, 127).astype(np.int8)
            payload.extend(q.tobytes())
            quantized.append(q.astype(np.float32) * scale)

    residuals = y - forward(x, quantized)[1]
    lower = np.tril_indices(N)
    learned_profiles = []
    for group in range(STYLES):
        values = stations[groups == group]
        anchor = np.median(values, axis=0)
        lower_bound, upper_bound = np.percentile(values, [9, 91], axis=0)
        cholesky = np.linalg.cholesky(np.cov(residuals[groups == group].T) + np.eye(N) * 1e-6)
        for summary in (anchor, lower_bound, upper_bound):
            payload.extend(np.rint(summary * 255).clip(0, 255).astype(np.uint8).tobytes())
        payload.extend(np.rint(cholesky[lower] * 850).clip(-127, 127).astype(np.int8).tobytes())
        learned_profiles.append(dict(zip(FIELDS, anchor.round(4).tolist())))
    payload.extend(struct.pack("<I", zlib.crc32(payload)))
    scores = {
        "train_frames": len(x), "holdout_frames": len(vx),
        "carry_previous_rmse": float(np.sqrt(np.mean(vy ** 2))),
        "float_model_rmse": float(np.sqrt(best_loss)),
        "int8_model_rmse": float(np.sqrt(np.mean((forward(vx, quantized)[1] - vy) ** 2))),
        "network_parameters": sum(w.size for w in best), "packed_bytes": len(payload),
        "profiles": learned_profiles,
    }
    return payload, scores


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("manifest", type=Path, help="JSON recording paths for train and holdout")
    args.add_argument("output", type=Path)
    values = args.parse_args()
    manifest = json.loads(values.manifest.read_text())
    training = [values.manifest.parent / path for path in manifest["train"]]
    holdout = [values.manifest.parent / path for path in manifest["holdout"]]
    if not training or not holdout:
        args.error("Supply recordings for both train and holdout.")
    if set(path.resolve() for path in training) & set(path.resolve() for path in holdout):
        args.error("Train and holdout recordings must be separate.")
    with ThreadPoolExecutor(max_workers=4) as executor:
        samples = list(executor.map(features_from_recording, training + holdout))
    payload, metrics = train(samples[:len(training)], samples[len(training):])
    values.output.parent.mkdir(parents=True, exist_ok=True)
    values.output.write_bytes(payload)
    report = {"fit": metrics, "train_clips": len(training), "holdout_clips": len(holdout)}
    values.output.with_suffix(".metrics.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))
