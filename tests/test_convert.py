import io

import ezdxf
import numpy as np
import pymupdf
import pytest
from PIL import Image, ImageDraw

from cut2dxf import Options, convert_bytes
from cut2dxf.cli import main as cli_main


def read_dxf(data: bytes):
    doc = ezdxf.read(io.StringIO(data.decode()))
    return doc, list(doc.modelspace())


def make_png(dpi=254):
    # 1000x600 px при 254 dpi = 100 x 60 мм; кольцо + прямоугольник
    img = Image.new("RGBA", (1000, 600), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse((100, 100, 500, 500), fill="black")
    d.ellipse((200, 200, 400, 400), fill=(0, 0, 0, 0))
    d.rectangle((600, 150, 900, 450), fill="black")
    buf = io.BytesIO()
    img.save(buf, "PNG", dpi=(dpi, dpi))
    return buf.getvalue()


def test_png_traced_to_closed_polylines_in_mm():
    r = convert_bytes(make_png(), ".png", Options(to_origin=False))
    doc, ents = read_dxf(r.dxf)
    assert doc.header["$INSUNITS"] == 4
    assert len(ents) == 3 and all(e.dxftype() == "LWPOLYLINE" and e.closed for e in ents)
    # внешняя граница: круг 40 мм + квадрат 30 мм -> общая ширина 80 мм
    assert r.stats["width_mm"] == pytest.approx(80, abs=0.5)
    assert r.stats["height_mm"] == pytest.approx(40, abs=0.5)


def test_png_fit_width():
    r = convert_bytes(make_png(), ".png", Options(width_mm=200))
    assert r.stats["width_mm"] == pytest.approx(200, abs=0.01)
    assert r.stats["height_mm"] == pytest.approx(100, abs=1)
    x0, y0, _, _ = r.drawing.bbox()
    assert (x0, y0) == pytest.approx((0, 0), abs=1e-6)


def test_png_invert_and_noise():
    img = Image.new("L", (400, 400), 0)
    d = ImageDraw.Draw(img)
    d.rectangle((100, 100, 300, 300), fill=255)
    for x in range(10, 390, 40):
        d.point((x, 20), fill=255)  # шум
    buf = io.BytesIO(); img.save(buf, "PNG")
    r = convert_bytes(buf.getvalue(), "png", Options(invert=True, dpi=100))
    assert r.stats["contours"] == 1
    assert r.stats["width_mm"] == pytest.approx(200 * 25.4 / 100, abs=0.5)


SVG = b"""<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
  <rect x="0" y="0" width="100" height="50" fill="none" stroke="black"/>
  <circle cx="25" cy="25" r="10"/>
  <g transform="translate(60,10)"><path d="M0 0 C 10 -5 20 5 30 0 L 30 30 Q 15 40 0 30 Z"/></g>
  <text x="5" y="45">Hi</text>
</svg>"""


def test_svg_units_and_shapes():
    r = convert_bytes(SVG, ".svg", Options(to_origin=False))
    doc, ents = read_dxf(r.dxf)
    assert len(ents) == 3 and all(e.closed for e in ents)
    assert r.stats["width_mm"] == pytest.approx(100, abs=0.01)
    assert r.stats["height_mm"] == pytest.approx(50, abs=0.01)
    circle = min(r.drawing.contours, key=lambda c: abs(c.area - np.pi * 100))
    assert circle.area == pytest.approx(np.pi * 100, rel=0.01)
    assert any("Текст" in w for w in r.drawing.warnings)


def make_pdf():
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    shape = page.new_shape()
    mm = 72 / 25.4
    shape.draw_rect(pymupdf.Rect(10 * mm, 10 * mm, 110 * mm, 60 * mm))
    shape.draw_circle((60 * mm, 35 * mm), 15 * mm)
    shape.finish(color=(0, 0, 0), width=0.5)
    shape.commit()
    return doc.tobytes()


def test_pdf_vector():
    r = convert_bytes(make_pdf(), ".pdf")
    assert r.stats["contours"] == 2 and r.stats["open"] == 0
    assert r.stats["width_mm"] == pytest.approx(100, abs=0.05)
    assert r.stats["height_mm"] == pytest.approx(50, abs=0.05)


def test_pdf_raster_fallback():
    doc = pymupdf.open()
    page = doc.new_page(width=300, height=300)
    page.insert_image(pymupdf.Rect(0, 0, 300, 300), stream=make_png())
    r = convert_bytes(doc.tobytes(), ".pdf", Options(dpi=150))
    assert r.stats["contours"] == 3
    assert any("трассирована" in w for w in r.drawing.warnings)


def make_dxf(units=1):
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = units  # 1 = дюймы
    msp = doc.modelspace()
    # квадрат из отдельных отрезков в перемешанном порядке и направлении
    msp.add_line((0, 0), (2, 0)); msp.add_line((2, 2), (2, 0))
    msp.add_line((0, 2), (2, 2)); msp.add_line((0, 0), (0, 2))
    msp.add_line((0, 0), (2, 0))  # дубль
    msp.add_circle((1, 1), 0.5)
    msp.add_arc((5, 1), 1, 0, 180)
    buf = io.StringIO(); doc.write(buf)
    return buf.getvalue().encode()


def test_dxf_cleanup_join_and_units():
    r = convert_bytes(make_dxf(), ".dxf", Options(dxf_version="R12", to_origin=False))
    doc, ents = read_dxf(r.dxf)
    assert doc.dxfversion == "AC1009"
    assert all(e.dxftype() == "POLYLINE" for e in ents)
    assert r.stats["closed"] == 2   # квадрат склеен + окружность
    assert r.stats["open"] == 1     # дуга
    sq = max((c for c in r.drawing.contours if c.closed), key=lambda c: c.area)
    assert sq.area == pytest.approx((2 * 25.4) ** 2, rel=1e-6)
    assert any("дублир" in w for w in r.drawing.warnings)


def test_cli(tmp_path):
    src = tmp_path / "a.svg"; src.write_bytes(SVG)
    out = tmp_path / "out.dxf"
    assert cli_main([str(src), "-o", str(out), "--width", "50"]) == 0
    _, ents = read_dxf(out.read_bytes())
    assert len(ents) == 3


def test_unsupported():
    with pytest.raises(ValueError):
        convert_bytes(b"x", ".docx")
