"""Draw a social card around the exact, scan-tested release QR."""
from pathlib import Path
import argparse
import wave
import zlib

import numpy as np
from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("demo", type=Path, help="44.1 kHz stereo WAV from render-demo.js")
parser.add_argument("--output", type=Path, default=root / "assets" / "hero.png")
parser.add_argument("--fonts", type=Path, default=Path("/System/Library/Fonts"))
args = parser.parse_args()
w, h = 1920, 1008
background = (18, 24, 22)
paper = (244, 242, 226)
ink = (17, 24, 21)
acid = (227, 250, 117)
pale = (194, 203, 187)
muted = (144, 163, 148)
lines = (36, 51, 43)
image = Image.new("RGB", (w, h), background)
draw = ImageDraw.Draw(image)
fonts = args.fonts
headline = fonts / "Supplemental" / "DIN Condensed Bold.ttf"
if not headline.exists():
    headline = fonts / "DIN Condensed Bold.ttf"
body = fonts / "Supplemental" / "Arial.ttf"
bold = fonts / "Supplemental" / "Arial Bold.ttf"
mono = fonts / "Menlo.ttc"


def font(face, size):
    try:
        return ImageFont.truetype(str(face), size)
    except OSError:
        return ImageFont.load_default(size=size)


def write(location, message, face, size, color, anchor="lt"):
    draw.text(location, message, font=font(face, size), fill=color, anchor=anchor)


def fitted(place, message, face, width, max_size, color):
    size = max_size
    while draw.textlength(message, font=font(face, size)) > width:
        size -= 1
    write(place, message, face, size, color)


# Clean technical grid and diagram. QR is supplied by the encoder, pixel for pixel.
for x in range(100, w, 32):
    for y in range(600, 978, 32):
        draw.point((x, y), fill=(54, 76, 60))
draw.rectangle((99, 88, 274, 141), fill=acid)
write((117, 103), "c1t1zen", mono, 25, ink)

fitted((88, 222), "QR MUSIC", headline, 907, 247, paper)
draw.line((100, 454, 998, 454), fill=(58, 78, 64), width=2)
write((101, 490), "A complete trained music", bold, 53, paper)
write((101, 553), "model inside one QR code.", bold, 53, paper)
write((102, 632), "Trained from Pure Data patches across electronic styles.", body, 29, pale)

with wave.open(str(args.demo)) as stream:
    if (stream.getframerate(), stream.getnchannels(), stream.getsampwidth()) != (44100, 2, 2):
        raise ValueError("Expected 44.1 kHz stereo 16-bit PCM.")
    stream.setpos(44100 * 3)
    wav = np.frombuffer(stream.readframes(44100 * 7), dtype="<i2").reshape(-1, 2)
amplitude = np.max(np.abs(wav.astype(np.int32)), axis=1)
bands = [float(np.percentile(chunk, 96)) for chunk in np.array_split(amplitude, 292)]
peak = max(bands)
for i, band in enumerate(bands):
    x = 102 + i * 3
    height = int(5 + (band / peak) ** 0.69 * 108)
    color = acid if i < 184 else (135, 200, 173)
    draw.line((x, 780 - height // 2, x, 780 + height // 2), fill=color, width=2)
draw.line((102, 863, 998, 863), fill=(58, 78, 64), width=2)

packed_size = len(zlib.compress((root / "model" / "qr-music.bin").read_bytes(), 9))
write((102, 884), f"{packed_size:,} COMPRESSED BYTES  /  6 SOUND STYLES", mono, 23, acid)
write((102, 935), "BREAKCORE · AMBIENT · CHIPTUNE · DEEP DUB · BYTEBEAT · TEXTURE", mono, 17, muted)

panel = (1057, 88, 1822, 939)
draw.rectangle(panel, fill=paper)
qr_image = Image.open(root / "assets" / "qr.png").convert("RGB")
assert qr_image.width == qr_image.height and qr_image.width % 9 == 0
modules = qr_image.width // 9
size = modules * 4
qr_image = qr_image.resize((size, size), Image.Resampling.NEAREST)
q_left = (panel[0] + panel[2] - size) // 2
q_top = 137
image.paste(qr_image, (q_left, q_top))
draw.line((1109, 849, 1770, 849), fill=(171, 177, 158), width=2)
write(((panel[0] + panel[2]) // 2, 864), "SCAN TO PLAY", mono, 22, ink, anchor="mt")
write(((panel[0] + panel[2]) // 2, 901), "ikennedy.com/QRMusic", body, 22, ink, anchor="mt")

image.save(args.output, optimize=True)
print("Created", image.size, "with", modules, "QR modules per side including quiet zone.")
