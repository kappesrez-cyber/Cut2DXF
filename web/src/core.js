/* Cut2DXF core: geometry, raster tracing, SVG / PDF / DXF readers, DXF writer.
 * All output coordinates are millimetres, Y axis up (CAD convention).
 * A contour is {pts: [[x,y],...], closed: bool}. */
(function (global) {
  'use strict';

  // ------------------------------------------------------------ geometry
  function polyArea(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
  }

  function polyLength(pts, closed) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (closed && pts.length > 1) L += Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
    return L;
  }

  function dedupe(pts, eps) {
    eps = eps || 1e-9;
    const out = [];
    for (const p of pts) {
      const l = out[out.length - 1];
      if (!l || Math.abs(l[0] - p[0]) > eps || Math.abs(l[1] - p[1]) > eps) out.push(p);
    }
    return out;
  }

  function dp(pts, tol) {
    const n = pts.length;
    if (n < 3) return pts.slice();
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [i, j] = stack.pop();
      if (j <= i + 1) continue;
      const ax = pts[i][0], ay = pts[i][1], bx = pts[j][0], by = pts[j][1];
      const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
      let best = -1, bd = -1;
      for (let k = i + 1; k < j; k++) {
        const px = pts[k][0], py = pts[k][1];
        const d = L < 1e-12 ? Math.hypot(px - ax, py - ay) : Math.abs(dx * (py - ay) - dy * (px - ax)) / L;
        if (d > bd) { bd = d; best = k; }
      }
      if (bd > tol) { keep[best] = 1; stack.push([i, best], [best, j]); }
    }
    const out = [];
    for (let k = 0; k < n; k++) if (keep[k]) out.push(pts[k]);
    return out;
  }

  function simplify(pts, tol, closed) {
    pts = dedupe(pts);
    if (tol <= 0 || pts.length < 3) return pts;
    if (!closed) return dp(pts, tol);
    let far = 0, fd = -1;
    for (let k = 1; k < pts.length; k++) {
      const d = Math.hypot(pts[k][0] - pts[0][0], pts[k][1] - pts[0][1]);
      if (d > fd) { fd = d; far = k; }
    }
    const a = dp(pts.slice(0, far + 1), tol);
    const b = dp(pts.slice(far).concat([pts[0]]), tol);
    const res = a.slice(0, -1).concat(b.slice(0, -1));
    return res.length >= 3 ? res : pts;
  }

  function smoothClosed(pts, sigma) {
    const n = pts.length;
    if (sigma <= 0 || n < 5) return pts;
    const r = Math.min(Math.ceil(3 * sigma), (n - 1) >> 1);
    if (r < 1) return pts;
    const k = [];
    let s = 0;
    for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); s += v; }
    for (let i = 0; i < k.length; i++) k[i] /= s;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      let x = 0, y = 0;
      for (let j = -r; j <= r; j++) {
        const p = pts[(i + j + n) % n], w = k[j + r];
        x += p[0] * w; y += p[1] * w;
      }
      out[i] = [x, y];
    }
    return out;
  }

  function bbox(contours) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of contours) for (const p of c.pts) {
      if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
    }
    if (x0 === Infinity) return [0, 0, 0, 0];
    return [x0, y0, x1, y1];
  }

  function transformAll(contours, f) {
    for (const c of contours) c.pts = c.pts.map(f);
  }

  /** Join open paths whose endpoints coincide within tol; close chains that meet. */
  function joinOpen(contours, tol) {
    const closed = contours.filter(c => c.closed);
    const open = contours.filter(c => !c.closed && c.pts.length >= 2);
    const used = new Uint8Array(open.length);
    const cell = Math.max(tol, 1e-6) * 2;
    const grid = new Map();
    const key = (p) => Math.floor(p[0] / cell) + ',' + Math.floor(p[1] / cell);
    open.forEach((c, i) => {
      [0, 1].forEach(end => {
        const p = end ? c.pts[c.pts.length - 1] : c.pts[0];
        const k = key(p);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push([i, end]);
      });
    });
    const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol;
    function find(p) {
      const gx = Math.floor(p[0] / cell), gy = Math.floor(p[1] / cell);
      for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) {
        const list = grid.get(x + ',' + y);
        if (!list) continue;
        for (const [i, end] of list) {
          if (used[i]) continue;
          const q = end ? open[i].pts[open[i].pts.length - 1] : open[i].pts[0];
          if (near(p, q)) return [i, end];
        }
      }
      return null;
    }
    const result = [];
    for (let i = 0; i < open.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      let chain = open[i].pts.slice();
      for (;;) {
        const hit = find(chain[chain.length - 1]);
        if (!hit) break;
        used[hit[0]] = 1;
        const p = hit[1] === 0 ? open[hit[0]].pts : open[hit[0]].pts.slice().reverse();
        chain = chain.concat(p.slice(1));
      }
      for (;;) {
        const hit = find(chain[0]);
        if (!hit) break;
        used[hit[0]] = 1;
        const p = hit[1] === 0 ? open[hit[0]].pts.slice().reverse() : open[hit[0]].pts;
        chain = p.slice(0, -1).concat(chain);
      }
      chain = dedupe(chain);
      const isClosed = chain.length >= 3 && near(chain[0], chain[chain.length - 1]);
      if (isClosed) chain.pop();
      result.push({ pts: chain, closed: isClosed });
    }
    for (const c of closed) {
      let p = dedupe(c.pts);
      if (p.length >= 2 && near(p[0], p[p.length - 1])) p = p.slice(0, -1);
      result.push({ pts: p, closed: true });
    }
    return result;
  }

  function flattenCubic(p0, p1, p2, p3, tol, out) {
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
    const n = Math.min(500, Math.max(2, Math.ceil(Math.sqrt(len / Math.max(tol, 1e-6)) * 2)));
    for (let i = 1; i <= n; i++) {
      const t = i / n, mt = 1 - t;
      const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
      out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
    }
  }

  function arcSteps(r, sweep, tol) {
    if (r <= 0) return 1;
    const t = Math.min(tol, r * 0.5);
    const step = 2 * Math.acos(1 - t / r);
    return Math.max(2, Math.min(3600, Math.ceil(Math.abs(sweep) / (step || 0.1))));
  }

  // ------------------------------------------------------------ raster tracing
  function otsu(gray) {
    const hist = new Float64Array(256);
    for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
    const total = gray.length;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    return thr + 1; // pixels < thr are dark
  }

  function boxBlur(src, w, h, r) {
    if (r < 1) return src;
    const tmp = new Float32Array(w * h), out = new Uint8ClampedArray(w * h);
    const d = 2 * r + 1;
    for (let y = 0; y < h; y++) {
      let acc = 0;
      const row = y * w;
      for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc / d;
        acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc / d;
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }

  /** Trace boundaries of the binary mask along pixel edges. Returns loops of
   *  integer corner coordinates (image coords, y down). */
  function traceMask(mask, w, h) {
    const W1 = w + 1, NV = W1 * (h + 1);
    const out1 = new Int32Array(NV).fill(-1), out2 = new Int32Array(NV).fill(-1);
    const add = (a, b) => { if (out1[a] < 0) out1[a] = b; else out2[a] = b; };
    const fg = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const tl = y * W1 + x, tr = tl + 1, bl = tl + W1, br = bl + 1;
      if (!fg(x, y - 1)) add(tl, tr);
      if (!fg(x + 1, y)) add(tr, br);
      if (!fg(x, y + 1)) add(br, bl);
      if (!fg(x - 1, y)) add(bl, tl);
    }
    const loops = [];
    for (let s = 0; s < NV; s++) {
      while (out1[s] >= 0 || out2[s] >= 0) {
        const loop = [];
        let v = s, px = 0, py = 0, first = true;
        for (let guard = 0; guard < 4 * NV; guard++) {
          let nxt;
          if (out1[v] >= 0 && out2[v] >= 0) {
            // saddle: pick the left turn relative to the incoming direction
            const a = out1[v], b = out2[v];
            const ax = (a % W1) - (v % W1), ay = ((a / W1) | 0) - ((v / W1) | 0);
            const cross = px * ay - py * ax;
            if (first || cross < 0) { nxt = a; out1[v] = out2[v]; out2[v] = -1; }
            else { nxt = b; out2[v] = -1; }
          } else if (out1[v] >= 0) { nxt = out1[v]; out1[v] = -1; }
          else if (out2[v] >= 0) { nxt = out2[v]; out2[v] = -1; }
          else break;
          loop.push([v % W1, (v / W1) | 0]);
          px = (nxt % W1) - (v % W1); py = ((nxt / W1) | 0) - ((v / W1) | 0);
          v = nxt; first = false;
          if (v === s) break;
        }
        if (loop.length >= 4) loops.push(loop);
      }
    }
    return loops;
  }

  /** gray: Uint8 array (w*h), returns {contours, warnings}. pxToMm already includes upscale. */
  function traceGray(gray, w, h, o) {
    const warnings = [];
    let g = gray;
    if (o.blur > 0) g = boxBlur(boxBlur(g, w, h, o.blur), w, h, o.blur);
    const thr = o.threshold == null ? otsu(g) : o.threshold;
    const mask = new Uint8Array(w * h);
    let cnt = 0;
    for (let i = 0; i < w * h; i++) {
      let m = g[i] < thr ? 1 : 0;
      if (o.invert) m ^= 1;
      mask[i] = m; cnt += m;
    }
    if (cnt > 0.9 * w * h) warnings.push('Почти всё изображение распознано как деталь. Включите «Инвертировать» или измените порог.');
    const loops = traceMask(mask, w, h);
    const s = o.pxToMm, minA = o.minAreaMm2 / (s * s), tolPx = o.toleranceMm / s;
    const contours = [];
    let dropped = 0;
    for (const loop of loops) {
      if (Math.abs(polyArea(loop)) < minA) { dropped++; continue; }
      let p = smoothClosed(loop, o.smooth);
      p = simplify(p, tolPx, true);
      if (p.length < 3) continue;
      contours.push({ pts: p.map(q => [q[0] * s, (h - q[1]) * s]), closed: true });
    }
    if (dropped) warnings.push('Отброшено мелких пятен (шум): ' + dropped + '.');
    if (!contours.length) warnings.push('Контуры не найдены. Проверьте порог и инверсию.');
    return { contours, warnings, threshold: thr };
  }

  /** Read DPI from PNG pHYs or JPEG JFIF header. */
  function readDpi(bytes) {
    const u = bytes;
    if (u[0] === 0x89 && u[1] === 0x50) {
      let p = 8;
      while (p + 8 < u.length) {
        const len = (u[p] << 24 | u[p + 1] << 16 | u[p + 2] << 8 | u[p + 3]) >>> 0;
        const type = String.fromCharCode(u[p + 4], u[p + 5], u[p + 6], u[p + 7]);
        if (type === 'pHYs') {
          const ppu = (u[p + 8] << 24 | u[p + 9] << 16 | u[p + 10] << 8 | u[p + 11]) >>> 0;
          if (u[p + 16] === 1 && ppu > 0) return ppu * 0.0254;
          return null;
        }
        if (type === 'IDAT' || type === 'IEND') return null;
        p += 12 + len;
      }
    } else if (u[0] === 0xFF && u[1] === 0xD8) {
      let p = 2;
      while (p + 4 < u.length && u[p] === 0xFF) {
        const marker = u[p + 1], len = u[p + 2] << 8 | u[p + 3];
        if (marker === 0xE0 && u[p + 4] === 0x4A && u[p + 5] === 0x46) {
          const unit = u[p + 11], xd = u[p + 12] << 8 | u[p + 13];
          if (unit === 1 && xd > 1) return xd;
          if (unit === 2 && xd > 1) return xd * 2.54;
          return null;
        }
        p += 2 + len;
      }
    }
    return null;
  }

  // ------------------------------------------------------------ SVG
  const PX = 25.4 / 96;

  function parsePathData(d) {
    const toks = d.match(/[a-df-z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) || [];
    const cmds = [];
    let i = 0, cmd = null;
    const isCmd = t => /^[a-df-z]$/i.test(t);
    while (i < toks.length) {
      if (isCmd(toks[i])) cmd = toks[i++];
      else if (!cmd) { i++; continue; }
      const n = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }[cmd.toUpperCase()];
      if (n === undefined) { i++; continue; }
      if (n === 0) { cmds.push([cmd]); continue; }
      const args = [];
      // arc flags may be written without separators ("a1 1 0 011 1")
      for (let k = 0; k < n && i < toks.length; k++) {
        if (isCmd(toks[i])) break;
        if (cmd.toUpperCase() === 'A' && (k === 3 || k === 4) && /^[01]{2,}/.test(toks[i])) {
          const t = toks[i];
          args.push(+t[0]); toks[i] = t.slice(1);
          continue;
        }
        args.push(parseFloat(toks[i++]));
      }
      if (args.length < n) break;
      cmds.push([cmd].concat(args));
      if (cmd === 'M') cmd = 'L'; else if (cmd === 'm') cmd = 'l';
    }
    return cmds;
  }

  /** Path commands -> subpaths of points in user units. */
  function pathToPolys(cmds, tol) {
    const polys = [];
    let cur = null, x = 0, y = 0, sx = 0, sy = 0, lcx = 0, lcy = 0, lq = null, prev = '';
    const start = () => { if (cur && cur.pts.length > 1) polys.push(cur); cur = { pts: [[x, y]], closed: false }; };
    for (const c of cmds) {
      const t = c[0], T = t.toUpperCase(), rel = t !== T;
      const a = c.slice(1);
      const ox = rel ? x : 0, oy = rel ? y : 0;
      if (T !== 'M' && !cur) start();
      switch (T) {
        case 'M': x = a[0] + ox; y = a[1] + oy; sx = x; sy = y; start(); break;
        case 'L': x = a[0] + ox; y = a[1] + oy; cur.pts.push([x, y]); break;
        case 'H': x = a[0] + ox; cur.pts.push([x, y]); break;
        case 'V': y = a[0] + oy; cur.pts.push([x, y]); break;
        case 'C': case 'S': {
          let c1;
          if (T === 'C') c1 = [a[0] + ox, a[1] + oy];
          else c1 = /[CS]/i.test(prev) ? [2 * x - lcx, 2 * y - lcy] : [x, y];
          const o = T === 'C' ? 2 : 0;
          const c2 = [a[o] + ox, a[o + 1] + oy], e = [a[o + 2] + ox, a[o + 3] + oy];
          flattenCubic([x, y], c1, c2, e, tol, cur.pts);
          lcx = c2[0]; lcy = c2[1]; x = e[0]; y = e[1];
          break;
        }
        case 'Q': case 'T': {
          let q;
          if (T === 'Q') q = [a[0] + ox, a[1] + oy];
          else q = /[QT]/i.test(prev) && lq ? [2 * x - lq[0], 2 * y - lq[1]] : [x, y];
          const e = T === 'Q' ? [a[2] + ox, a[3] + oy] : [a[0] + ox, a[1] + oy];
          flattenCubic([x, y], [x + 2 / 3 * (q[0] - x), y + 2 / 3 * (q[1] - y)],
            [e[0] + 2 / 3 * (q[0] - e[0]), e[1] + 2 / 3 * (q[1] - e[1])], e, tol, cur.pts);
          lq = q; x = e[0]; y = e[1];
          break;
        }
        case 'A': {
          const e = [a[5] + ox, a[6] + oy];
          arcToPoints(x, y, a[0], a[1], a[2], a[3], a[4], e[0], e[1], tol, cur.pts);
          x = e[0]; y = e[1];
          break;
        }
        case 'Z':
          if (cur) { cur.closed = true; polys.push(cur); cur = null; }
          x = sx; y = sy;
          break;
      }
      prev = t;
    }
    if (cur && cur.pts.length > 1) polys.push(cur);
    return polys;
  }

  function arcToPoints(x1, y1, rx, ry, phi, fa, fs, x2, y2, tol, out) {
    if (rx === 0 || ry === 0) { out.push([x2, y2]); return; }
    rx = Math.abs(rx); ry = Math.abs(ry);
    const f = phi * Math.PI / 180, cf = Math.cos(f), sf = Math.sin(f);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const x1p = cf * dx + sf * dy, y1p = -sf * dx + cf * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let k = Math.sqrt(Math.max(0, num / den));
    if (+fa === +fs) k = -k;
    const cxp = k * rx * y1p / ry, cyp = -k * ry * x1p / rx;
    const cx = cf * cxp - sf * cyp + (x1 + x2) / 2, cy = sf * cxp + cf * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!+fs && dt > 0) dt -= 2 * Math.PI;
    if (+fs && dt < 0) dt += 2 * Math.PI;
    const n = arcSteps(Math.max(rx, ry), dt, tol);
    for (let i = 1; i <= n; i++) {
      const t = t1 + dt * i / n;
      const px = rx * Math.cos(t), py = ry * Math.sin(t);
      out.push(i === n ? [x2, y2] : [cf * px - sf * py + cx, sf * px + cf * py + cy]);
    }
  }

  function shapeToPathData(el) {
    const n = (a) => parseFloat(el.getAttribute(a)) || 0;
    switch (el.tagName.toLowerCase()) {
      case 'path': return el.getAttribute('d') || '';
      case 'rect': {
        const x = n('x'), y = n('y'), w = n('width'), h = n('height');
        if (w <= 0 || h <= 0) return '';
        let rx = el.hasAttribute('rx') ? n('rx') : null, ry = el.hasAttribute('ry') ? n('ry') : null;
        if (rx == null) rx = ry || 0; if (ry == null) ry = rx || 0;
        rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
        if (!rx || !ry) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
        return `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}` +
          `A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}` +
          `V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
      }
      case 'circle': case 'ellipse': {
        const cx = n('cx'), cy = n('cy');
        const rx = el.tagName.toLowerCase() === 'circle' ? n('r') : n('rx');
        const ry = el.tagName.toLowerCase() === 'circle' ? n('r') : n('ry');
        if (rx <= 0 || ry <= 0) return '';
        return `M${cx + rx} ${cy}A${rx} ${ry} 0 1 1 ${cx - rx} ${cy}A${rx} ${ry} 0 1 1 ${cx + rx} ${cy}Z`;
      }
      case 'line': return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
      case 'polyline': case 'polygon': {
        const v = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(parseFloat);
        if (v.length < 4) return '';
        let d = 'M' + v[0] + ' ' + v[1];
        for (let i = 2; i + 1 < v.length; i += 2) d += 'L' + v[i] + ' ' + v[i + 1];
        return el.tagName.toLowerCase() === 'polygon' ? d + 'Z' : d;
      }
    }
    return '';
  }

  /** Needs a browser DOM (uses getCTM to resolve transforms, viewBox and units). */
  function readSvg(text, tolMm) {
    const warnings = [];
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length)
      throw new Error('Не удалось прочитать SVG');
    const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(parseFloat);
    if (!root.hasAttribute('width') && vb.length === 4) root.setAttribute('width', vb[2]);
    if (!root.hasAttribute('height') && vb.length === 4) root.setAttribute('height', vb[3]);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-100000px;top:0;opacity:0;pointer-events:none;';
    const svg = document.importNode(root, true);
    host.appendChild(svg);
    document.body.appendChild(host);
    const contours = [];
    let texts = 0, uses = 0;
    try {
      const skip = 'defs,clipPath,mask,symbol,marker,pattern,metadata,title,desc,style';
      const els = svg.querySelectorAll('path,rect,circle,ellipse,line,polyline,polygon');
      texts = svg.querySelectorAll('text').length;
      uses = svg.querySelectorAll('use').length;
      for (const el of els) {
        if (el.closest(skip)) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none') continue;
        const m = el.getCTM();
        if (!m) continue;
        const sc = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
        const tol = tolMm / PX / sc;
        const polys = pathToPolys(parsePathData(shapeToPathData(el)), tol);
        for (const p of polys) {
          contours.push({
            closed: p.closed,
            pts: p.pts.map(([x, y]) => [(m.a * x + m.c * y + m.e) * PX, -(m.b * x + m.d * y + m.f) * PX])
          });
        }
      }
    } finally {
      document.body.removeChild(host);
    }
    if (texts) warnings.push('Текст в SVG пропущен (' + texts + ' шт.). Переведите текст в кривые в редакторе.');
    if (uses) warnings.push('Элементы <use> (клоны) пропущены: ' + uses + '. Разгруппируйте/отвяжите клоны в редакторе.');
    return { contours, warnings };
  }

  // ------------------------------------------------------------ PDF (pdf.js operator list)
  const PT = 25.4 / 72;

  async function readPdfVectors(page, OPS, tolMm) {
    const ol = await page.getOperatorList();
    const contours = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    let fill = [0, 0, 0];
    let pending = [];
    const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2],
      m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
    const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const strokeOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
    const fillOps = new Set([OPS.fill, OPS.eoFill]);
    for (let i = 0; i < ol.fnArray.length; i++) {
      const fn = ol.fnArray[i], args = ol.argsArray[i];
      if (fn === OPS.save) stack.push([ctm, fill]);
      else if (fn === OPS.restore) { const s = stack.pop(); if (s) { ctm = s[0]; fill = s[1]; } }
      else if (fn === OPS.transform) ctm = mul(args, ctm);
      else if (fn === OPS.paintFormXObjectBegin) { stack.push([ctm, fill]); if (args[0]) ctm = mul(args[0], ctm); }
      else if (fn === OPS.paintFormXObjectEnd) { const s = stack.pop(); if (s) { ctm = s[0]; fill = s[1]; } }
      else if (fn === OPS.setFillRGBColor) fill = [args[0], args[1], args[2]];
      else if (fn === OPS.constructPath) {
        const ops = args[0], co = args[1];
        const sc = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) || 1;
        const tol = tolMm / PT / sc;
        let cur = null, j = 0, x = 0, y = 0, sx = 0, sy = 0;
        const flush = () => { if (cur && cur.pts.length > 1) pending.push(cur); cur = null; };
        for (const op of ops) {
          if (op === OPS.moveTo) { flush(); x = co[j++]; y = co[j++]; sx = x; sy = y; cur = { pts: [ap(ctm, x, y)], closed: false }; }
          else if (op === OPS.lineTo) { x = co[j++]; y = co[j++]; if (!cur) cur = { pts: [ap(ctm, sx, sy)], closed: false }; cur.pts.push(ap(ctm, x, y)); }
          else if (op === OPS.curveTo || op === OPS.curveTo2 || op === OPS.curveTo3) {
            let c1, c2, e;
            if (op === OPS.curveTo) { c1 = [co[j], co[j + 1]]; c2 = [co[j + 2], co[j + 3]]; e = [co[j + 4], co[j + 5]]; j += 6; }
            else if (op === OPS.curveTo2) { c1 = [x, y]; c2 = [co[j], co[j + 1]]; e = [co[j + 2], co[j + 3]]; j += 4; }
            else { c1 = [co[j], co[j + 1]]; c2 = [co[j + 2], co[j + 3]]; e = [co[j + 2], co[j + 3]]; j += 4; }
            const tmp = [];
            flattenCubic([x, y], c1, c2, e, tol, tmp);
            if (!cur) cur = { pts: [ap(ctm, x, y)], closed: false };
            for (const p of tmp) cur.pts.push(ap(ctm, p[0], p[1]));
            x = e[0]; y = e[1];
          } else if (op === OPS.closePath) { if (cur) { cur.closed = true; flush(); } x = sx; y = sy; }
          else if (op === OPS.rectangle) {
            flush();
            const rx = co[j++], ry = co[j++], rw = co[j++], rh = co[j++];
            pending.push({ pts: [ap(ctm, rx, ry), ap(ctm, rx + rw, ry), ap(ctm, rx + rw, ry + rh), ap(ctm, rx, ry + rh)], closed: true });
            x = sx = rx; y = sy = ry;
          }
        }
        flush();
      } else if (strokeOps.has(fn) || fillOps.has(fn)) {
        const whiteFill = fillOps.has(fn) && fill[0] >= 250 && fill[1] >= 250 && fill[2] >= 250;
        if (!whiteFill) for (const p of pending) contours.push(p);
        if (fn === OPS.closeStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) pending.forEach(p => p.closed = true);
        pending = [];
      } else if (fn === OPS.endPath) pending = [];
    }
    for (const c of contours) c.pts = c.pts.map(([x, y]) => [x * PT, y * PT]);
    return contours;
  }

  // ------------------------------------------------------------ DXF reader
  const INSUNITS_MM = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0000254, 9: 0.0254, 10: 914.4, 14: 100 };

  function readDxf(text, tolMm) {
    const warnings = [];
    if (text.startsWith('AutoCAD Binary DXF')) throw new Error('Двоичный DXF не поддерживается. Сохраните его как ASCII DXF.');
    const lines = text.split(/\r\n|\r|\n/);
    const pairs = [];
    for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
    // sections
    let insunits = 0;
    const blocks = new Map();
    let entities = [];
    let i = 0;
    const readEntities = (stopAt) => {
      const list = [];
      let e = null;
      while (i < pairs.length) {
        const [c, v] = pairs[i];
        if (c === 0) {
          if (stopAt.includes(v)) break;
          e = { type: v, g: [] };
          list.push(e);
        } else if (e) e.g.push([c, v]);
        i++;
      }
      return list;
    };
    while (i < pairs.length) {
      const [c, v] = pairs[i];
      if (c === 0 && v === 'SECTION') {
        const name = pairs[i + 1] && pairs[i + 1][1];
        i += 2;
        if (name === 'HEADER') {
          while (i < pairs.length && !(pairs[i][0] === 0 && pairs[i][1] === 'ENDSEC')) {
            if (pairs[i][0] === 9 && pairs[i][1] === '$INSUNITS' && pairs[i + 1]) insunits = parseInt(pairs[i + 1][1], 10);
            i++;
          }
        } else if (name === 'BLOCKS') {
          const all = readEntities(['ENDSEC']);
          let cur = null;
          for (const e of all) {
            if (e.type === 'BLOCK') { cur = { name: gv(e, 2), base: [gf(e, 10), gf(e, 20)], ents: [] }; blocks.set(cur.name, cur); }
            else if (e.type === 'ENDBLK') cur = null;
            else if (cur) cur.ents.push(e);
          }
        } else if (name === 'ENTITIES') {
          entities = readEntities(['ENDSEC']);
        }
        continue;
      }
      i++;
    }
    let toMm = 1;
    if (!insunits) warnings.push('В DXF не указаны единицы, считаем, что это миллиметры.');
    else if (INSUNITS_MM[insunits]) toMm = INSUNITS_MM[insunits];
    else warnings.push('Неизвестные единицы DXF ($INSUNITS=' + insunits + '), считаем мм.');
    const tol = tolMm / toMm;
    const skipped = {};
    const out = [];
    convertEntities(entities, [1, 0, 0, 1, 0, 0], 0);
    function convertEntities(list, m, depth) {
      // group POLYLINE + VERTEX... + SEQEND
      for (let k = 0; k < list.length; k++) {
        const e = list[k];
        if (e.type === 'POLYLINE') {
          const verts = [];
          while (k + 1 < list.length && list[k + 1].type === 'VERTEX') verts.push(list[++k]);
          if (k + 1 < list.length && list[k + 1].type === 'SEQEND') k++;
          e.verts = verts;
        }
        if (e.type === 'VERTEX' || e.type === 'SEQEND') continue;
        if (e.type === 'INSERT') {
          const b = blocks.get(gv(e, 2));
          if (!b || depth > 8) { skipped.INSERT = (skipped.INSERT || 0) + 1; continue; }
          const sx = gf(e, 41, 1), sy = gf(e, 42, 1), rot = gf(e, 50) * Math.PI / 180;
          const ix = gf(e, 10), iy = gf(e, 20);
          const cr = Math.cos(rot), sr = Math.sin(rot);
          // local: translate(-base) -> scale -> rotate -> translate(insert)
          const loc = [sx * cr, sx * sr, -sy * sr, sy * cr, 0, 0];
          loc[4] = -b.base[0] * loc[0] - b.base[1] * loc[2] + ix;
          loc[5] = -b.base[0] * loc[1] - b.base[1] * loc[3] + iy;
          if (gf(e, 230, 1) < 0) { loc[0] = -loc[0]; loc[2] = -loc[2]; loc[4] = -loc[4]; }
          convertEntities(b.ents, mulM(loc, m), depth + 1);
          continue;
        }
        const polys = entityToPolys(e, tol);
        if (polys === null) { skipped[e.type] = (skipped[e.type] || 0) + 1; continue; }
        const mirror = gf(e, 230, 1) < 0 && ['ARC', 'CIRCLE', 'LWPOLYLINE', 'ELLIPSE'].includes(e.type);
        for (const p of polys) {
          out.push({
            closed: p.closed,
            pts: p.pts.map(([x, y]) => { if (mirror) x = -x; return [(m[0] * x + m[2] * y + m[4]) * toMm, (m[1] * x + m[3] * y + m[5]) * toMm]; })
          });
        }
      }
    }
    const sk = Object.entries(skipped);
    if (sk.length) warnings.push('Пропущены объекты, не являющиеся линиями реза: ' + sk.map(([k, v]) => k + '×' + v).join(', ') + '.');
    return { contours: out, warnings };
  }

  function mulM(m, n) {
    return [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2],
      m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
  }
  function gv(e, code) { const p = e.g.find(q => q[0] === code); return p ? p[1] : undefined; }
  function gf(e, code, def) { const v = gv(e, code); return v === undefined ? (def || 0) : parseFloat(v); }
  function gall(e, code) { return e.g.filter(q => q[0] === code).map(q => parseFloat(q[1])); }

  function circlePts(cx, cy, r, a0, a1, tol, closedFull) {
    const sweep = a1 - a0;
    const n = arcSteps(r, sweep, tol);
    const pts = [];
    const last = closedFull ? n - 1 : n;
    for (let i = 0; i <= last; i++) {
      const t = a0 + sweep * i / n;
      pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
    }
    return pts;
  }

  function bulgePolyline(verts, closed, tol) {
    // verts: [[x,y,bulge]]
    const pts = [];
    const n = verts.length;
    for (let i = 0; i < n; i++) {
      const [x1, y1, b] = verts[i];
      pts.push([x1, y1]);
      if (!closed && i === n - 1) break;
      const [x2, y2] = verts[(i + 1) % n];
      if (b && Math.abs(b) > 1e-9) {
        const theta = 4 * Math.atan(b);
        const c = Math.hypot(x2 - x1, y2 - y1);
        if (c < 1e-12) continue;
        const r = c / (2 * Math.sin(Math.abs(theta) / 2));
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const h = Math.sqrt(Math.max(0, r * r - c * c / 4)) * (Math.abs(theta) > Math.PI ? -1 : 1);
        const ux = -(y2 - y1) / c, uy = (x2 - x1) / c;
        const s = b > 0 ? 1 : -1;
        const cx = mx + s * h * ux, cy = my + s * h * uy;
        const a0 = Math.atan2(y1 - cy, x1 - cx);
        const seg = circlePts(cx, cy, r, a0, a0 + theta, tol, false);
        for (let k = 1; k < seg.length - 1; k++) pts.push(seg[k]);
      }
    }
    return pts;
  }

  function entityToPolys(e, tol) {
    switch (e.type) {
      case 'LINE': return [{ pts: [[gf(e, 10), gf(e, 20)], [gf(e, 11), gf(e, 21)]], closed: false }];
      case 'CIRCLE': return [{ pts: circlePts(gf(e, 10), gf(e, 20), gf(e, 40), 0, 2 * Math.PI, tol, true), closed: true }];
      case 'ARC': {
        let a0 = gf(e, 50) * Math.PI / 180, a1 = gf(e, 51) * Math.PI / 180;
        while (a1 <= a0) a1 += 2 * Math.PI;
        return [{ pts: circlePts(gf(e, 10), gf(e, 20), gf(e, 40), a0, a1, tol, false), closed: false }];
      }
      case 'LWPOLYLINE': {
        const verts = [];
        for (const [c, v] of e.g) {
          if (c === 10) verts.push([parseFloat(v), 0, 0]);
          else if (c === 20 && verts.length) verts[verts.length - 1][1] = parseFloat(v);
          else if (c === 42 && verts.length) verts[verts.length - 1][2] = parseFloat(v);
        }
        const closed = (gf(e, 70) & 1) === 1;
        return [{ pts: bulgePolyline(verts, closed, tol), closed }];
      }
      case 'POLYLINE': {
        const fl = gf(e, 70);
        if (fl & (16 | 64)) return null; // meshes
        const verts = (e.verts || []).filter(v => !(gf(v, 70) & 16)).map(v => [gf(v, 10), gf(v, 20), gf(v, 42)]);
        const closed = (fl & 1) === 1;
        return [{ pts: bulgePolyline(verts, closed, tol), closed }];
      }
      case 'ELLIPSE': {
        const cx = gf(e, 10), cy = gf(e, 20), mx = gf(e, 11), my = gf(e, 21), ratio = gf(e, 40, 1);
        let t0 = gf(e, 41), t1 = gf(e, 42, 2 * Math.PI);
        while (t1 <= t0) t1 += 2 * Math.PI;
        const full = Math.abs(t1 - t0 - 2 * Math.PI) < 1e-6;
        const R = Math.hypot(mx, my), ang = Math.atan2(my, mx);
        const n = arcSteps(R, t1 - t0, tol);
        const pts = [];
        for (let i = 0; i <= (full ? n - 1 : n); i++) {
          const t = t0 + (t1 - t0) * i / n;
          const px = R * Math.cos(t), py = R * ratio * Math.sin(t);
          pts.push([cx + px * Math.cos(ang) - py * Math.sin(ang), cy + px * Math.sin(ang) + py * Math.cos(ang)]);
        }
        return [{ pts, closed: full }];
      }
      case 'SPLINE': {
        const deg = gf(e, 71, 3);
        const knots = gall(e, 40);
        const cx = gall(e, 10), cy = gall(e, 20), w = gall(e, 41);
        const closed = (gf(e, 70) & 1) === 1;
        if (cx.length > deg && knots.length === cx.length + deg + 1) {
          const ctrl = cx.map((x, k) => [x, cy[k], w.length === cx.length ? w[k] : 1]);
          const pts = evalSpline(deg, knots, ctrl, tol);
          return [{ pts, closed: closed || dist(pts[0], pts[pts.length - 1]) < 1e-9 }];
        }
        const fx = gall(e, 11), fy = gall(e, 21);
        if (fx.length >= 2) return [{ pts: catmullRom(fx.map((x, k) => [x, fy[k]]), closed, tol), closed }];
        return null;
      }
    }
    return null;
  }

  /** Smooth curve through fit points (used when a SPLINE has no control points). */
  function catmullRom(P, closed, tol) {
    if (P.length < 3) return P;
    const n = P.length, out = [P[0]];
    const get = (i) => closed ? P[(i + n) % n] : P[Math.max(0, Math.min(n - 1, i))];
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      flattenCubic(p1, c1, c2, p2, tol, out);
    }
    if (closed) out.pop();
    return out;
  }

  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

  function evalSpline(p, U, P, tol) {
    const n = P.length - 1;
    const lo = U[p], hi = U[n + 1];
    let len = 0;
    for (let i = 1; i < P.length; i++) len += dist(P[i], P[i - 1]);
    const N = Math.min(4000, Math.max(16, Math.ceil(Math.sqrt(len / Math.max(tol, 1e-6)) * 3 * P.length / Math.max(1, P.length - p))));
    const pts = [];
    for (let s = 0; s <= N; s++) {
      const t = lo + (hi - lo) * s / N;
      let k = p;
      while (k < n && U[k + 1] <= t) k++;
      if (t >= hi) { k = n; while (k > p && U[k] >= hi) k--; }
      const d = [];
      for (let j = 0; j <= p; j++) { const q = P[k - p + j]; d.push([q[0] * q[2], q[1] * q[2], q[2]]); }
      for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
        const i = k - p + j;
        const den = U[i + p - r + 1] - U[i];
        const a = den === 0 ? 0 : (t - U[i]) / den;
        for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
      }
      pts.push([d[p][0] / d[p][2], d[p][1] / d[p][2]]);
    }
    return pts;
  }

  // ------------------------------------------------------------ DXF writer (R12, AC1009)
  function writeDxf(contours, layer) {
    layer = layer || 'CUT';
    const L = [];
    const g = (c, v) => { L.push(String(c)); L.push(String(v)); };
    const f = (x) => (Math.abs(x) < 5e-7 ? 0 : x).toFixed(6).replace(/\.?0+$/, '') || '0';
    const [x0, y0, x1, y1] = bbox(contours);
    g(0, 'SECTION'); g(2, 'HEADER');
    g(9, '$ACADVER'); g(1, 'AC1009');
    g(9, '$INSBASE'); g(10, 0); g(20, 0); g(30, 0);
    g(9, '$EXTMIN'); g(10, f(x0)); g(20, f(y0)); g(30, 0);
    g(9, '$EXTMAX'); g(10, f(x1)); g(20, f(y1)); g(30, 0);
    g(9, '$LIMMIN'); g(10, f(x0)); g(20, f(y0));
    g(9, '$LIMMAX'); g(10, f(x1)); g(20, f(y1));
    g(0, 'ENDSEC');
    g(0, 'SECTION'); g(2, 'TABLES');
    g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 1);
    g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, '0.0');
    g(0, 'ENDTAB');
    g(0, 'TABLE'); g(2, 'LAYER'); g(70, 2);
    g(0, 'LAYER'); g(2, '0'); g(70, 0); g(62, 7); g(6, 'CONTINUOUS');
    g(0, 'LAYER'); g(2, layer); g(70, 0); g(62, 1); g(6, 'CONTINUOUS');
    g(0, 'ENDTAB');
    g(0, 'ENDSEC');
    g(0, 'SECTION'); g(2, 'BLOCKS'); g(0, 'ENDSEC');
    g(0, 'SECTION'); g(2, 'ENTITIES');
    for (const c of contours) {
      if (c.pts.length < 2) continue;
      g(0, 'POLYLINE'); g(8, layer); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, c.closed ? 1 : 0);
      for (const p of c.pts) { g(0, 'VERTEX'); g(8, layer); g(10, f(p[0])); g(20, f(p[1])); g(30, 0); }
      g(0, 'SEQEND'); g(8, layer);
    }
    g(0, 'ENDSEC');
    g(0, 'EOF');
    return L.join('\r\n') + '\r\n';
  }

  // ------------------------------------------------------------ DXF writer (R2000, AC1015)
  // Uses a reference R2000 document generated by ezdxf (web/make_template.py):
  // all tables/objects come from it, we only add LWPOLYLINE entities.
  function fnum(x) {
    if (Math.abs(x) < 5e-7) x = 0;
    let t = x.toFixed(6).replace(/0+$/, '');
    if (t.endsWith('.')) t += '0';
    return t;
  }

  function writeDxf2000(contours, template, layer) {
    layer = layer || 'CUT';
    const head = template.slice(0, template.indexOf('\n'));
    const meta = /OWNER=(\w+);SEED=(\w+)/.exec(head);
    if (!meta) throw new Error('bad DXF template');
    const owner = meta[1];
    let h = parseInt(meta[2], 16);
    const L = [];
    const g = (c, v) => { L.push(String(c).padStart(3, ' ')); L.push(String(v)); };
    for (const c of contours) {
      if (c.pts.length < 2) continue;
      g(0, 'LWPOLYLINE'); g(5, (h++).toString(16).toUpperCase()); g(330, owner);
      g(100, 'AcDbEntity'); g(8, layer); g(100, 'AcDbPolyline');
      g(90, c.pts.length); g(70, c.closed ? 1 : 0);
      for (const p of c.pts) { g(10, fnum(p[0])); g(20, fnum(p[1])); }
    }
    const [x0, y0, x1, y1] = contours.length ? bbox(contours) : [0, 0, 0, 0];
    let out = template.slice(template.indexOf('\n') + 1)
      .replace('@@HANDSEED@@', h.toString(16).toUpperCase())
      .replace('@@EXTMIN_X@@', fnum(x0)).replace('@@EXTMIN_Y@@', fnum(y0))
      .replace('@@EXTMAX_X@@', fnum(x1)).replace('@@EXTMAX_Y@@', fnum(y1));
    out = out.replace('@@ENTITIES@@\n', L.length ? L.join('\n') + '\n' : '');
    return out.replace(/\r?\n/g, '\r\n');
  }

  // ------------------------------------------------------------ pipeline
  function signature(c) {
    const r = c.pts.map(p => Math.round(p[0] * 100) + ':' + Math.round(p[1] * 100)).sort();
    return (c.closed ? 'c' : 'o') + r.length + '|' + r.join(';');
  }

  /** Cleanup + sizing. Mutates and returns {contours, warnings, stats}. */
  function finish(contours, warnings, o) {
    let dups = 0, tiny = 0;
    const seen = new Set();
    contours = contours.filter(c => {
      if (c.pts.length < 2) return false;
      const k = signature(c);
      if (seen.has(k)) { dups++; return false; }
      seen.add(k); return true;
    });
    contours = joinOpen(contours, o.joinMm);
    contours = contours.filter(c => {
      c.pts = simplify(c.pts, o.toleranceMm / 4, c.closed);
      if (c.closed && c.pts.length < 3) c.closed = false;
      if (c.pts.length < 2 || polyLength(c.pts, c.closed) < Math.max(o.minLengthMm || 0, 1e-6)) { tiny++; return false; }
      return true;
    });
    if (dups) warnings.push('Удалено дублирующихся контуров: ' + dups + '.');
    if (tiny) warnings.push('Удалено слишком коротких элементов: ' + tiny + '.');
    // sizing
    let [x0, y0, x1, y1] = bbox(contours);
    const w = x1 - x0, h = y1 - y0;
    let k = 1;
    if (o.widthMm && w > 0) k = o.widthMm / w;
    else if (o.heightMm && h > 0) k = o.heightMm / h;
    k *= o.scale || 1;
    transformAll(contours, p => [(p[0] - x0) * k, (p[1] - y0) * k]);
    if (o.mirror) transformAll(contours, p => [w * k - p[0], p[1]]);
    const open = contours.filter(c => !c.closed).length;
    if (open) warnings.push('Незамкнутых контуров: ' + open + ' (красные на превью). Увеличьте «Склейку концов», если это разрывы.');
    [x0, y0, x1, y1] = bbox(contours);
    const stats = {
      contours: contours.length, open, closed: contours.length - open,
      width: x1 - x0, height: y1 - y0,
      cutLength: contours.reduce((s, c) => s + polyLength(c.pts, c.closed), 0),
      vertices: contours.reduce((s, c) => s + c.pts.length, 0)
    };
    return { contours, warnings, stats };
  }

  global.Cut2DXF = {
    traceGray, readDpi, readSvg, readPdfVectors, readDxf, writeDxf, writeDxf2000, finish,
    parsePathData, pathToPolys, polyArea, polyLength, bbox, simplify, joinOpen
  };
})(typeof window !== 'undefined' ? window : globalThis);
