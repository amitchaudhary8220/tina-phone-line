# Run: python3 scripts/make-icons.py assets   (needs Pillow)
"""Tina's app icon: a deep-night background, a glowing indigo->violet orb, white sound-wave bars (a voice agent)."""
import math, sys
from PIL import Image, ImageDraw, ImageFilter
OUT = sys.argv[1]
S = 1024

def gradient(size, top, bottom):
    g = Image.new("RGB", (size, size))
    d = ImageDraw.Draw(g)
    for y in range(size):
        t = y / (size - 1)
        d.line([(0, y), (size, y)], fill=tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return g

def orb(size, radius):
    """indigo -> violet, lit from the top left, on a transparent canvas"""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    c = size / 2
    px = img.load()
    for y in range(size):
        for x in range(size):
            dx, dy = x - c, y - c
            r = math.hypot(dx, dy)
            if r <= radius:
                t = min(1, max(0, (dx + dy) / (2 * radius) * 0.9 + 0.5))      # diagonal blend
                a, b = (110, 125, 255), (168, 85, 247)
                col = [a[i] + (b[i] - a[i]) * t for i in range(3)]
                shine = max(0, 1 - math.hypot(dx + radius * 0.35, dy + radius * 0.4) / (radius * 1.1)) * 50
                edge = min(1, (radius - r) / 3)
                px[x, y] = (min(255, round(col[0] + shine)), min(255, round(col[1] + shine)), min(255, round(col[2] + shine)), round(255 * edge))
    return img

def bars(size, scale, fill=(255, 255, 255, 255)):
    """five rounded sound-wave bars, centred"""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    heights = [0.34, 0.62, 0.9, 0.62, 0.34]
    w, gap = 46 * scale, 34 * scale
    total = len(heights) * w + (len(heights) - 1) * gap
    x0 = size / 2 - total / 2
    for i, h in enumerate(heights):
        hh = h * 300 * scale
        x = x0 + i * (w + gap)
        d.rounded_rectangle([x, size / 2 - hh / 2, x + w, size / 2 + hh / 2], radius=w / 2, fill=fill)
    return img

def glow(img, blur, strength):
    g = img.copy().filter(ImageFilter.GaussianBlur(blur))
    a = g.split()[3].point(lambda v: min(255, int(v * strength)))
    g.putalpha(a)
    return g

bg = gradient(S, (16, 22, 46), (6, 9, 22)).convert("RGBA")
# Full icon (iOS / legacy): orb + glow + bars on the background
o = orb(S, 330)
icon = bg.copy()
icon.alpha_composite(glow(o, 60, 0.7))
icon.alpha_composite(o)
icon.alpha_composite(bars(S, 1.0))
icon.convert("RGB").save(f"{OUT}/icon.png")
# Android adaptive: background (gradient), foreground (orb + bars inside the 66% safe zone), monochrome
bg.convert("RGB").save(f"{OUT}/android-icon-background.png")
fo = Image.new("RGBA", (S, S), (0, 0, 0, 0))
o2 = orb(S, 250)
fo.alpha_composite(glow(o2, 45, 0.6))
fo.alpha_composite(o2)
fo.alpha_composite(bars(S, 0.75))
fo.save(f"{OUT}/android-icon-foreground.png")
bars(S, 0.75).save(f"{OUT}/android-icon-monochrome.png")
# Splash: the orb alone
sp = Image.new("RGBA", (S, S), (0, 0, 0, 0))
sp.alpha_composite(glow(o, 60, 0.7)); sp.alpha_composite(o); sp.alpha_composite(bars(S, 1.0))
sp.save(f"{OUT}/splash-icon.png")
icon.resize((48, 48), Image.LANCZOS).convert("RGB").save(f"{OUT}/favicon.png")
print("icons written")
