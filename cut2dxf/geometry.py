"""Базовая геометрия: контур = список точек (мм) + флаг замкнутости."""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np


@dataclass
class Contour:
    points: np.ndarray  # shape (N, 2), мм
    closed: bool = True
    layer: str = "CUT"

    def __post_init__(self) -> None:
        self.points = np.asarray(self.points, dtype=float).reshape(-1, 2)

    @property
    def length(self) -> float:
        pts = self.points
        if len(pts) < 2:
            return 0.0
        d = np.diff(pts, axis=0)
        total = float(np.hypot(d[:, 0], d[:, 1]).sum())
        if self.closed:
            total += float(np.hypot(*(pts[0] - pts[-1])))
        return total

    @property
    def area(self) -> float:
        """Площадь (по модулю) для замкнутого контура."""
        if not self.closed or len(self.points) < 3:
            return 0.0
        x, y = self.points[:, 0], self.points[:, 1]
        return abs(float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))) / 2


@dataclass
class Drawing:
    contours: list[Contour] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def bbox(self) -> tuple[float, float, float, float]:
        pts = [c.points for c in self.contours if len(c.points)]
        if not pts:
            return (0.0, 0.0, 0.0, 0.0)
        allp = np.vstack(pts)
        return (float(allp[:, 0].min()), float(allp[:, 1].min()),
                float(allp[:, 0].max()), float(allp[:, 1].max()))

    @property
    def size(self) -> tuple[float, float]:
        x0, y0, x1, y1 = self.bbox()
        return (x1 - x0, y1 - y0)

    def transform(self, scale: float = 1.0, dx: float = 0.0, dy: float = 0.0,
                  flip_y: bool = False) -> None:
        for c in self.contours:
            p = c.points * scale
            if flip_y:
                p[:, 1] = -p[:, 1]
            p += (dx, dy)
            c.points = p

    def move_to_origin(self) -> None:
        x0, y0, _, _ = self.bbox()
        self.transform(dx=-x0, dy=-y0)

    def fit(self, width: float | None = None, height: float | None = None) -> None:
        """Масштабировать пропорционально под заданную ширину и/или высоту (мм)."""
        w, h = self.size
        factors = []
        if width and w > 0:
            factors.append(width / w)
        if height and h > 0:
            factors.append(height / h)
        if factors:
            x0, y0, _, _ = self.bbox()
            k = min(factors)
            self.transform(dx=-x0, dy=-y0)
            self.transform(scale=k)


# ---------------------------------------------------------------- утилиты

def dedupe(points: np.ndarray, eps: float = 1e-9) -> np.ndarray:
    if len(points) < 2:
        return points
    d = np.hypot(*np.diff(points, axis=0).T)
    keep = np.concatenate([[True], d > eps])
    return points[keep]


def simplify(points: np.ndarray, tol: float, closed: bool) -> np.ndarray:
    """Упрощение Дугласа-Пекера (tol в тех же единицах, что и точки)."""
    pts = dedupe(np.asarray(points, dtype=float))
    if tol <= 0 or len(pts) < 3:
        return pts
    if closed:
        # разбиваем замкнутый контур на две половины по самой дальней точке
        far = int(np.argmax(np.hypot(*(pts - pts[0]).T)))
        a = _dp(pts[: far + 1], tol)
        b = _dp(np.vstack([pts[far:], pts[:1]]), tol)
        res = np.vstack([a[:-1], b[:-1]])
        return res if len(res) >= 3 else pts
    return _dp(pts, tol)


def _dp(pts: np.ndarray, tol: float) -> np.ndarray:
    n = len(pts)
    if n < 3:
        return pts
    keep = np.zeros(n, dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        a, b = pts[i], pts[j]
        seg = pts[i + 1: j]
        ab = b - a
        L = math.hypot(*ab)
        if L < 1e-12:
            dist = np.hypot(*(seg - a).T)
        else:
            dist = np.abs(ab[0] * (seg[:, 1] - a[1]) - ab[1] * (seg[:, 0] - a[0])) / L
        k = int(np.argmax(dist))
        if dist[k] > tol:
            m = i + 1 + k
            keep[m] = True
            stack.append((i, m))
            stack.append((m, j))
    return pts[keep]


def smooth_closed(points: np.ndarray, sigma: float) -> np.ndarray:
    """Гауссово сглаживание замкнутого контура (sigma в точках)."""
    n = len(points)
    if sigma <= 0 or n < 5:
        return points
    r = int(min(3 * sigma, (n - 1) // 2))
    if r < 1:
        return points
    x = np.arange(-r, r + 1)
    k = np.exp(-(x ** 2) / (2 * sigma ** 2))
    k /= k.sum()
    padded = np.vstack([points[-r:], points, points[:r]])
    out = np.empty_like(points, dtype=float)
    for dim in range(2):
        out[:, dim] = np.convolve(padded[:, dim], k, mode="valid")
    return out


def join_open_paths(contours: list[Contour], tol: float) -> list[Contour]:
    """Склеивает открытые отрезки/полилинии, чьи концы совпадают (в пределах tol),
    и замыкает цепочки, у которых начало совпадает с концом."""
    closed = [c for c in contours if c.closed]
    open_ = [c for c in contours if not c.closed and len(c.points) >= 2]
    used = [False] * len(open_)
    result: list[Contour] = []

    def near(p, q):
        return math.hypot(p[0] - q[0], p[1] - q[1]) <= tol

    # индекс концов по сетке для скорости
    cell = max(tol, 1e-6) * 2
    grid: dict[tuple[int, int], list[tuple[int, int]]] = {}

    def key(p):
        return (int(math.floor(p[0] / cell)), int(math.floor(p[1] / cell)))

    for i, c in enumerate(open_):
        for end in (0, 1):
            p = c.points[0] if end == 0 else c.points[-1]
            grid.setdefault(key(p), []).append((i, end))

    def find(p, layer):
        kx, ky = key(p)
        for gx in (kx - 1, kx, kx + 1):
            for gy in (ky - 1, ky, ky + 1):
                for i, end in grid.get((gx, gy), ()):
                    if used[i] or open_[i].layer != layer:
                        continue
                    q = open_[i].points[0] if end == 0 else open_[i].points[-1]
                    if near(p, q):
                        return i, end
        return None

    for i, c in enumerate(open_):
        if used[i]:
            continue
        used[i] = True
        chain = [c.points]
        # растим вперёд
        while True:
            hit = find(chain[-1][-1], c.layer)
            if not hit:
                break
            j, end = hit
            used[j] = True
            pts = open_[j].points if end == 0 else open_[j].points[::-1]
            chain.append(pts[1:])
        # растим назад
        while True:
            hit = find(chain[0][0], c.layer)
            if not hit:
                break
            j, end = hit
            used[j] = True
            pts = open_[j].points[::-1] if end == 0 else open_[j].points
            chain.insert(0, pts[:-1])
        pts = dedupe(np.vstack(chain))
        is_closed = len(pts) >= 3 and near(pts[0], pts[-1])
        if is_closed:
            pts = pts[:-1]
        result.append(Contour(pts, closed=is_closed, layer=c.layer))

    # замкнутые контуры: убираем дублирующую последнюю точку
    for c in closed:
        pts = dedupe(c.points)
        if len(pts) >= 2 and np.allclose(pts[0], pts[-1], atol=tol):
            pts = pts[:-1]
        result.append(Contour(pts, closed=True, layer=c.layer))
    return result


def flatten_bezier(p0, p1, p2, p3, tol: float) -> np.ndarray:
    """Кубическая кривая Безье -> точки (без p0), шаг по допуску tol."""
    p0, p1, p2, p3 = (np.asarray(p, dtype=float) for p in (p0, p1, p2, p3))
    approx_len = (np.linalg.norm(p1 - p0) + np.linalg.norm(p2 - p1)
                  + np.linalg.norm(p3 - p2))
    n = int(min(500, max(2, math.ceil(math.sqrt(approx_len / max(tol, 1e-6)) * 2))))
    t = np.linspace(0, 1, n + 1)[1:, None]
    mt = 1 - t
    return (mt ** 3) * p0 + 3 * (mt ** 2) * t * p1 + 3 * mt * (t ** 2) * p2 + (t ** 3) * p3
