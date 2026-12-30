# Run: python3 scripts/make-orb.py assets/orb.png   (needs Pillow)
"""The orb alone (gradient, soft top-left light), transparent around it: the app draws the moving bars on top."""
import math, sys
from PIL import Image
S, R = 512, 252
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
px = img.load(); c = S / 2
for y in range(S):
    for x in range(S):
        dx, dy = x - c, y - c
        r = math.hypot(dx, dy)
        if r <= R:
            t = min(1, max(0, (dx + dy) / (2 * R) * 0.9 + 0.5))
            a, b = (110, 125, 255), (168, 85, 247)
            col = [a[i] + (b[i] - a[i]) * t for i in range(3)]
            shine = max(0, 1 - math.hypot(dx + R * 0.35, dy + R * 0.4) / (R * 1.1)) * 50
            edge = min(1, (R - r) / 1.5)
            px[x, y] = (min(255, round(col[0] + shine)), min(255, round(col[1] + shine)), min(255, round(col[2] + shine)), round(255 * edge))
img.save(sys.argv[1])
print("orb written")
