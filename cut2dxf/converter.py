"""Единая точка входа: файл любого поддерживаемого формата -> DXF для резки."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .dxf_io import drawing_to_dxf, dxf_to_drawing
from .geometry import Contour, Drawing, dedupe, join_open_paths, simplify
from .raster import raster_to_drawing
from .vector_pdf import pdf_to_drawing
from .vector_svg import svg_to_drawing

RASTER_EXT = {".png", ".jpg", ".jpeg", ".bmp", ".gif", ".tif", ".tiff", ".webp"}
SUPPORTED_EXT = RASTER_EXT | {".pdf", ".svg", ".dxf"}


@dataclass
class Options:
    # размер
    width_mm: float | None = None      # подогнать ширину (пропорционально)
    height_mm: float | None = None     # подогнать высоту (пропорционально)
    scale: float = 1.0                 # доп. множитель масштаба
    dpi: float | None = None           # DPI растра (None = из файла / 96)
    # растр
    threshold: int | None = None       # None = авто (Оцу)
    invert: bool = False
    blur: int = 1
    smooth: float = 1.5
    min_area_mm2: float = 0.5
    # векторы
    pdf_page: int = 0
    pdf_mode: str = "auto"             # auto | vector | raster
    join_tol_mm: float = 0.05          # склейка разорванных концов
    # общее
    tolerance_mm: float = 0.05         # точность аппроксимации/упрощения
    min_length_mm: float = 0.0         # удалить контуры короче этого
    remove_duplicates: bool = True
    to_origin: bool = True
    dxf_version: str = "R2000"


@dataclass
class Result:
    dxf: bytes
    drawing: Drawing
    stats: dict = field(default_factory=dict)


def load(data: bytes, ext: str, opt: Options) -> Drawing:
    ext = ext.lower()
    if not ext.startswith("."):
        ext = "." + ext
    raster_kw = dict(threshold=opt.threshold, invert=opt.invert, blur=opt.blur,
                     smooth=opt.smooth, tolerance_mm=opt.tolerance_mm,
                     min_area_mm2=opt.min_area_mm2)
    if ext in RASTER_EXT:
        return raster_to_drawing(data, dpi=opt.dpi, **raster_kw)
    if ext == ".svg":
        return svg_to_drawing(data, tolerance_mm=opt.tolerance_mm)
    if ext == ".pdf":
        kw = dict(raster_kw)
        return pdf_to_drawing(data, page=opt.pdf_page, mode=opt.pdf_mode,
                              raster_dpi=opt.dpi or 300.0, **kw)
    if ext == ".dxf":
        return dxf_to_drawing(data, tolerance_mm=opt.tolerance_mm)
    raise ValueError(f"Формат {ext} не поддерживается. "
                     f"Поддерживаются: {', '.join(sorted(SUPPORTED_EXT))}")


def cleanup(dwg: Drawing, opt: Options) -> None:
    """Склейка, упрощение, удаление дублей и мусора."""
    n_before = len(dwg.contours)
    dups = tiny = 0
    if opt.remove_duplicates:  # до склейки, иначе дубль отрезка попадёт в цепочку
        seen: set = set()
        uniq = []
        for c in dwg.contours:
            k = _signature(c)
            if k in seen:
                dups += 1
                continue
            seen.add(k)
            uniq.append(c)
        dwg.contours = uniq
    dwg.contours = join_open_paths(dwg.contours, opt.join_tol_mm)
    out: list[Contour] = []
    seen = set()
    for c in dwg.contours:
        pts = simplify(dedupe(c.points), opt.tolerance_mm / 4, c.closed)
        if c.closed and len(pts) < 3:
            c.closed = False
        if len(pts) < 2:
            tiny += 1
            continue
        c.points = pts
        if c.length < max(opt.min_length_mm, 1e-6):
            tiny += 1
            continue
        if opt.remove_duplicates:
            k = _signature(c)
            if k in seen:
                dups += 1
                continue
            seen.add(k)
        out.append(c)
    dwg.contours = out
    n_open = sum(1 for c in out if not c.closed)
    if dups:
        dwg.warnings.append(f"Удалено дублирующихся контуров: {dups}.")
    if tiny:
        dwg.warnings.append(f"Удалено слишком коротких элементов: {tiny}.")
    if n_open:
        dwg.warnings.append(f"Незамкнутых контуров: {n_open} (выделены красным на превью). "
                            "Увеличьте «Склейку концов», если это разрывы.")
    if n_before and not out:
        dwg.warnings.append("После очистки не осталось контуров.")


def _signature(c: Contour) -> tuple:
    """Ключ для поиска дублей, не зависящий от начальной точки и направления."""
    r = np.round(c.points, 2)
    pts = sorted(map(tuple, r.tolist()))
    return (c.closed, len(pts), tuple(pts))


def convert_bytes(data: bytes, ext: str, opt: Options | None = None) -> Result:
    opt = opt or Options()
    dwg = load(data, ext, opt)
    cleanup(dwg, opt)
    if opt.width_mm or opt.height_mm:
        dwg.fit(opt.width_mm, opt.height_mm)
    if opt.scale and opt.scale != 1.0:
        dwg.transform(scale=opt.scale)
    if opt.to_origin:
        dwg.move_to_origin()
    w, h = dwg.size
    stats = {
        "contours": len(dwg.contours),
        "closed": sum(1 for c in dwg.contours if c.closed),
        "open": sum(1 for c in dwg.contours if not c.closed),
        "width_mm": round(w, 3),
        "height_mm": round(h, 3),
        "cut_length_mm": round(sum(c.length for c in dwg.contours), 1),
        "vertices": int(sum(len(c.points) for c in dwg.contours)),
    }
    return Result(drawing_to_dxf(dwg, opt.dxf_version), dwg, stats)


def convert_file(src: str | Path, dst: str | Path | None = None,
                 opt: Options | None = None) -> Result:
    src = Path(src)
    res = convert_bytes(src.read_bytes(), src.suffix, opt)
    dst = Path(dst) if dst else src.with_suffix(".dxf")
    if dst.resolve() == src.resolve():
        dst = src.with_name(src.stem + "_cut.dxf")
    dst.write_bytes(res.dxf)
    res.stats["output"] = str(dst)
    return res
