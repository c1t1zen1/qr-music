"""Measure 16-step rhythm profiles and package them with a trained texture model."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import json
import struct
import zlib

import numpy as np

from texture import decode, descriptors

# Keep these slots in QRE1 order for compatibility with existing readers.
BANK = [
    ("Glitch", (94, 159)),
    ("Breakcore", (152, 219)),
    ("Chiptune", (122, 186)),
    ("Bytebeat", (106, 191)),
    ("Deep Dub", (69, 119)),
    ("FM Tones", (92, 154)),
    ("Modem Collage", (85, 144)),
]
SR = 16000
HOP = 160
WINDOW = 768
FFT = 1024
BANDS = [(42, 254), (254, 2110), (2110, 7570)]


def analyze(samples, tempo_span):
    features, _ = descriptors(samples)
    mid = samples.mean(axis=1)
    view = np.lib.stride_tricks.sliding_window_view(mid, WINDOW)[::HOP]
    spectrum = np.abs(np.fft.rfft(view * np.hanning(WINDOW), n=FFT, axis=1)) ** 2
    hz = np.fft.rfftfreq(FFT, 1 / SR)
    energy = np.stack([spectrum[:, (hz >= lo) & (hz < hi)].sum(axis=1) for lo, hi in BANDS], axis=1)
    floor = np.percentile(energy, 72, axis=0) * 0.025 + 0.0001
    rising = np.maximum(0, np.diff(np.log1p(energy / floor), axis=0, prepend=np.zeros((1, 3))))
    rising = np.clip(rising / (np.percentile(rising, 94, axis=0) + 0.019), 0, 1.5)
    pulse = (rising @ np.array([0.46, 0.36, 0.18]))
    pulse -= pulse.mean()
    denom = np.dot(pulse, pulse) + 1e-8
    lags = np.arange(23, 183)
    acf = np.array([np.dot(pulse[lag:], pulse[:-lag]) / denom for lag in lags])
    choices = np.arange(*tempo_span)
    periods = 6000 / choices
    def correlation(period):
        return np.interp(period, lags, acf, left=0, right=0)
    score = correlation(periods) + 0.53 * correlation(periods * 2) + 0.32 * correlation(periods / 2)
    bpm = int(choices[score.argmax()])
    confidence = float(score.max())

    # Align to the loudest low-frequency beat phase before pooling each
    # band into a sixteenth-note accent probability for the style.
    beat = 6000 / bpm
    sixteenth = beat / 4
    times = np.arange(len(pulse))
    positions = np.arange(0, 4 * beat, 1)
    phase = max(positions, key=lambda p: (
        rising[np.abs((times - p + beat / 2) % beat - beat / 2) < 3, 0].mean()
        + 0.15 * rising[np.abs((times - p + 2 * beat) % (4 * beat) - 2 * beat) < 4, 0].mean()
    ))
    slots = np.rint((times - phase) / sixteenth).astype(int)
    near = np.abs(times - phase - slots * sixteenth) < 0.26 * sixteenth
    grid = np.column_stack([np.mean(rising[near & (slots % 16 == step)], axis=0) for step in range(16)])
    compressed = np.clip(grid / (0.14 + np.max(grid, axis=1, keepdims=True)), 0, 1)
    densities = np.clip(np.mean(rising > 0.54, axis=0) * 6, 0, 1)
    profile = np.median(features, axis=0)
    changes = np.percentile(features, 90, axis=0) - np.percentile(features, 10, axis=0)
    return bpm, confidence, compressed, densities, profile, changes, len(mid) / SR


def go(manifest_path, texture_model, output):
    manifest = json.loads(manifest_path.read_text())
    texture = texture_model.read_bytes()
    if len(texture) != 1097 or texture[:4] != b"QRT1":
        raise ValueError("Supply a QRT1 texture model from texture.py.")
    if zlib.crc32(texture[:-4]) != struct.unpack("<I", texture[-4:])[0]:
        raise ValueError("Texture model checksum failed.")
    data = bytearray(b"QRE1" + struct.pack("<H", len(texture)) + texture)
    report = []
    with ThreadPoolExecutor(max_workers=4) as executor:
        for name, span in BANK:
            files = [manifest_path.parent / path for path in manifest[name]]
            if not files:
                raise ValueError(f"Supply at least one recording for {name}.")
            clips = executor.map(decode, files)
            rows = list(executor.map(analyze, clips, [span] * len(files)))
            grid = np.mean([row[2] for row in rows], axis=0)
            densities = np.median([row[3] for row in rows], axis=0)
            texture_profile = np.median([row[4] for row in rows], axis=0)
            variation = np.median([row[5] for row in rows], axis=0)
            bpm = int(np.rint(np.average([row[0] for row in rows], weights=[0.2 + row[1] for row in rows])))
            values = np.concatenate((grid.flatten(), densities, texture_profile, variation, [0]))
            bins = np.rint(15 * np.clip(values, 0, 1)).astype(np.uint8)
            data.append(bpm)
            data.extend((bins[::2] << 4 | bins[1::2]).tobytes())
            report.append({"style": name, "bpm": bpm, "clips": len(files)})
    data.extend(struct.pack("<I", zlib.crc32(data)))
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(data)
    output.with_suffix(".profiles.json").write_text(json.dumps(report, indent=2) + "\n")
    print("Payload", len(data), "bytes · deflated", len(zlib.compress(data, 9)), "bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="JSON recording paths keyed by style")
    parser.add_argument("texture_model", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    go(args.manifest, args.texture_model, args.output)
