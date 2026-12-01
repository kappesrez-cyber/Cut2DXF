"""Чтение DXF (для очистки/нормализации) и запись DXF для резки."""
from __future__ import annotations

import io

import ezdxf
import numpy as np
from ezdxf import disassemble, path as ezpath, units

from .geometry import Contour, Drawing

SUPPORTED_VERSIONS = {"R12": "R12", "R2000": "R2000", "R2004": "R2004",
                      "R2007": "R2007", "R2010": "R2010", "R2013": "R2013",
                      "R2018": "R2018"}

_CURVE_TYPES = {"LINE", "ARC", "CIRCLE", "ELLIPSE", "SPLINE", "LWPOLYLINE",
                "POLYLINE", "HATCH", "SOLID", "TRACE", "3DFACE"}


def dxf_to_drawing(data: bytes, tolerance_mm: float = 0.05) -> Drawing:
    dwg = Drawing()
    try:
        doc = ezdxf.read(io.StringIO(data.decode("utf-8")))
    except (UnicodeDecodeError, ezdxf.DXFStructureError):
        from ezdxf import recover
        doc, auditor = recover.read(io.BytesIO(data))
        if auditor.has_errors:
            dwg.warnings.append(f"DXF повреждён, исправлено ошибок: {len(auditor.errors)}.")

    # единицы исходного файла -> мм
    insunits = doc.header.get("$INSUNITS", 0)
    if insunits in (0, None):
        to_mm = 1.0
        dwg.warnings.append("В DXF не указаны единицы, считаем, что это миллиметры.")
    else:
        try:
            to_mm = units.conversion_factor(insunits, units.MM)
        except Exception:
            to_mm = 1.0
            dwg.warnings.append(f"Неизвестные единицы DXF ($INSUNITS={insunits}), считаем мм.")

    tol = tolerance_mm / to_mm
    skipped: dict[str, int] = {}
    for e in disassemble.recursive_decompose(doc.modelspace()):
        t = e.dxftype()
        if t in ("HATCH", "SOLID", "TRACE", "3DFACE"):
            skipped[t] = skipped.get(t, 0) + 1  # заливки не режем, контуры есть отдельно
            continue
        if t not in _CURVE_TYPES:
            skipped[t] = skipped.get(t, 0) + 1
            continue
        try:
            p = ezpath.make_path(e)
        except (TypeError, ValueError):
            skipped[t] = skipped.get(t, 0) + 1
            continue
        for sub in p.sub_paths():
            if len(sub) == 0:
                continue
            pts = np.array([(v.x, v.y) for v in sub.flattening(distance=tol, segments=8)])
            if len(pts) < 2:
                continue
            closed = sub.is_closed or t == "CIRCLE"
            if closed and len(pts) > 2 and np.allclose(pts[0], pts[-1]):
                pts = pts[:-1]
            dwg.contours.append(Contour(pts * to_mm, closed=closed))
    if skipped:
        s = ", ".join(f"{k}×{v}" for k, v in sorted(skipped.items()))
        dwg.warnings.append(f"Пропущены объекты, не являющиеся линиями реза: {s}.")
    return dwg


def drawing_to_dxf(dwg: Drawing, version: str = "R2000",
                   layer_color: int = 1) -> bytes:
    """Записывает контуры в DXF (мм). R12 -> POLYLINE, R2000+ -> LWPOLYLINE."""
    ver = SUPPORTED_VERSIONS.get(version.upper(), "R2000")
    doc = ezdxf.new(ver, setup=False)
    doc.header["$MEASUREMENT"] = 1  # метрическая система
    if ver != "R12":  # в R12 нет поля единиц, координаты просто в мм
        doc.units = units.MM
    layers = {c.layer for c in dwg.contours} or {"CUT"}
    for name in sorted(layers):
        if name not in doc.layers:
            doc.layers.add(name, color=layer_color)
    msp = doc.modelspace()
    for c in dwg.contours:
        pts = [(round(float(x), 6), round(float(y), 6)) for x, y in c.points]
        if len(pts) < 2:
            continue
        attribs = {"layer": c.layer}
        if ver == "R12":
            msp.add_polyline2d(pts, close=c.closed, dxfattribs=attribs)
        else:
            msp.add_lwpolyline(pts, close=c.closed, dxfattribs=attribs)
    x0, y0, x1, y1 = dwg.bbox()
    doc.header["$EXTMIN"] = (x0, y0, 0)
    doc.header["$EXTMAX"] = (x1, y1, 0)
    doc.header["$LIMMIN"] = (x0, y0)
    doc.header["$LIMMAX"] = (x1, y1)
    buf = io.StringIO()
    doc.write(buf)
    return buf.getvalue().encode("utf-8")
