"""Чтение SVG (контуры, фигуры, трансформации) в мм."""
from __future__ import annotations

import io

import numpy as np
from svgelements import (SVG, Arc, Close, CubicBezier, Line, Move, Path,
                         QuadraticBezier, Shape, SVGText, Use)

from .geometry import Contour, Drawing, flatten_bezier

PX_TO_MM = 25.4 / 96.0  # svgelements переводит все единицы в px при 96 ppi


def svg_to_drawing(data: bytes, tolerance_mm: float = 0.05) -> Drawing:
    dwg = Drawing()
    svg = SVG.parse(io.BytesIO(data), ppi=96.0, reify=True)
    tol = tolerance_mm / PX_TO_MM
    texts = 0
    for el in svg.elements():
        if isinstance(el, SVGText):
            texts += 1
            continue
        if isinstance(el, Use) or not isinstance(el, Shape):
            continue
        if el.values.get("visibility") == "hidden" or el.values.get("display") == "none":
            continue
        path = abs(Path(el))
        _path_to_contours(path, tol, dwg)
    for c in dwg.contours:
        c.points = c.points * PX_TO_MM
        c.points[:, 1] = -c.points[:, 1]  # SVG: Y вниз -> CAD: Y вверх
    if texts:
        dwg.warnings.append(f"Текст в SVG пропущен ({texts} шт.). "
                            "Переведите текст в кривые в редакторе перед конвертацией.")
    return dwg


def _path_to_contours(path: Path, tol: float, dwg: Drawing) -> None:
    cur: list[np.ndarray] = []

    def flush(closed: bool):
        nonlocal cur
        if len(cur) >= 2:
            dwg.contours.append(Contour(np.array(cur), closed=closed))
        cur = []

    for seg in path:
        if isinstance(seg, Move):
            flush(False)
            cur = [np.array([seg.end.x, seg.end.y])]
        elif isinstance(seg, Close):
            flush(True)
        elif isinstance(seg, Line):
            if not cur:
                cur = [np.array([seg.start.x, seg.start.y])]
            cur.append(np.array([seg.end.x, seg.end.y]))
        else:
            if not cur:
                cur = [np.array([seg.start.x, seg.start.y])]
            if isinstance(seg, CubicBezier):
                pts = flatten_bezier((seg.start.x, seg.start.y),
                                     (seg.control1.x, seg.control1.y),
                                     (seg.control2.x, seg.control2.y),
                                     (seg.end.x, seg.end.y), tol)
            elif isinstance(seg, QuadraticBezier):
                s = np.array([seg.start.x, seg.start.y])
                c = np.array([seg.control.x, seg.control.y])
                e = np.array([seg.end.x, seg.end.y])
                pts = flatten_bezier(s, s + 2 / 3 * (c - s), e + 2 / 3 * (c - e), e, tol)
            else:  # Arc и прочие кривые
                length = seg.length(error=1e-3) if isinstance(seg, Arc) else seg.length()
                n = int(min(720, max(4, np.ceil(np.sqrt(length / max(tol, 1e-6)) * 3))))
                pts = np.asarray(seg.npoint(np.linspace(0, 1, n + 1)[1:]), dtype=float).reshape(-1, 2)
            cur.extend(pts)
    flush(False)
