# QR Music

[![Play QR Music](https://img.shields.io/badge/Play-Live_player-35443e)](https://ikennedy.com/QRMusic/)
[![Packed model size](https://img.shields.io/badge/QR_model-1%2C336_bytes-d9ef6c)](model/qr-music.bin)
[![Music styles](https://img.shields.io/badge/Sound_styles-6-f2e7c4)](#sound-styles)

[![QR Music by c1t1zen. Scan the QR to open the player with the complete trained music model.](assets/hero.png)](https://ikennedy.com/QRMusic/)

Scan the QR with your phone camera or open the live player. Your browser reads the **1,336-byte compressed model** carried in the QR link and synthesizes a fresh stereo track. Choose a style, set a length and seed, then play, scrub, or save the take as a WAV.

[**Play at ikennedy.com**](https://ikennedy.com/QRMusic/) · [**Animated explainer**](https://ikennedy.com/QRMusic/Explainer/) · [**Full-size QR**](assets/qr.png) · [**Exact QR link**](assets/qr-link.txt)

![The Breakcore player with the 16-step drum, bass, melody and FX roll beside the model QR.](assets/player-preview.jpg)

## Sound styles

| Style | Sound | While it plays |
| --- | --- | --- |
| **Breakcore** | Chopped drums, sub bass, and rotating lead phrases | 16-step piano roll |
| **Ambient** | Beatless chord changes, soft Rhodes-like swells, and long stereo reverb | Wavy controls for tone, keys, air, and space |
| **Chiptune** | Pulse leads, bright arpeggios, and chip bass | 16-step piano roll |
| **Deep Dub** | Sub bass, offbeat chords, and long echoes | 16-step piano roll |
| **Bytebeat** | Bitwise melodies, short digital FX, and a bass and drum section | 16-step piano roll |
| **Texture** | Evolving drone, grains, and resonances | Wavy controls for tone, grain, air, and decay |

The page opens on **Breakcore · 69 seconds · seed 42**. The rhythmic styles display the same generated events used to make the WAV. Drum hits fill dark gray step cells, bass is green, melody is rust, and FX is purple. The playhead follows audio playback and seeks.

The **VOL** column has separate knobs for Drums, Bass, Melody, and FX. Drag a knob vertically or focus it and use the arrow keys. Ambient and Texture each have one volume knob beside the waveform legend. The FX track starts from the quieter mix.

**Save WAV** renders the current knob levels into the audio. Its RIFF INFO metadata includes the style and seed in the title, the knob percentages in the comment, and the copyright credit **c1t1zen - ikennedy.com/QRMusic**.

The **length** control accepts integer values from **18 to 75 seconds**. The WAV includes a **2.4-second effects tail**, or **8 seconds for Ambient**. The **seed** accepts integers from **1 to 4,294,967,295**. Keep the same model, style, length, and seed to recreate an arrangement. **New take** advances the seed.

## What the QR contains

The QR encodes the player URL and the full model after the **#t=** fragment. The browser decodes Base64URL, inflates the zlib stream, and checks the model checksum. The fragment stays in the browser during navigation. Playback, event generation, and WAV export then run locally.

| Model component | Storage |
| --- | --- |
| **QRE1 wrapper** | Model tag, texture model length, and CRC32 checksum |
| **QRT1 texture model** | 826 signed 8-bit neural parameters, two quantization scales, learned descriptor ranges, and correlated variation for three texture groups |
| **Rhythm profiles** | Seven compact profile slots with tempo, low/mid/high accent probabilities for 16 steps, hit density, and timbre summaries |
| **Total** | **1,366 bytes** before compression and **1,336 bytes** after compression |

Recordings from Pure Data patches across electronic styles were measured for level, spectral balance, pitch, tonality, grain, stereo width, decay, and motion. A small network learned to predict the next change in those descriptors. The rhythmic styles combine the learned tempo and accents with seeded composition rules for drums, bass, melody, and FX. The packaged data contains the learned weights and measurements. The synthesizers and composition logic are in the player source.

Ambient uses the existing texture model's slowly changing descriptors to color a beatless electric piano and pad arrangement. The keys use a 1.8–3.1-second attack and a 5.2-second release. The pads swell more slowly, and both feed a damped stereo reverb. The binary keeps the original profile layout, so existing printed QR codes open all six styles.

## Run locally

The checked-in player is self-contained. With Python 3 installed, run this from the repository root.

~~~sh
python3 -m http.server 8000
~~~

- [Player](http://localhost:8000/)
- [Animated explainer](http://localhost:8000/Explainer/)
- [Full-size share card](http://localhost:8000/share.html)

Open the player in a current browser with the Decompression Streams API. It loads the supplied model when opened without a fragment. The page draws its QR for the canonical production URL. No package installation, API key, or server-side synthesis is needed to play.

## Build and explore

To rebuild the player, QR PNG, and share page from source, use the pinned Python build dependencies.

~~~sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-build.txt
python tools/build.py
python -m http.server 8000 --directory dist
~~~

The build reads [the checked-in model](model/qr-music.bin) and writes the self-contained player to **dist/index.html**. To experiment with the synth away from the browser, use Node.js.

~~~sh
node tools/render-demo.js breakcore.wav Breakcore 69 42
~~~

The hero artwork can also be regenerated from that WAV with Pillow and NumPy installed.

~~~sh
python tools/build_hero.py breakcore.wav
~~~

[Training notes](training/README.md) cover the recording manifests, feature extraction, model fitting, and how to package a model trained on your own recordings.

## Project files

| Path | Contents |
| --- | --- |
| [index.html](index.html) | Ready-to-host player with model, UI, synths, and QR generator bundled |
| [src/](src/) | Player template, playback and sequencer logic, rhythmic synth, and texture engine |
| [model/](model/) | The complete QRE1 model used by the live player and QR |
| [training/](training/) | Feature extraction, texture model training, and rhythmic profile packaging |
| [tools/](tools/) | Build script, Node WAV renderer, and hero artwork generator |
| [assets/](assets/) | QR banner, full-size QR, model-bearing URL, and player screenshot |
| [Explainer/](Explainer/) | Animated explanation in HTML and standalone SVG |
| [vendor/](vendor/) | The bundled QR generator and its license |

## Credits

QR Music is by **c1t1zen**. The repository includes the trained model and the tools used to produce its format. Source recordings are kept outside the repository.

The bundled QR Code Generator by Kazuhiko Arase is distributed under its [MIT license](vendor/qrcode-generator-LICENSE). A project-wide license has yet to be specified.
