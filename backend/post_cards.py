"""Draws the picture for a LinkedIn post: one card, or the pages of a carousel.

Claude writes the words of each slide and this file draws them, so the preview
in the app and the file LinkedIn receives are the same drawing. Nothing is
stored: a slide is drawn again from its words whenever it is needed.
"""
import io
import os
from functools import lru_cache
from typing import List

from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1350  # LinkedIn's portrait size, 4:5
PAD = 96
ASSETS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets")
MAX_SLIDES = 10
LIMITS = {"heading": 90, "text": 240, "point": 90}
MAX_POINTS = 5

# background, main text, quiet text, accent, text on accent, panel
THEMES = {
    "dark": ("#0f1a15", "#ffffff", "#a9bab1", "#35b872", "#08130d", "#1a2a22"),
    "light": ("#f6f8f5", "#12211a", "#53645b", "#1f9d5b", "#ffffff", "#e6ede7"),
    "green": ("#157a47", "#ffffff", "#d3ecdd", "#ffffff", "#12633a", "#1d8a53"),
}


@lru_cache(maxsize=64)
def _font(bold: bool, size: int):
    return ImageFont.truetype(os.path.join(ASSETS, "fonts", f"Montserrat-{'Bold' if bold else 'Regular'}.ttf"), size)


@lru_cache(maxsize=1)
def _icon():
    with Image.open(os.path.join(ASSETS, "drawlead-icon.png")) as im:
        return im.convert("RGBA").resize((64, 64), Image.LANCZOS)


@lru_cache(maxsize=2048)
def _has_glyph(ch: str) -> bool:
    if ch.isspace():
        return True
    font = _font(False, 40)
    return font.getmask(ch).getbbox() is not None and bytes(font.getmask(ch)) != bytes(font.getmask("\uffff"))


def unsupported(text: str) -> str:
    """Characters the card font cannot draw (emoji, Tamil...); they would show as boxes."""
    return "".join(dict.fromkeys(c for c in text if not _has_glyph(c)))


def _wrap(text: str, font, width: int) -> List[str]:
    lines = []
    for para in text.splitlines():
        line = ""
        for word in para.split():
            while font.getlength(word) > width:  # one very long word, such as a URL
                if line:
                    lines.append(line)
                    line = ""
                cut = next(n for n in range(len(word), 0, -1) if n == 1 or font.getlength(word[:n]) <= width)
                lines.append(word[:cut])
                word = word[cut:]
            if line and font.getlength(f"{line} {word}") > width:
                lines.append(line)
                line = word
            else:
                line = f"{line} {word}".strip()
        if line:
            lines.append(line)
    return lines


def _layout(slide: dict, scale: float, cover: bool):
    """Measure the slide at one scale: (blocks, total height)."""
    blocks, y = [], 0
    points = slide.get("points") or []

    def add(text, bold, size, gap, role, width=W - 2 * PAD, number=0):
        nonlocal y
        size = round(size * scale)
        font = _font(bold, size)
        lines, step = _wrap(text, font, width), round(size * (1.16 if bold else 1.42))
        height = step * len(lines)
        if role == "point":
            height += round(52 * scale)
        blocks.append({"y": y, "h": height, "lines": lines, "font": font, "step": step, "role": role, "number": number})
        y += height + round(gap * scale)

    if slide.get("heading"):
        add(slide["heading"], True, 104 if cover else 76, 48, "heading")
    if slide.get("text"):
        add(slide["text"], False, 44 if cover else 42, 48, "text")
    for i, point in enumerate(points, 1):
        add(point, False, 38, 22, "point", W - 2 * PAD - 150, i)
    return blocks, y


def draw_slide(slides: List[dict], index: int, theme: str = "dark", handle: str = "") -> Image.Image:
    """`handle`, such as @name, takes the place of our logo and address."""
    bg, fg, quiet, accent, on_accent, panel = THEMES.get(theme, THEMES["dark"])
    slide, total = slides[index], len(slides)
    cover = index == 0 and not slide.get("points")
    img = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(img)

    top, bottom = 200, H - 190
    scale = 1.0
    blocks, height = _layout(slide, scale, cover)
    while height > bottom - top and scale > 0.4:
        scale -= 0.04
        blocks, height = _layout(slide, scale, cover)

    d.rounded_rectangle((PAD, 104, PAD + 88, 116), 6, fill=accent)
    if total > 1:
        d.text((W - PAD, 110), f"{index + 1} / {total}", font=_font(True, 30), fill=quiet, anchor="rm")

    start = top + max(0, (bottom - top - height) // 2)
    for b in blocks:
        y, x = start + b["y"], PAD
        if b["role"] == "point":
            d.rounded_rectangle((PAD, y, W - PAD, y + b["h"]), 24, fill=panel)
            cy = y + b["h"] / 2
            d.ellipse((PAD + 28, cy - 30, PAD + 88, cy + 30), fill=accent)
            d.text((PAD + 58, cy), str(b["number"]), font=_font(True, 30), fill=on_accent, anchor="mm")
            x, y = PAD + 116, y + (b["h"] - b["step"] * len(b["lines"])) // 2
        for i, line in enumerate(b["lines"]):
            d.text((x, y + i * b["step"] + b["step"] / 2), line, font=b["font"], anchor="lm",
                   fill=quiet if b["role"] == "text" else fg)

    d.line((PAD, H - 142, W - PAD, H - 142), fill=panel, width=3)
    if handle:
        d.text((PAD, H - 92), handle, font=_font(True, 34), fill=fg, anchor="lm")
    else:
        icon = _icon()
        img.paste(icon, (PAD, H - 92 - icon.height // 2), icon)
        d.text((PAD + icon.width + 20, H - 92), "Drawlead", font=_font(True, 34), fill=fg, anchor="lm")
    if index < total - 1:  # an arrow: there is more to swipe to
        x, y = W - PAD, H - 92
        d.line((x - 64, y, x - 4, y), fill=accent, width=7)
        d.line((x - 26, y - 22, x - 2, y, x - 26, y + 22), fill=accent, width=7, joint="curve")
    elif not handle:
        d.text((W - PAD, H - 92), "drawlead.com", font=_font(False, 30), fill=quiet, anchor="rm")
    return img


def slide_png(slides: List[dict], index: int, theme: str, width: int = W, handle: str = "") -> bytes:
    img = draw_slide(slides, index, theme, handle)
    if width < W:
        img = img.resize((width, round(width * H / W)), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, "PNG", optimize=width < W)
    return out.getvalue()


def carousel_pdf(slides: List[dict], theme: str, handle: str = "") -> bytes:
    pages = [draw_slide(slides, i, theme, handle) for i in range(len(slides))]
    out = io.BytesIO()
    pages[0].save(out, "PDF", save_all=True, append_images=pages[1:], resolution=144, quality=92)
    return out.getvalue()


def slide_jpeg(slides: List[dict], index: int, theme: str, handle: str = "") -> bytes:
    """Instagram takes only JPEG."""
    out = io.BytesIO()
    draw_slide(slides, index, theme, handle).save(out, "JPEG", quality=93)
    return out.getvalue()
