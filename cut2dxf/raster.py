"""Векторизация растровых изображений (PNG/JPG, страницы PDF без векторов)."""
from __future__ import annotations

import io

import cv2
import numpy as np
from PIL import Image

from .geometry import Contour, Drawing, simplify, smooth_closed


def load_gray(data: bytes) -> tuple[np.ndarray, float | None]:
    """Возвращает (серое изображение uint8, DPI из файла или None).
    Прозрачные пиксели считаются фоном (белыми)."""
    img = Image.open(io.BytesIO(data))
    dpi = None
    if "dpi" in img.info:
        try:
            d = float(img.info["dpi"][0])
            if d > 1:
                dpi = d
        except (TypeError, ValueError, IndexError):
            pass
    if img.mode in ("RGBA", "LA", "P", "PA"):
        img = img.convert("RGBA")
        bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
        img = Image.alpha_composite(bg, img)
    return np.array(img.convert("L")), dpi


def trace(gray: np.ndarray, *, px_to_mm: float, threshold: int | None = None,
          invert: bool = False, blur: int = 1, smooth: float = 1.5,
          tolerance_mm: float = 0.05, min_area_mm2: float = 0.5,
          upscale: int = 2) -> Drawing:
    """Превращает серое изображение в замкнутые контуры (мм).

    threshold — порог 0..255 (None = автоматический по Оцу).
    Тёмные области считаются деталью, светлые — фоном (invert меняет это).
    """
    dwg = Drawing()
    g = gray
    if upscale and upscale > 1:
        g = cv2.resize(g, None, fx=upscale, fy=upscale, interpolation=cv2.INTER_CUBIC)
    else:
        upscale = 1
    if blur and blur > 0:
        k = 2 * int(blur * upscale) + 1
        g = cv2.GaussianBlur(g, (k, k), 0)

    if threshold is None:
        _, mask = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    else:
        _, mask = cv2.threshold(g, int(threshold), 255, cv2.THRESH_BINARY_INV)
    if invert:
        mask = 255 - mask

    # если "деталь" касается всех краёв и занимает почти всё — вероятно фон перепутан
    if mask.mean() > 0.9 * 255:
        dwg.warnings.append("Почти всё изображение распознано как деталь. "
                            "Попробуйте включить «Инвертировать» или изменить порог.")

    # рамка в 1 пиксель, чтобы контуры, касающиеся края, были замкнуты
    mask = cv2.copyMakeBorder(mask, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0)
    contours, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)

    scale = px_to_mm / upscale
    tol_px = tolerance_mm / scale
    min_area_px = min_area_mm2 / (scale ** 2)
    h = mask.shape[0]
    dropped = 0
    for c in contours:
        if abs(cv2.contourArea(c)) < min_area_px:
            dropped += 1
            continue
        pts = c.reshape(-1, 2).astype(float) - 1.0  # убираем рамку
        pts = smooth_closed(pts, smooth * upscale)
        pts = simplify(pts, tol_px, closed=True)
        if len(pts) < 3:
            continue
        mm = np.empty_like(pts)
        mm[:, 0] = pts[:, 0] * scale
        mm[:, 1] = (h - 2 - pts[:, 1]) * scale  # ось Y вверх, как в CAD
        dwg.contours.append(Contour(mm, closed=True))
    if dropped:
        dwg.warnings.append(f"Отброшено мелких пятен (шум): {dropped}.")
    if not dwg.contours:
        dwg.warnings.append("Контуры не найдены. Проверьте порог и инверсию.")
    return dwg


def raster_to_drawing(data: bytes, *, dpi: float | None = None, **kw) -> Drawing:
    gray, file_dpi = load_gray(data)
    use_dpi = dpi or file_dpi or 96.0
    dwg = trace(gray, px_to_mm=25.4 / use_dpi, **kw)
    if not dpi and not file_dpi:
        dwg.warnings.append("В файле нет DPI, принято 96 dpi. "
                            "Задайте нужную ширину детали в мм для точного размера.")
    return dwg
