// 几何计算。浏览器和 Node 共用，不能依赖任何 Node 模块。

export function rotate([x, y], deg) {
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [x * c - y * s, x * s + y * c];
}

export function bbox(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function inPolygon([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function distToSegment([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function circle(cx, cy, r, n = 32) {
  return Array.from({ length: n }, (_, i) => [cx + r * Math.cos(2 * Math.PI * i / n), cy + r * Math.sin(2 * Math.PI * i / n)]);
}

/** 从 a 到 b、圆心角为 deg（逆时针为正）的圆弧，不含起点。 */
export function arcPoints(a, b, deg) {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy), t = deg * Math.PI / 180;
  if (!d || Math.abs(t) < 1e-6) return [b];
  const k = 1 / (2 * Math.tan(t / 2));
  const cx = (a[0] + b[0]) / 2 - dy * k, cy = (a[1] + b[1]) / 2 + dx * k;
  const n = Math.max(2, Math.ceil(Math.abs(deg) / 10)), out = [];
  for (let i = 1; i <= n; i++) {
    const [rx, ry] = rotate([a[0] - cx, a[1] - cy], deg * i / n);
    out.push([cx + rx, cy + ry]);
  }
  return out;
}

/** 把工程里的 path 编码展开成一个或多个折线。 */
export function flattenPath(path) {
  if (!Array.isArray(path) || !path.length) return [];
  if (Array.isArray(path[0])) return path.flatMap(flattenPath);
  if (path[0] === 'R') {
    const [, x, y, w, h, rot = 0] = path; // 锚点在左上角，向下延伸
    return [[[0, 0], [w, 0], [w, -h], [0, -h]].map(p => rotate(p, rot)).map(([a, b]) => [x + a, y + b])];
  }
  if (path[0] === 'CIRCLE') return [circle(path[1], path[2], path[3])];
  const pts = [[path[0], path[1]]];
  let mode = 'L';
  for (let i = 2; i < path.length;) {
    if (typeof path[i] === 'string') { mode = path[i++]; continue; }
    if (mode === 'ARC' || mode === 'CARC') {
      pts.push(...arcPoints(pts.at(-1), [path[i + 1], path[i + 2]], path[i])); i += 3;
    } else if (mode === 'C') {
      const [p0, c1, c2, p3] = [pts.at(-1), [path[i], path[i + 1]], [path[i + 2], path[i + 3]], [path[i + 4], path[i + 5]]];
      for (let k = 1; k <= 12; k++) {
        const t = k / 12, u = 1 - t;
        pts.push([0, 1].map(a => u ** 3 * p0[a] + 3 * u * u * t * c1[a] + 3 * u * t * t * c2[a] + t ** 3 * p3[a]));
      }
      i += 6;
    } else { pts.push([path[i], path[i + 1]]); i += 2; }
  }
  return [pts];
}

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-9) throw new Error('定位点太靠近或在一条直线上，请重新点');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** 求单应矩阵：把 from 平面映射到 to 平面。至少 4 对点，多于 4 对取最小二乘。 */
export function homography(from, to) {
  if (from.length < 4 || from.length !== to.length) throw new Error('至少需要 4 对定位点');
  const norm = pts => {
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const d = pts.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / pts.length || 1;
    return { mx, my, k: Math.SQRT2 / d };
  };
  const f = norm(from), t = norm(to), AtA = Array.from({ length: 8 }, () => Array(8).fill(0)), Atb = Array(8).fill(0);
  from.forEach((p, i) => {
    const x = (p[0] - f.mx) * f.k, y = (p[1] - f.my) * f.k, u = (to[i][0] - t.mx) * t.k, v = (to[i][1] - t.my) * t.k;
    for (const [row, b] of [[[x, y, 1, 0, 0, 0, -u * x, -u * y], u], [[0, 0, 0, x, y, 1, -v * x, -v * y], v]]) {
      for (let a = 0; a < 8; a++) { Atb[a] += row[a] * b; for (let c = 0; c < 8; c++) AtA[a][c] += row[a] * row[c]; }
    }
  });
  const h = [...solve(AtA, Atb), 1];
  const N = [f.k, 0, -f.k * f.mx, 0, f.k, -f.k * f.my, 0, 0, 1], T = [1 / t.k, 0, t.mx, 0, 1 / t.k, t.my, 0, 0, 1];
  return mul(mul(T, h), N);
}

export function mul(a, b) {
  const o = Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return o;
}

export function project(H, [x, y]) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export function inverse([a, b, c, d, e, f, g, h, i]) {
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, t = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / t);
}
