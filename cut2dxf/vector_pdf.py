"""Чтение PDF: векторные контуры страницы, а если их нет — трассировка растра."""
from __future__ import annotations

import numpy as np
import pymupdf

from .geometry import Contour, Drawing, flatten_bezier
from .raster import trace

PT_TO_MM = 25.4 / 72.0


def pdf_to_drawing(data: bytes, *, page: int = 0, mode: str = "auto",
                   tolerance_mm: float = 0.05, raster_dpi: float = 300.0,
                   **raster_kw) -> Drawing:
    """mode: 'auto' (векторы, иначе растр), 'vector' или 'raster'."""
    doc = pymupdf.open(stream=data, filetype="pdf")
    if page < 0 or page >= doc.page_count:
        raise ValueError(f"В PDF {doc.page_count} стр., страница {page + 1} не существует")
    pg = doc[page]
    dwg = Drawing()
    if doc.page_count > 1:
        dwg.warnings.append(f"PDF содержит {doc.page_count} стр., обработана страница {page + 1}.")

    if mode in ("auto", "vector"):
        vec = _vector(pg, tolerance_mm / PT_TO_MM)
        if vec.contours or mode == "vector":
            dwg.contours = vec.contours
            if pg.get_text("text").strip():
                dwg.warnings.append("Текст в PDF пропущен. Переведите его в кривые, "
                                    "если он нужен для резки.")
            if not vec.contours:
                dwg.warnings.append("В PDF не найдено векторных контуров.")
            return dwg
        dwg.warnings.append("Векторов в PDF нет — страница трассирована как картинка.")

    pix = pg.get_pixmap(dpi=int(raster_dpi), colorspace=pymupdf.csGRAY, alpha=False)
    gray = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
    r = trace(gray, px_to_mm=25.4 / raster_dpi, **raster_kw)
    dwg.contours = r.contours
    dwg.warnings += r.warnings
    return dwg


def _vector(pg, tol_pt: float) -> Drawing:
    dwg = Drawing()
    for d in pg.get_drawings():
        cur: list = []

        def flush(closed: bool):
            nonlocal cur
            if len(cur) >= 2:
                dwg.contours.append(Contour(np.array(cur, dtype=float), closed=closed))
            cur = []

        for item in d["items"]:
            op = item[0]
            if op == "l":
                p1, p2 = item[1], item[2]
                if cur and np.hypot(cur[-1][0] - p1.x, cur[-1][1] - p1.y) > 1e-6:
                    flush(False)
                if not cur:
                    cur = [(p1.x, p1.y)]
                cur.append((p2.x, p2.y))
            elif op == "c":
                p1, c1, c2, p2 = item[1:5]
                if cur and np.hypot(cur[-1][0] - p1.x, cur[-1][1] - p1.y) > 1e-6:
                    flush(False)
                if not cur:
                    cur = [(p1.x, p1.y)]
                cur.extend(map(tuple, flatten_bezier((p1.x, p1.y), (c1.x, c1.y),
                                                     (c2.x, c2.y), (p2.x, p2.y), tol_pt)))
            elif op == "re":
                flush(False)
                r = item[1]
                dwg.contours.append(Contour([(r.x0, r.y0), (r.x1, r.y0),
                                             (r.x1, r.y1), (r.x0, r.y1)], closed=True))
            elif op == "qu":
                flush(False)
                q = item[1]
                dwg.contours.append(Contour([(q.ul.x, q.ul.y), (q.ur.x, q.ur.y),
                                             (q.lr.x, q.lr.y), (q.ll.x, q.ll.y)], closed=True))
        flush(bool(d.get("closePath")))
    for c in dwg.contours:
        c.points = c.points * PT_TO_MM
        c.points[:, 1] = -c.points[:, 1]  # PDF (PyMuPDF): Y вниз -> CAD: Y вверх
    return dwg
