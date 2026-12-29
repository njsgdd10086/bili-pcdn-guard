"""Generate Bili PCDN Guard's local PNG icons (no external assets)."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter


S = 8  # supersampling
SIZE = 128
CANVAS = SIZE * S
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "icons"


def lerp(a: tuple[int, int, int], b: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def cubic(p0, p1, p2, p3, steps=36):
    points = []
    for i in range(steps + 1):
        t = i / steps
        u = 1 - t
        x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
        points.append((x, y))
    return points


def sc(points):
    return [(round(x * S), round(y * S)) for x, y in points]


def make_icon() -> Image.Image:
    # Deep navy vertical gradient.
    bg = Image.new("RGB", (CANVAS, CANVAS), "#081525")
    bg_px = bg.load()
    top = (7, 17, 31)
    bottom = (11, 42, 58)
    for y in range(CANVAS):
        color = lerp(top, bottom, y / (CANVAS - 1))
        for x in range(CANVAS):
            bg_px[x, y] = color

    # Soft teal light in the upper-right corner.
    glow = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse(sc([(68, -34), (158, 54)]), fill=(45, 212, 191, 76))
    glow = glow.filter(ImageFilter.GaussianBlur(13 * S))
    bg = Image.alpha_composite(bg.convert("RGBA"), glow)

    # Rounded-square app mask.
    app_mask = Image.new("L", (CANVAS, CANVAS), 0)
    ImageDraw.Draw(app_mask).rounded_rectangle((0, 0, CANVAS - 1, CANVAS - 1), radius=26 * S, fill=255)
    app = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    app.paste(bg, (0, 0), app_mask)

    # Shield silhouette: smooth cubic sides, top notch, pointed bottom.
    shield = []
    shield += [(64, 22)]
    shield += cubic((64, 22), (79, 25), (92, 29), (104, 34))
    shield += cubic((104, 34), (104, 58), (102, 82), (92, 96))
    shield += cubic((92, 96), (84, 105), (74, 110), (64, 115))
    shield += cubic((64, 115), (54, 110), (44, 105), (36, 96))
    shield += cubic((36, 96), (26, 82), (24, 58), (24, 34))
    shield += cubic((24, 34), (36, 29), (49, 25), (64, 22))

    shield_mask = Image.new("L", (CANVAS, CANVAS), 0)
    ImageDraw.Draw(shield_mask).polygon(sc(shield), fill=255)

    shield_grad = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    sp = shield_grad.load()
    for y in range(21 * S, 116 * S):
        t = (y - 21 * S) / (95 * S)
        color = lerp((139, 245, 230), (20, 184, 166), t)
        for x in range(24 * S, 105 * S):
            sp[x, y] = (*color, 255)
    app = Image.alpha_composite(app, Image.composite(shield_grad, Image.new("RGBA", (CANVAS, CANVAS)), shield_mask))

    draw = ImageDraw.Draw(app)
    # Thin highlight rim around the shield.
    draw.line(sc(shield + [shield[0]]), fill=(184, 255, 244, 210), width=round(2.2 * S), joint="curve")

    # Play glyph with a bit of a dark drop shadow.
    play = [(52, 40), (52, 87), (90, 63.5)]
    shift = [(x + 1.4, y + 2.2) for x, y in play]
    draw.polygon(sc(shift), fill=(5, 59, 68, 110))
    draw.polygon(sc(play), fill=(247, 255, 253, 255))
    draw.line(sc(play + [play[0]]), fill=(247, 255, 253, 255), width=round(2.6 * S), joint="curve")

    # Small amber status spark (top-right), hinting at the guard/alert theme.
    cx, cy = 99, 31
    star = [
        (cx, cy - 8), (cx + 2.4, cy - 2.4), (cx + 8, cy),
        (cx + 2.4, cy + 2.4), (cx, cy + 8), (cx - 2.4, cy + 2.4),
        (cx - 8, cy), (cx - 2.4, cy - 2.4),
    ]
    draw.polygon(sc(star), fill=(253, 224, 128, 255))

    return app.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    master = make_icon()
    master.save(OUT / "icon128.png")
    for size in (48, 32, 16):
        master.resize((size, size), Image.Resampling.LANCZOS).save(OUT / f"icon{size}.png")
    # A separate copy for README screenshots is not generated here.
    print(f"Wrote icons to {OUT}")


if __name__ == "__main__":
    main()
