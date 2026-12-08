"""SVG export that mirrors the real poster render.

Rather than maintaining a second, hand-written layout for SVG, this records
the drawing calls the Pillow renderer makes on the poster canvas while it
builds the poster, and replays them as SVG:

    canvas background   → <rect>
    ImageDraw.text      → <text> (real, editable text; fonts embedded)
    ImageDraw.rectangle → <rect>      (color swatches, frame)
    ImageDraw.line      → <line>
    Image.paste         → <image>     (cover art, Spotify code, gradients)

So every style, aspect ratio, font, custom text edit and dragged element
comes out exactly where it is in the PNG. The only thing left out is the
texture finish, which is a pixel effect applied after drawing.

Recording is thread-local, so concurrent requests never see each other's
calls.
"""
import base64
import io
import os
import threading
from xml.sax.saxutils import escape

from PIL import Image, ImageColor, ImageDraw

_local = threading.local()

# Fonts larger than this are referenced by family name instead of embedded
# (the CJK Noto fonts are 5-10 MB each).
MAX_EMBED_FONT_BYTES = 1_500_000

_FONT_FAMILY_FALLBACKS = {
    'NotoSansJP': "'Noto Sans JP'",
    'NotoSansKR': "'Noto Sans KR'",
    'NotoSansSC': "'Noto Sans SC'",
    'NotoSansTC': "'Noto Sans TC'",
}


class _Recording:
    def __init__(self):
        self.canvas = None
        self.ops = []


def _rec():
    return getattr(_local, 'rec', None)


# ── Patch Pillow once; wrappers are no-ops unless this thread is recording ──

_orig_text = ImageDraw.ImageDraw.text
_orig_rectangle = ImageDraw.ImageDraw.rectangle
_orig_line = ImageDraw.ImageDraw.line
_orig_paste = Image.Image.paste


def _on_canvas(draw):
    rec = _rec()
    return rec if rec and rec.canvas is not None and getattr(draw, '_image', None) is rec.canvas else None


def _text(self, xy, text, fill=None, font=None, anchor=None, *args, **kwargs):
    rec = _on_canvas(self)
    if rec is not None and text:
        rec.ops.append(('text', tuple(xy), str(text), fill, font, anchor))
    return _orig_text(self, xy, text, fill, font, anchor, *args, **kwargs)


def _rectangle(self, xy, fill=None, outline=None, width=1):
    rec = _on_canvas(self)
    if rec is not None:
        rec.ops.append(('rect', xy, fill, outline, width))
    return _orig_rectangle(self, xy, fill, outline, width)


def _line(self, xy, fill=None, width=0, joint=None):
    rec = _on_canvas(self)
    if rec is not None:
        rec.ops.append(('line', xy, fill, width))
    return _orig_line(self, xy, fill, width, joint)


def _paste(self, im, box=None, mask=None):
    rec = _rec()
    if rec is not None and rec.canvas is self:
        rec.ops.append(('paste', im.copy() if isinstance(im, Image.Image) else im, box,
                        mask.copy() if isinstance(mask, Image.Image) else mask))
    return _orig_paste(self, im, box, mask)


ImageDraw.ImageDraw.text = _text
ImageDraw.ImageDraw.rectangle = _rectangle
ImageDraw.ImageDraw.line = _line
Image.Image.paste = _paste


# ── Public API ──

def render_svg(utility):
    """Build the poster with `utility` and return an SVG string of it."""
    rec = _Recording()
    original_create = utility.create_poster

    def create_poster(width, height, background):
        canvas = original_create(width, height, background)
        if rec.canvas is None:
            rec.canvas = canvas
            rec.ops.append(('background', background))
        return canvas

    utility.create_poster = create_poster
    _local.rec = rec
    try:
        utility.buildPoster()
    finally:
        _local.rec = None
        del utility.create_poster

    if rec.canvas is None:
        raise RuntimeError('poster canvas was not created')
    return _to_svg(rec, *rec.canvas.size)


# ── SVG serialisation ──

def _color(value):
    """Pillow ink → (css color, opacity) or (None, 0) for no paint."""
    if value is None:
        return None, 0
    if isinstance(value, str):
        value = ImageColor.getrgb(value)
    if isinstance(value, int):
        value = (value, value, value)
    r, g, b = value[:3]
    a = value[3] / 255 if len(value) > 3 else 1
    return f'#{int(r):02x}{int(g):02x}{int(b):02x}', a


def _paint_attr(name, value):
    css, alpha = _color(value)
    if css is None:
        return f'{name}="none"'
    attr = f'{name}="{css}"'
    if alpha < 1:
        attr += f' {name}-opacity="{alpha:.3f}"'
    return attr


def _image_href(img):
    """Encode an image as a data URI — JPEG when opaque, PNG otherwise."""
    buf = io.BytesIO()
    if img.mode == 'RGBA' and img.getextrema()[3][0] < 255:
        img.save(buf, 'PNG', optimize=True)
        mime = 'image/png'
    else:
        img.convert('RGB').save(buf, 'JPEG', quality=92)
        mime = 'image/jpeg'
    return f'data:{mime};base64,{base64.b64encode(buf.getvalue()).decode("ascii")}'


def _pasted_image(im, mask):
    """What Image.paste actually lays down: `mask` (if any) replaces alpha."""
    img = im.convert('RGBA')
    if mask is not None:
        if mask.mode == 'RGBA':
            alpha = mask.getchannel('A')
        elif mask.mode == 'LA':
            alpha = mask.getchannel('A')
        else:
            alpha = mask.convert('L')
        if alpha.size != img.size:
            alpha = alpha.resize(img.size)
        img.putalpha(alpha)
    return img


def _xy_pairs(xy):
    """Normalise Pillow coordinate lists to [(x, y), ...]."""
    pts = list(xy)
    if pts and not isinstance(pts[0], (tuple, list)):
        pts = [(pts[i], pts[i + 1]) for i in range(0, len(pts), 2)]
    return [(float(p[0]), float(p[1])) for p in pts]


class _Fonts:
    def __init__(self):
        self.families = {}   # path → family name
        self.faces = []

    def family(self, font):
        path = getattr(font, 'path', None)
        if not path:
            return 'sans-serif'
        if path not in self.families:
            stem = os.path.splitext(os.path.basename(path))[0]
            name = f'poster-font-{len(self.families) + 1}'
            fallback = next((v for k, v in _FONT_FAMILY_FALLBACKS.items() if stem.startswith(k)), None)
            try:
                size = os.path.getsize(path)
            except OSError:
                size = MAX_EMBED_FONT_BYTES + 1
            if size <= MAX_EMBED_FONT_BYTES:
                with open(path, 'rb') as f:
                    data = base64.b64encode(f.read()).decode('ascii')
                self.faces.append(
                    f"@font-face {{ font-family: '{name}'; src: url(data:font/ttf;base64,{data}) format('truetype'); }}")
                self.families[path] = f"'{name}'" + (f", {fallback}" if fallback else '') + ", sans-serif"
            else:
                self.families[path] = (fallback or f"'{stem}'") + ", sans-serif"
        return self.families[path]


def _to_svg(rec, width, height):
    fonts = _Fonts()
    body = []

    for op in rec.ops:
        kind = op[0]
        if kind == 'background':
            body.append(f'<rect width="{width}" height="{height}" {_paint_attr("fill", op[1])}/>')

        elif kind == 'paste':
            _, im, box, mask = op
            if not isinstance(im, Image.Image):
                # Paste of a flat color into a box
                if box and len(box) == 4:
                    x0, y0, x1, y1 = box
                    body.append(f'<rect x="{x0}" y="{y0}" width="{x1 - x0}" height="{y1 - y0}" {_paint_attr("fill", im)}/>')
                continue
            x, y = (box[0], box[1]) if box else (0, 0)
            img = _pasted_image(im, mask)
            body.append(f'<image x="{x}" y="{y}" width="{img.width}" height="{img.height}" '
                        f'preserveAspectRatio="none" href="{_image_href(img)}"/>')

        elif kind == 'text':
            _, (x, y), text, fill, font, anchor = op
            if font is None:
                continue
            ascent = font.getmetrics()[0] if hasattr(font, 'getmetrics') else 0
            size = getattr(font, 'size', 16)
            # Pillow's default anchor is "la" (left, ascender); SVG wants the baseline
            a = (anchor or 'la')
            h_anchor = {'l': 'start', 'm': 'middle', 'r': 'end'}.get(a[0], 'start')
            if a[1] == 'a':
                baseline = y + ascent
            elif a[1] == 'm':
                baseline = y + ascent / 2
            elif a[1] == 'd':
                baseline = y - font.getmetrics()[1]
            else:  # 's' baseline / anything else
                baseline = y
            body.append(
                f'<text x="{x:g}" y="{baseline:g}" font-family="{escape(fonts.family(font), {chr(34): "&quot;"})}" '
                f'font-size="{size}" {_paint_attr("fill", fill)}'
                + (f' text-anchor="{h_anchor}"' if h_anchor != 'start' else '')
                + f' xml:space="preserve">{escape(text)}</text>')

        elif kind == 'rect':
            _, xy, fill, outline, w = op
            (x0, y0), (x1, y1) = _xy_pairs(xy)[:2]
            # Pillow rectangles include the far edge pixel
            rx, ry = min(x0, x1), min(y0, y1)
            rw, rh = abs(x1 - x0) + 1, abs(y1 - y0) + 1
            attrs = [_paint_attr('fill', fill)]
            if outline is not None and outline != fill:
                # Pillow grows outlines inward; SVG strokes straddle the edge
                rx, ry, rw, rh = rx + w / 2, ry + w / 2, rw - w, rh - w
                attrs.append(_paint_attr('stroke', outline))
                attrs.append(f'stroke-width="{w}"')
            body.append(f'<rect x="{rx:g}" y="{ry:g}" width="{rw:g}" height="{rh:g}" {" ".join(attrs)}/>')

        elif kind == 'line':
            _, xy, fill, w = op
            pts = _xy_pairs(xy)
            for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                body.append(f'<line x1="{x0:g}" y1="{y0:g}" x2="{x1:g}" y2="{y1:g}" '
                            f'{_paint_attr("stroke", fill)} stroke-width="{max(w, 1)}"/>')

    style = ''
    if fonts.faces:
        style = '<defs><style>\n' + '\n'.join(fonts.faces) + '\n</style></defs>\n'

    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
            f'viewBox="0 0 {width} {height}">\n'
            f'<title>Album poster</title>\n'
            + style + '\n'.join(body) + '\n</svg>\n')
