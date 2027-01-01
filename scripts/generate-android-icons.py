#!/usr/bin/env python3
"""Generate all Android launcher icons, adaptive icon layers, and splash screens
directly from the existing Swar Type logo/favicon (public/assets/swartype-logo.jpg)."""

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC_LOGO = ROOT / "public" / "assets" / "swartype-logo.jpg"
RES = ROOT / "android" / "app" / "src" / "main" / "res"

BG_WHITE = (255, 255, 255, 255)
BG_IVORY = (246, 244, 238, 255)  # #F6F4EE warm ivory matching Swar Type UI

def load_square_logo() -> Image.Image:
    img = Image.open(SRC_LOGO).convert("RGBA")
    w, h = img.size
    side = max(w, h)
    canvas = Image.new("RGBA", (side, side), BG_WHITE)
    canvas.paste(img, ((side - w) // 2, (side - h) // 2), img)
    return canvas

def render_icon(logo: Image.Image, size: int, scale: float = 0.86, bg=BG_WHITE, round_mask=False) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), bg)
    inner = max(1, int(round(size * scale)))
    resized = logo.resize((inner, inner), Image.Resampling.LANCZOS)
    canvas.paste(resized, ((size - inner) // 2, (size - inner) // 2), resized)
    if round_mask:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
        out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        out.paste(canvas, (0, 0), mask)
        return out
    return canvas

def render_splash(logo: Image.Image, width: int, height: int) -> Image.Image:
    canvas = Image.new("RGBA", (width, height), BG_IVORY)
    # Trim pure-white border around the logo slightly by compositing neatly on a soft rounded white tile
    tile_size = int(min(width, height) * 0.28)
    tile = Image.new("RGBA", (tile_size, tile_size), (0, 0, 0, 0))
    radius = int(tile_size * 0.24)
    ImageDraw.Draw(tile).rounded_rectangle((0, 0, tile_size - 1, tile_size - 1), radius=radius, fill=BG_WHITE)
    inner = int(tile_size * 0.84)
    resized = logo.resize((inner, inner), Image.Resampling.LANCZOS)
    tile.paste(resized, ((tile_size - inner) // 2, (tile_size - inner) // 2), resized)
    canvas.paste(tile, ((width - tile_size) // 2, (height - tile_size) // 2), tile)
    return canvas.convert("RGB")

def main():
    if not SRC_LOGO.exists():
        raise FileNotFoundError(f"Logo not found: {SRC_LOGO}")
    logo = load_square_logo()

    # Standard + round launcher icons
    mipmap_sizes = {
        "mipmap-mdpi": 48,
        "mipmap-hdpi": 72,
        "mipmap-xhdpi": 96,
        "mipmap-xxhdpi": 144,
        "mipmap-xxxhdpi": 192,
    }
    fg_sizes = {
        "mipmap-mdpi": 108,
        "mipmap-hdpi": 162,
        "mipmap-xhdpi": 216,
        "mipmap-xxhdpi": 324,
        "mipmap-xxxhdpi": 432,
    }

    for folder, size in mipmap_sizes.items():
        d = RES / folder
        d.mkdir(parents=True, exist_ok=True)
        render_icon(logo, size, scale=0.88, bg=BG_WHITE, round_mask=False).save(d / "ic_launcher.png")
        render_icon(logo, size, scale=0.86, bg=BG_WHITE, round_mask=True).save(d / "ic_launcher_round.png")

    # Adaptive icon foreground (safe-zone padded inside 108dp canvas)
    for folder, size in fg_sizes.items():
        d = RES / folder
        d.mkdir(parents=True, exist_ok=True)
        render_icon(logo, size, scale=0.64, bg=BG_WHITE, round_mask=False).save(d / "ic_launcher_foreground.png")

    # Pure white adaptive background color resource
    values_dir = RES / "values"
    values_dir.mkdir(parents=True, exist_ok=True)
    bg_xml = values_dir / "ic_launcher_background.xml"
    bg_xml.write_text('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#FFFFFF</color>\n</resources>\n')

    # Splash screens across Capacitor's drawable buckets
    splashes = {
        "drawable/splash.png": (480, 320),
        "drawable-port-mdpi/splash.png": (320, 480),
        "drawable-port-hdpi/splash.png": (480, 800),
        "drawable-port-xhdpi/splash.png": (720, 1280),
        "drawable-port-xxhdpi/splash.png": (960, 1600),
        "drawable-port-xxxhdpi/splash.png": (1280, 1920),
        "drawable-land-mdpi/splash.png": (480, 320),
        "drawable-land-hdpi/splash.png": (800, 480),
        "drawable-land-xhdpi/splash.png": (1280, 720),
        "drawable-land-xxhdpi/splash.png": (1600, 960),
        "drawable-land-xxxhdpi/splash.png": (1920, 1280),
    }
    for rel, (w, h) in splashes.items():
        out = RES / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        render_splash(logo, w, h).save(out, format="PNG")

    print(f"Generated Android launcher icons, adaptive layers, and splash screens from {SRC_LOGO.name}")

if __name__ == "__main__":
    main()
