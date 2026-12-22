"""Create the five-style player with the original camera-readable model URL."""
import argparse
import base64
import json
from pathlib import Path
import re
import shutil
import zlib

import qrcode
from qrcode.image.pure import PyPNGImage
from qrcode.util import QRData, MODE_8BIT_BYTE

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", nargs="?", type=Path, default=root / "dist")
parser.add_argument("--model", type=Path, default=root / "model" / "qr-music.bin")
args = parser.parse_args()
output = args.output
assets = output / "assets"
assets.mkdir(parents=True, exist_ok=True)
address = "https://ikennedy.com/QRMusic"
payload = args.model.read_bytes()
if len(payload) != 1366 or payload[:4] != b"QRE1":
    parser.error("Expected a 1,366-byte QRE1 model.")
if zlib.crc32(payload[:-4]) != int.from_bytes(payload[-4:], "little"):
    parser.error("The QRE1 checksum does not match.")
packed = zlib.compress(payload, 9)
packed_size = f"{len(packed):,}"
fragment = "#t=" + base64.urlsafe_b64encode(packed).rstrip(b"=").decode("ascii")
link = address + fragment
qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=9, border=4)
qr.add_data(QRData(link.encode("ascii"), mode=MODE_8BIT_BYTE))
qr.make(fit=True)
qr.make_image(image_factory=PyPNGImage).save(str(assets / "qr.png"))

texture_engine = (root / "src" / "texture-engine.js").read_text().replace("const Music =", "const TextureMusic =", 1)
texture_engine = texture_engine.split('if (typeof module === "object"')[0]
mode_engine = texture_engine + "\n" + (root / "src" / "engine.js").read_text()
page = (root / "src" / "player.html").read_text()
social_title = "QR Music · c1t1zen"
social_description = (f"One QR carries a complete trained music model in {packed_size} compressed bytes. "
                      "Trained from Pure Data patch recordings across electronic music styles.")
social_image = address + "/social.png"
social_metadata = f'''<meta property="og:type" content="website">
<meta property="og:url" content="{address}/">
<meta property="og:title" content="{social_title}">
<meta property="og:description" content="{social_description}">
<meta property="og:image" content="{social_image}">
<meta property="og:image:width" content="1920">
<meta property="og:image:height" content="1008">
<meta property="og:image:alt" content="QR Music by c1t1zen. One QR holds a complete trained music model across electronic music styles in {packed_size} compressed bytes.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{social_title}">
<meta name="twitter:description" content="{social_description}">
<meta name="twitter:image" content="{social_image}">'''
values = {
    "ENGINE": mode_engine, "QRCODE": (root / "vendor" / "qrcode-generator.js").read_text(),
    "PLAYER": (root / "src" / "player.js").read_text(), "PACKED_SIZE": packed_size,
    "SOCIAL_METADATA": social_metadata,
    "LICENSE": (root / "vendor" / "qrcode-generator-LICENSE").read_text(),
    "PLAYER_ADDRESS": json.dumps(address), "PREVIEW_HASH": json.dumps(fragment),
}
page = re.sub(r"@@([A-Z_]+)@@", lambda match: values[match[1]], page)
(output / "index.html").write_text(page)
(assets / "qr-link.txt").write_text(link + "\n")
hero = root / "assets" / "hero.png"
preview = "assets/qr.png"
if hero.exists() and payload == (root / "model" / "qr-music.bin").read_bytes():
    if (assets / "hero.png").resolve() != hero.resolve():
        shutil.copyfile(hero, assets / "hero.png")
    preview = "assets/hero.png"
(output / "share.html").write_text(f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{social_title}</title>
{social_metadata}
<style>
  body {{ margin: 0; background: #161a18; color: #fff; font: 16px system-ui, sans-serif; }}
  main {{ max-width: 1200px; margin: 6vh auto; padding: 0 12px; }}
  img {{ display: block; width: 100%; height: auto; }}
  a {{ display: block; color: #ffe69c; }}
  a:focus-visible {{ outline: 3px solid #ffe69c; outline-offset: 4px; }}
  p {{ margin: 14px 0; }}
</style></head>
<body><main>
<a href="{link}"><img src="{preview}"
  alt="QR Music by c1t1zen. Tap the graphic to open the player with its complete trained model."></a>
<p><a href="{link}">Open QR Music</a></p>
</main></body></html>
''')
print(f"Five styles · model {len(packed)} compressed bytes · {len(payload)} unpacked · QR {qr.version}-M")
