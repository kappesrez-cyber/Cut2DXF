"""Превью контуров в SVG (для интерфейса)."""
from __future__ import annotations

from .geometry import Drawing


def to_svg(dwg: Drawing, size_px: int = 700, pad_mm: float | None = None) -> str:
    x0, y0, x1, y1 = dwg.bbox()
    w, h = max(x1 - x0, 1e-6), max(y1 - y0, 1e-6)
    pad = pad_mm if pad_mm is not None else max(w, h) * 0.03
    vb = f"{x0 - pad} {-(y1 + pad)} {w + 2 * pad} {h + 2 * pad}"
    stroke = max(w, h) / size_px * 1.2
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" '
             f'width="100%" style="max-height:{size_px}px;background:#fff">']
    for c in dwg.contours:
        d = " ".join(f"{x:.3f},{-y:.3f}" for x, y in c.points)
        tag = "polygon" if c.closed else "polyline"
        color = "#1f2937" if c.closed else "#dc2626"
        parts.append(f'<{tag} points="{d}" fill="none" stroke="{color}" '
                     f'stroke-width="{stroke:.4f}" stroke-linejoin="round"/>')
    parts.append("</svg>")
    return "".join(parts)
