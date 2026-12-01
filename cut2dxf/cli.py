"""Командная строка: python -m cut2dxf input.png -o out.dxf --width 100"""
from __future__ import annotations

import argparse
import sys

from .converter import Options, convert_file


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="cut2dxf",
                                description="Конвертация PNG/PDF/SVG/DXF в DXF для лазерной резки")
    p.add_argument("input", nargs="+", help="входные файлы")
    p.add_argument("-o", "--output", help="выходной DXF (только для одного входного файла)")
    p.add_argument("--width", type=float, help="ширина детали, мм (пропорционально)")
    p.add_argument("--height", type=float, help="высота детали, мм (пропорционально)")
    p.add_argument("--scale", type=float, default=1.0, help="множитель масштаба")
    p.add_argument("--dpi", type=float, help="DPI растра (по умолчанию из файла или 96)")
    p.add_argument("--threshold", type=int, help="порог 0..255 (по умолчанию авто)")
    p.add_argument("--invert", action="store_true", help="светлое — деталь, тёмное — фон")
    p.add_argument("--smooth", type=float, default=1.5, help="сглаживание растра (0 = выкл)")
    p.add_argument("--min-area", type=float, default=0.5, help="мин. площадь пятна, мм²")
    p.add_argument("--tolerance", type=float, default=0.05, help="точность, мм")
    p.add_argument("--join", type=float, default=0.05, help="склейка концов, мм")
    p.add_argument("--page", type=int, default=1, help="страница PDF (с 1)")
    p.add_argument("--pdf-mode", choices=["auto", "vector", "raster"], default="auto")
    p.add_argument("--version", dest="dxf_version", default="R2000",
                   choices=["R12", "R2000", "R2004", "R2007", "R2010", "R2013", "R2018"])
    a = p.parse_args(argv)
    if a.output and len(a.input) > 1:
        p.error("-o можно указать только для одного входного файла")
    opt = Options(width_mm=a.width, height_mm=a.height, scale=a.scale, dpi=a.dpi,
                  threshold=a.threshold, invert=a.invert, smooth=a.smooth,
                  min_area_mm2=a.min_area, tolerance_mm=a.tolerance,
                  join_tol_mm=a.join, pdf_page=a.page - 1, pdf_mode=a.pdf_mode,
                  dxf_version=a.dxf_version)
    rc = 0
    for f in a.input:
        try:
            r = convert_file(f, a.output, opt)
        except Exception as e:  # noqa: BLE001
            print(f"✗ {f}: {e}", file=sys.stderr)
            rc = 1
            continue
        s = r.stats
        print(f"✓ {f} → {s['output']}: {s['width_mm']}×{s['height_mm']} мм, "
              f"контуров {s['contours']} (замкнутых {s['closed']}), "
              f"длина реза {s['cut_length_mm']} мм")
        for w in r.drawing.warnings:
            print(f"  ! {w}")
    return rc


if __name__ == "__main__":
    sys.exit(main())
