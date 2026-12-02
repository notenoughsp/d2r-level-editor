"""Prototype app icons for the editor, drawn with Pillow (no game art).

python -I tools/icon_prototypes.py [out_dir]
Writes icon_<n>_<name>.png (256 px) and .ico (16-256 px) per design, plus preview.png:
every design at 256, 48, 32 and 16 px on a dark and a light background.
"""
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

S = 1024  # drawn at 1024, scaled down
GOLD = (214, 160, 72)
GOLD_LIGHT = (246, 208, 128)
GOLD_DARK = (120, 80, 30)
BG = (24, 18, 16)
BG2 = (44, 32, 26)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def canvas():
    return Image.new("RGBA", (S, S), (0, 0, 0, 0))


def frame(img, inner=BG, inner2=BG2, ring=GOLD, radius=200, width=44, m=36):
    """Rounded square: gold ring and a vertical gradient inside."""
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((m, m, S - m, S - m), radius, fill=255)
    ring_img = Image.new("RGBA", (S, S))
    rd = ImageDraw.Draw(ring_img)
    for y in range(S):  # ring: light at the top, dark at the bottom
        rd.line((0, y, S, y), fill=lerp(GOLD_LIGHT, GOLD_DARK, y / S) + (255,))
    img.paste(ring_img, (0, 0), mask)
    m2 = m + width
    mask2 = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask2).rounded_rectangle((m2, m2, S - m2, S - m2), radius - width, fill=255)
    fill = Image.new("RGBA", (S, S))
    fd = ImageDraw.Draw(fill)
    for y in range(S):
        fd.line((0, y, S, y), fill=lerp(inner2, inner, y / S) + (255,))
    img.paste(fill, (0, 0), mask2)
    return img


def iso(cx, cy, x, y, z, k):
    """Isometric point: x right-down, y left-down, z up (2:1 diamond)."""
    return (cx + (x - y) * k, cy + (x + y) * k * 0.5 - z * k)


def block(d, cx, cy, k, w, h, z, top, left, right, outline=None, ow=6, base=0):
    p = lambda x, y, zz: iso(cx, cy, x, y, zz, k)
    t = [p(0, 0, base + z), p(w, 0, base + z), p(w, h, base + z), p(0, h, base + z)]
    lf = [p(0, h, base + z), p(w, h, base + z), p(w, h, base), p(0, h, base)]
    rf = [p(w, 0, base + z), p(w, h, base + z), p(w, h, base), p(w, 0, base)]
    d.polygon(lf, fill=left)
    d.polygon(rf, fill=right)
    d.polygon(t, fill=top)
    if outline:
        for poly in (t, lf, rf):
            d.line(poly + [poly[0]], fill=outline, width=ow, joint="curve")


def arrow(d, a, b, color, w=34, head=80):
    ax, ay = a
    bx, by = b
    ang = math.atan2(by - ay, bx - ax)
    sx, sy = bx - math.cos(ang) * head * 0.8, by - math.sin(ang) * head * 0.8
    d.line((ax, ay, sx, sy), fill=color, width=w)
    l = (bx - math.cos(ang - 0.45) * head, by - math.sin(ang - 0.45) * head)
    r = (bx - math.cos(ang + 0.45) * head, by - math.sin(ang + 0.45) * head)
    d.polygon([(bx, by), l, r], fill=color)


def glow(img, xy, r, color, strength=0.8):
    g = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(g).ellipse((xy[0] - r, xy[1] - r, xy[0] + r, xy[1] + r), fill=color + (int(255 * strength),))
    g = g.filter(ImageFilter.GaussianBlur(r * 0.45))
    return Image.alpha_composite(img, g)


def clip_to_frame(img, layer, m=80, radius=156):
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((m, m, S - m, S - m), radius, fill=255)
    a = Image.new("L", (S, S), 0)
    a.paste(layer.getchannel("A"), (0, 0), mask)
    layer.putalpha(a)
    return Image.alpha_composite(img, layer)


# ---- designs ---------------------------------------------------------------------------------

def gizmo_block():
    """A stone block on a tile grid with the move gizmo: 'edit the map'."""
    img = frame(canvas())
    lay = canvas()
    d = ImageDraw.Draw(lay)
    cx, cy, k = 512, 500, 62
    for i in range(-4, 5):  # floor grid
        d.line(iso(cx, cy, i, -4, 0, k) + iso(cx, cy, i, 4, 0, k), fill=(90, 70, 50, 255), width=6)
        d.line(iso(cx, cy, -4, i, 0, k) + iso(cx, cy, 4, i, 0, k), fill=(90, 70, 50, 255), width=6)
    img = clip_to_frame(img, lay)
    d = ImageDraw.Draw(img)
    block(d, cx, cy, k, 3, 3, 2.2, (150, 62, 44), (96, 36, 26), (70, 26, 20), (240, 190, 110), 8, base=-1.5)
    top = iso(cx, cy, 1.5, 1.5, 0.7, k)
    arrow(d, top, (top[0], top[1] - 300), (90, 200, 90))
    arrow(d, top, iso(cx, cy, 5.2, 1.5, 0.7, k), (225, 70, 60))
    arrow(d, top, iso(cx, cy, 1.5, 5.2, 0.7, k), (80, 140, 235))
    d.ellipse((top[0] - 30, top[1] - 30, top[0] + 30, top[1] + 30), fill=(250, 230, 160))
    return img


def dungeon_arch():
    """A stone archway with a torch glow: dungeon maps."""
    img = frame(canvas())
    img = glow(img, (512, 560), 260, (255, 140, 40), 0.55)
    d = ImageDraw.Draw(img)
    stone, stone_d, line = (120, 108, 96), (82, 72, 64), (40, 30, 26)
    x0, x1, yb, yt = 270, 754, 860, 380
    d.rectangle((x0, yt, x1, yb), fill=stone)
    d.rectangle((390, 520, 634, yb), fill=(18, 12, 10))  # opening
    d.pieslice((390, 400, 634, 644), 180, 360, fill=(18, 12, 10))
    for y in range(yt, yb, 80):  # bricks
        d.line((x0, y, x1, y), fill=line, width=8)
        off = 0 if (y // 80) % 2 else 60
        for x in range(x0 + off, x1, 120):
            d.line((x, y, x, y + 80), fill=line, width=8)
    d.rectangle((390, 520, 634, yb), fill=(18, 12, 10))
    d.pieslice((390, 400, 634, 644), 180, 360, fill=(18, 12, 10))
    for i in range(7):  # keystones around the arch
        a = math.pi + i * math.pi / 6
        r1, r2 = 122, 190
        c = (512, 522)
        p = [(c[0] + math.cos(a - 0.2) * r1, c[1] + math.sin(a - 0.2) * r1),
             (c[0] + math.cos(a - 0.2) * r2, c[1] + math.sin(a - 0.2) * r2),
             (c[0] + math.cos(a + 0.2) * r2, c[1] + math.sin(a + 0.2) * r2),
             (c[0] + math.cos(a + 0.2) * r1, c[1] + math.sin(a + 0.2) * r1)]
        d.polygon(p, fill=stone_d, outline=line, width=6)
    d.rectangle((x0, yt - 40, x1, yt + 10), fill=stone_d, outline=line, width=8)
    for tx in (200, 824):  # torches
        d.rectangle((tx - 16, 560, tx + 16, 700), fill=(90, 60, 30))
        img = glow(img, (tx, 520), 90, (255, 170, 50), 0.9)
        d = ImageDraw.Draw(img)
        d.polygon([(tx - 34, 560), (tx + 34, 560), (tx + 8, 450), (tx, 420)], fill=(255, 200, 80))
        d.polygon([(tx - 16, 560), (tx + 16, 560), (tx, 480)], fill=(255, 245, 200))
    d.rectangle((x0 - 20, yb - 10, x1 + 20, yb + 30), fill=stone_d)
    return img


def map_diamond():
    """An isometric map piece (grass, path, water) with a quill: map making."""
    img = frame(canvas())
    d = ImageDraw.Draw(img)
    cx, cy, k = 470, 330, 66
    n = 6
    colors = {}
    for x in range(n):
        for y in range(n):
            c = (70, 110, 50) if (x + y) % 2 else (80, 122, 56)
            if x == 2 or (y == 3 and x > 2):
                c = (150, 120, 80)
            if x >= 4 and y <= 1:
                c = (50, 90, 150) if (x + y) % 2 else (56, 100, 160)
            colors[(x, y)] = c
    block(d, cx, cy, k, n, n, 0.9, (0, 0, 0), (70, 52, 36), (50, 36, 26), base=-0.9)
    for (x, y), c in colors.items():
        q = [iso(cx, cy, x, y, 0, k), iso(cx, cy, x + 1, y, 0, k), iso(cx, cy, x + 1, y + 1, 0, k), iso(cx, cy, x, y + 1, 0, k)]
        d.polygon(q, fill=c, outline=(30, 40, 20), width=3)
    tree = iso(cx, cy, 0.8, 4.6, 0, k)  # a tree and a rock
    d.rectangle((tree[0] - 10, tree[1] - 60, tree[0] + 10, tree[1]), fill=(80, 50, 30))
    d.ellipse((tree[0] - 60, tree[1] - 170, tree[0] + 60, tree[1] - 50), fill=(40, 90, 40))
    rock = iso(cx, cy, 4.5, 4.5, 0, k)
    d.ellipse((rock[0] - 40, rock[1] - 40, rock[0] + 40, rock[1] + 10), fill=(130, 125, 120))
    # quill
    tip = (760, 760)
    d.polygon([tip, (900, 420), (950, 450), (790, 790)], fill=(240, 230, 210))
    d.line((tip, (930, 430)), fill=(150, 130, 100), width=10)
    d.polygon([tip, (780, 730), (800, 780)], fill=(40, 30, 20))
    return img


def rune_portal(small=False):
    """A golden rune circle on dark stone: the Own Maps portal.
    small: for 16-32 px, frame to the edge with a thicker ring, so more of it stays visible."""
    if small:
        img = frame(canvas(), radius=170, width=80, m=0)
        img = glow(img, (512, 540), 360, (255, 190, 60), 0.6)
        d = ImageDraw.Draw(img)
        c = (512, 600)
        d.ellipse((c[0] - 380, c[1] - 200, c[0] + 380, c[1] + 200), outline=GOLD_LIGHT, width=60)
        port = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        pd = ImageDraw.Draw(port)
        pd.ellipse((352, 130, 672, 680), fill=(255, 210, 90, 255))
        pd.ellipse((412, 200, 612, 640), fill=(255, 250, 220, 255))
        return Image.alpha_composite(img, port.filter(ImageFilter.GaussianBlur(8)))
    img = frame(canvas())
    img = glow(img, (512, 540), 330, (255, 190, 60), 0.5)
    d = ImageDraw.Draw(img)
    c = (512, 540)
    for r, w, col in ((330, 22, GOLD), (270, 10, GOLD_LIGHT), (200, 14, GOLD)):
        d.ellipse((c[0] - r, c[1] - r * 0.55, c[0] + r, c[1] + r * 0.55), outline=col, width=w)
    for i in range(12):  # rune ticks between the rings
        a = i * math.pi / 6
        p1 = (c[0] + math.cos(a) * 280, c[1] + math.sin(a) * 280 * 0.55)
        p2 = (c[0] + math.cos(a) * 320, c[1] + math.sin(a) * 320 * 0.55)
        d.line((p1, p2), fill=GOLD_LIGHT, width=12)
    # the portal: a tall oval of light
    port = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    pd = ImageDraw.Draw(port)
    pd.ellipse((392, 170, 632, 600), fill=(255, 210, 90, 255))
    pd.ellipse((432, 220, 592, 570), fill=(255, 245, 200, 255))
    port = port.filter(ImageFilter.GaussianBlur(10))
    img = Image.alpha_composite(img, port)
    d = ImageDraw.Draw(img)
    d.ellipse((470, 300, 554, 520), fill=(255, 255, 240))
    return img


def tile_pencil():
    """Collision tiles being painted: red blocked, green free, and a brush."""
    img = frame(canvas())
    d = ImageDraw.Draw(img)
    cx, cy, k = 512, 300, 80
    blocked = {(1, 1), (1, 2), (2, 1), (3, 3), (3, 2)}
    for x in range(5):
        for y in range(5):
            c = (190, 60, 50) if (x, y) in blocked else (60, 140, 80)
            q = [iso(cx, cy, x - 2.5 + 0.06, y - 2.5 + 0.06, 0, k), iso(cx, cy, x - 1.5 - 0.06, y - 2.5 + 0.06, 0, k),
                 iso(cx, cy, x - 1.5 - 0.06, y - 1.5 - 0.06, 0, k), iso(cx, cy, x - 2.5 + 0.06, y - 1.5 - 0.06, 0, k)]
            q = [(px, py + 260) for px, py in q]
            d.polygon(q, fill=c)
    # brush
    d.line((600, 700, 860, 300), fill=(150, 100, 50), width=50)
    d.polygon([(560, 760), (590, 680), (650, 720), (620, 790)], fill=(200, 200, 200))
    d.polygon([(540, 830), (560, 760), (620, 790)], fill=(190, 60, 50))
    return img


def monogram():
    """'LE' monogram on an iso stone, no game letters."""
    img = frame(canvas())
    d = ImageDraw.Draw(img)
    cx, cy, k = 512, 370, 120
    block(d, cx, cy, k, 2.6, 2.6, 1.4, (128, 50, 38), (88, 32, 24), (64, 24, 18), (240, 190, 110), 8, base=-1.0)
    # an L and an E built from strokes on the top face
    def seg(a, b, w=34):
        d.line(iso(cx, cy, *a, 0.4, k) + iso(cx, cy, *b, 0.4, k), fill=GOLD_LIGHT, width=w)
    seg((0.35, 0.5), (0.35, 2.1)); seg((0.35, 2.1), (0.95, 2.1))
    seg((1.3, 0.5), (1.3, 2.1)); seg((1.3, 0.5), (2.2, 0.5)); seg((1.3, 1.3), (2.0, 1.3)); seg((1.3, 2.1), (2.2, 2.1))
    return img


DESIGNS = [("gizmo_block", gizmo_block), ("dungeon_arch", dungeon_arch), ("map_diamond", map_diamond),
           ("rune_portal", rune_portal), ("tile_paint", tile_pencil), ("monogram", monogram)]


def app_icon(ico, png=None):
    """The editor's icon (design 4): the small variant at 16-32 px, the full one above."""
    big, small = rune_portal(), rune_portal(small=True)
    imgs = [(small if n <= 32 else big).resize((n, n), Image.LANCZOS) for n in (256, 128, 64, 48, 32, 24, 16)]
    imgs[0].save(ico, format="ICO", sizes=[im.size for im in imgs], append_images=imgs[1:])
    if png:
        big.resize((64, 64), Image.LANCZOS).save(png)


def main():
    if sys.argv[1:2] == ["--app"]:  # --app <ico> [png]: write the editor's icon
        app_icon(*sys.argv[2:4])
        return
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "icon-prototypes")
    out.mkdir(parents=True, exist_ok=True)
    icons = []
    for n, (name, fn) in enumerate(DESIGNS, 1):
        big = fn()
        im = big.resize((256, 256), Image.LANCZOS)
        im.save(out / f"icon_{n}_{name}.png")
        im.save(out / f"icon_{n}_{name}.ico", sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
        icons.append((n, name, big))
    sizes = (256, 48, 32, 16)
    cell_w, row_h = 256 + 48 + 32 + 16 + 5 * 24, 300
    sheet = Image.new("RGBA", (cell_w * 2, row_h * len(icons) + 20), (0, 0, 0, 255))
    d = ImageDraw.Draw(sheet)
    for half, bgc in enumerate(((32, 32, 36), (236, 236, 240))):
        d.rectangle((half * cell_w, 0, (half + 1) * cell_w, sheet.height), fill=bgc)
        for row, (n, name, big) in enumerate(icons):
            x = half * cell_w + 24
            y0 = row * row_h + 20
            for s in sizes:
                im = big.resize((s, s), Image.LANCZOS)
                sheet.alpha_composite(im, (x, y0 + (256 - s) // 2))
                x += s + 24
            d.text((half * cell_w + 24, y0 + 262), f"{n}  {name}", fill=(128, 128, 128))
    sheet.save(out / "preview.png")
    print(out / "preview.png")


if __name__ == "__main__":
    main()
