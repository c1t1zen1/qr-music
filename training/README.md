# Train a QR Music model

The released model can be played and rebuilt without training. To fit a different model, use recordings you have permission to analyze and keep those recordings outside the repository.

## Prepare recordings

Install **FFmpeg**, then install NumPy and the build requirements in a Python virtual environment.

~~~sh
python -m pip install numpy -r requirements-build.txt
~~~

Manifest paths may be absolute or relative to their manifest. FFmpeg reads the recording, takes up to 75 seconds of stereo audio, and resamples to 16 kHz. Use varied clips with several seconds of audible sound. Keep texture training and holdout clips separate.

**texture-manifest.json**

~~~json
{
  "train": ["recordings/low.wav", "recordings/resonant.wav", "recordings/diffuse.wav"],
  "holdout": ["recordings/held-out.wav"]
}
~~~

**rhythm-manifest.json**

~~~json
{
  "Glitch": ["recordings/glitch.wav"],
  "Breakcore": ["recordings/breakcore.wav"],
  "Chiptune": ["recordings/chiptune.wav"],
  "Bytebeat": ["recordings/bytebeat.wav"],
  "Deep Dub": ["recordings/deep-dub.wav"],
  "FM Tones": ["recordings/fm.wav"],
  "Modem Collage": ["recordings/modem.wav"]
}
~~~

All seven named slots preserve the original binary layout. The player uses four of those slots along with the separate Texture model.

## Fit, pack, and build

~~~sh
python training/texture.py texture-manifest.json dist/texture.bin
python training/profiles.py rhythm-manifest.json dist/texture.bin dist/model.bin
python tools/build.py dist/custom --model dist/model.bin
~~~

- **Texture** uses ten features measured every 0.2 seconds. A 23 → 24 → 10 network takes current features, their recent changes, and a texture group and predicts the next change. The best checkpoint is selected on holdout recordings and quantized to signed 8-bit weights. The output also includes descriptor ranges and a residual covariance factor for each group.
- **Rhythmic profiles** estimate tempo from band-energy onsets, align the recordings to a beat phase, and pool each band's onsets into a sixteen-step measure. The packed profile combines tempo with 4-bit accents, density, timbre, and variation summaries.
- **Packaging** combines the texture network and rhythm profiles into QRE1 with a CRC32 checksum. The builder compresses the model, adds it to the URL fragment, and generates the player and QR.

Training emits aggregate metrics alongside each model. The repository ships the already-trained release model. Recreating the exact fitted weights requires the original recordings and matching training inputs. Your recordings produce a new model.
