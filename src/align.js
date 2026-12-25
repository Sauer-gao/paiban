// 自动定位：在照片里找到板子，算出“板子坐标 → 照片像素”的单应矩阵。浏览器和 Node 共用。
//
// 做法：先按工程画一张“哪里该露出阻焊”的样板（焊盘、丝印、孔不是阻焊，元件本体不确定），
// 再把照片换算成“每个像素像不像阻焊颜色”，让两张图对上。只看阻焊，所以少焊几个元件不影响定位。
import { bbox, homography, mul, project } from './geom.js';
import { colorDist, componentBox, mainColors, toLab } from './inspect.js';

/** 缩小图片（取平均）。返回的 k 是新尺寸 / 原尺寸。 */
export function shrink(img, max) {
  const k = Math.min(1, max / Math.max(img.width, img.height)), w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
  if (k === 1) return { ...img, k };
  const sum = new Float32Array(w * h * 4), data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0, i = 0; y < img.height; y++) {
    const ty = Math.min(h - 1, (y * k) | 0) * w;
    for (let x = 0; x < img.width; x++, i += 4) {
      const t = (ty + Math.min(w - 1, (x * k) | 0)) * 4;
      sum[t] += img.data[i]; sum[t + 1] += img.data[i + 1]; sum[t + 2] += img.data[i + 2]; sum[t + 3]++;
    }
  }
  for (let t = 0; t < sum.length; t += 4) { const n = sum[t + 3] || 1; data[t] = sum[t] / n; data[t + 1] = sum[t + 1] / n; data[t + 2] = sum[t + 2] / n; data[t + 3] = 255; }
  return { data, width: w, height: h, k };
}

function fillPolygon(w, h, pts, put) {
  const b = bbox(pts);
  for (let y = Math.max(0, Math.floor(b.minY)); y <= Math.min(h - 1, Math.ceil(b.maxY)); y++) {
    const xs = [], cy = y + 0.5;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [x0, y0] = pts[j], [x1, y1] = pts[i];
      if ((y0 > cy) !== (y1 > cy)) xs.push(x0 + (cy - y0) / (y1 - y0) * (x1 - x0));
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.ceil(xs[i] - 0.5)); x <= Math.min(w - 1, xs[i + 1] - 0.5); x++) put(y * w + x);
  }
}

function strokeLine(w, h, pts, width, put) {
  const r = Math.max(width / 2, 0.6);
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / d * r, uy = (b[1] - a[1]) / d * r;
    fillPolygon(w, h, [[a[0] - ux - uy, a[1] - uy + ux], [b[0] + ux - uy, b[1] + uy + ux], [b[0] + ux + uy, b[1] + uy - ux], [a[0] - ux + uy, a[1] - uy - ux]], put);
  }
}

/** 把零散的板框线段接成一个闭合轮廓；接不上就用外接矩形。 */
export function outlineOf(board) {
  const { minX, minY, maxX, maxY } = board.box, rect = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 2, left = board.edges.filter(e => e.length > 1).map(e => [...e]), loops = [];
  while (left.length) {
    const loop = left.shift();
    for (let hit = true; hit && !near(loop[0], loop.at(-1));) {
      hit = false;
      for (let i = 0; i < left.length; i++) {
        const e = left[i], end = loop.at(-1);
        if (near(e[0], end)) loop.push(...e.slice(1)); else if (near(e.at(-1), end)) loop.push(...e.reverse().slice(1)); else continue;
        left.splice(i, 1); hit = true; break;
      }
    }
    if (loop.length > 2 && near(loop[0], loop.at(-1))) loops.push(loop);
  }
  const size = l => { const b = bbox(l); return (b.maxX - b.minX) * (b.maxY - b.minY); };
  const outer = loops.sort((a, b) => size(b) - size(a))[0];
  return outer && size(outer) > 0.9 * size(rect) ? { outer, holes: loops.slice(1) } : { outer: rect, holes: [] };
}

/** 画样板。T：1 该是阻焊，0 该不是；W：可信程度，0 表示不参与比较。坐标用归一化后的 [-1, 1]。 */
function makeTemplate(board, side, size) {
  const { minX, minY, maxX, maxY } = board.box, cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, R = Math.max(maxX - minX, maxY - minY) / 2, pad = 1.08;
  const w = Math.round(size * Math.max(0.25, (maxX - minX) / (2 * R) + pad - 1)), h = Math.round(size * Math.max(0.25, (maxY - minY) / (2 * R) + pad - 1)), s = size / (2 * R);
  const px = ([x, y]) => [(x - cx) * s + w / 2, (y - cy) * s + h / 2];
  const T = new Float32Array(w * h), W = new Float32Array(w * h).fill(0.5), mil = s, { outer, holes } = outlineOf(board);
  const set = (t, k) => i => { T[i] = t; W[i] = k; }, poly = (p, f) => fillPolygon(w, h, p.map(px), f), line = (p, width, f) => strokeLine(w, h, p.map(px), width * mil, f);
  poly(outer, set(1, 1)); holes.forEach(l => poly(l, set(0, 0.5)));
  line([...outer, outer[0]], 14, set(0, 0)); // 板边有倒角和毛边，不比
  const layer = side === 'bottom' ? 2 : 1, dot = (c, r, f) => poly(Array.from({ length: 12 }, (_, i) => [c[0] + r * Math.cos(i * Math.PI / 6), c[1] + r * Math.sin(i * Math.PI / 6)]), f);
  board.vias.forEach(v => dot(v.center, v.r + 2, set(0, 0)));
  board.texts[side].forEach(t => poly(t, set(0, 0)));
  for (const a of board.art[side]) if (a.points.length > 3) poly(a.points, set(0, 0)); // 图案内部可能实心也可能空心
  for (const a of board.art[side]) line(a.points, a.width, set(0, 1));
  const mine = board.components.filter(c => c.side === side), parts = mine.filter(c => !c.skip);
  for (const c of parts) { const b = componentBox(c), m = 6; poly([[b.minX - m, b.minY - m], [b.maxX + m, b.minY - m], [b.maxX + m, b.maxY + m], [b.minX - m, b.maxY + m]], set(0, 0)); }
  mine.forEach(c => c.silk.forEach(l => line(l.points, l.width, set(0, 0.6))));
  board.components.forEach(c => c.pads.forEach(p => { if (c.side === side || p.hole) poly(p.poly, set(0, 1)); }));
  return { T, W, w, h, toUnit: [1 / (s * R), 0, -w / 2 / (s * R), 0, 1 / (s * R), -h / 2 / (s * R), 0, 0, 1], cx, cy, R, layer };
}

function blur(src, w, h, r) {
  if (r < 1) return src;
  let a = src; const n = 2 * r + 1;
  for (let pass = 0; pass < 2; pass++) for (const [len, count, step, jump] of [[w, h, 1, w], [h, w, w, 1]]) {
    const out = new Float32Array(a.length);
    for (let k = 0; k < count; k++) {
      const o = k * jump; let s = 0;
      for (let i = -r; i <= r; i++) s += a[o + Math.max(0, Math.min(len - 1, i)) * step];
      for (let i = 0; i < len; i++) { out[o + i * step] = s / n; s += a[o + Math.min(len - 1, i + r + 1) * step] - a[o + Math.max(0, i - r) * step]; }
    }
    a = out;
  }
  return a;
}

/** 把相似度图按 H 摆成样板的样子。 */
function warp(map, H, t) {
  const M = mul(H, t.toUnit), out = new Float32Array(t.w * t.h), { data, width: W, height: h } = map;
  for (let y = 0, i = 0; y < t.h; y++) for (let x = 0; x < t.w; x++, i++) {
    const k = M[6] * (x + 0.5) + M[7] * (y + 0.5) + M[8], u = (M[0] * (x + 0.5) + M[1] * (y + 0.5) + M[2]) / k - 0.5, v = (M[3] * (x + 0.5) + M[4] * (y + 0.5) + M[5]) / k - 0.5;
    if (!(k > 0) || u < 0 || v < 0 || u >= W - 1 || v >= h - 1) continue; // 照片外面按“不是阻焊”算
    const x0 = u | 0, y0 = v | 0, a = u - x0, b = v - y0, j = y0 * W + x0;
    out[i] = (data[j] * (1 - a) + data[j + 1] * a) * (1 - b) + (data[j + W] * (1 - a) + data[j + W + 1] * a) * b;
  }
  return out;
}

function masked(a, t, r) {
  const p = new Float32Array(a.length); for (let i = 0; i < a.length; i++) p[i] = a[i] * t.W[i];
  const q = blur(p, t.w, t.h, r), out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = t.BW[r][i] > 0.05 ? q[i] / t.BW[r][i] : 0;
  return out;
}
function prepare(t, radii) { t.BW = {}; t.BT = {}; for (const r of radii) { t.BW[r] = blur(t.W, t.w, t.h, r); t.BT[r] = masked(t.T, t, r); } return t; }

function correlation(a, b, W) {
  let n = 0, sa = 0, sb = 0; for (let i = 0; i < a.length; i++) { n += W[i]; sa += W[i] * a[i]; sb += W[i] * b[i]; }
  const ma = sa / n, mb = sb / n; let c = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i++) { const p = a[i] - ma, q = b[i] - mb; c += W[i] * p * q; va += W[i] * p * p; vb += W[i] * q * q; }
  return va && vb ? c / Math.sqrt(va * vb) : 0;
}
const scoreAt = (map, H, t, r) => correlation(t.BT[r], masked(warp(map, H, t), t, r), t.W);

function solveSym(A, b, n) {
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  for (let r = n - 1; r >= 0; r--) { for (let k = r + 1; k < n; k++) b[r] -= A[r][k] * b[k]; b[r] /= A[r][r]; }
  return b;
}

/** 细调：反复求一个小的单应修正，使照片和样板的差最小。 */
function refine(map, H, t, r, steps) {
  const { w, h, W } = t, T = t.BT[r], kx = t.toUnit[0]; let best = { H, s: scoreAt(map, H, t, r) };
  for (let it = 0; it < steps; it++) {
    const L = masked(warp(map, H, t), t, r); let n = 0, sl = 0, st = 0, slt = 0, stt = 0;
    for (let i = 0; i < L.length; i++) { n += W[i]; sl += W[i] * L[i]; st += W[i] * T[i]; slt += W[i] * L[i] * T[i]; stt += W[i] * T[i] * T[i]; }
    const g = (slt - sl * st / n) / (stt - st * st / n || 1); if (!(g > 0.02)) break;
    const o = (sl - g * st) / n, A = Array.from({ length: 8 }, () => new Float64Array(8)), b = new Float64Array(8), J = new Float64Array(8);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, k = W[i]; if (!k) continue;
      const gx = (L[i + 1] - L[i - 1]) / 2 / kx, gy = (L[i + w] - L[i - w]) / 2 / kx, e = g * T[i] + o - L[i];
      const X = kx * (x + 0.5) + t.toUnit[2], Y = kx * (y + 0.5) + t.toUnit[5], q = -(gx * X + gy * Y);
      J[0] = gx * X; J[1] = gx * Y; J[2] = gx; J[3] = gy * X; J[4] = gy * Y; J[5] = gy; J[6] = q * X; J[7] = q * Y;
      for (let a = 0; a < 8; a++) { const v = k * J[a]; b[a] += v * e; for (let c = a; c < 8; c++) A[a][c] += v * J[c]; }
    }
    let trace = 0; for (let a = 0; a < 8; a++) trace += A[a][a];
    for (let a = 0; a < 8; a++) { for (let c = 0; c < a; c++) A[a][c] = A[c][a]; A[a][a] += 1e-3 * trace / 8 + 1e-9; }
    const d = solveSym(A, b, 8); if (!d) break;
    const big = Math.max(...d.map(Math.abs)), lim = 0.08, f = big > lim ? lim / big : 1;
    H = mul(H, [1 + f * d[0], f * d[1], f * d[2], f * d[3], 1 + f * d[4], f * d[5], f * d[6], f * d[7], 1]);
    const s = scoreAt(map, H, t, r); if (s > best.s) best = { H, s };
    if (big < 2e-4) break;
  }
  return best;
}

/** 整张图的 Lab 颜色。先按每通道 64 级做一张对照表，大图也能很快算完。 */
let labTable;
function labImage(img) {
  if (!labTable) {
    labTable = new Float32Array(64 ** 3 * 3);
    for (let i = 0; i < 64 ** 3; i++) labTable.set(toLab([(i >> 12) * 4 + 2, (i >> 6 & 63) * 4 + 2, (i & 63) * 4 + 2]), i * 3);
  }
  const n = img.width * img.height, out = new Float32Array(n * 3), d = img.data;
  for (let i = 0; i < n; i++) { const k = ((d[i * 4] >> 2) << 12 | (d[i * 4 + 1] >> 2) << 6 | d[i * 4 + 2] >> 2) * 3; out[i * 3] = labTable[k]; out[i * 3 + 1] = labTable[k + 1]; out[i * 3 + 2] = labTable[k + 2]; }
  return out;
}
const labAt = (lab, i) => [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
/** 每个像素到最近一种颜色的距离，和 colorDist 同一把尺子。 */
function nearest(lab, colors, each) {
  for (let i = 0, n = lab.length / 3; i < n; i++) {
    let best = Infinity, which = 0;
    for (let k = 0; k < colors.length; k++) {
      const c = colors[k].lab, a = 0.6 * (lab[i * 3] - c[0]), b = lab[i * 3 + 1] - c[1], e = lab[i * 3 + 2] - c[2], d = (a * a + b * b + e * e) * (colors[k].inv ?? 1);
      if (d < best) { best = d; which = k; }
    }
    each(i, best, which);
  }
}

/** 找出可能是板子的几块区域：一类是“和照片四边的颜色不同”，一类是“同一种颜色连成的一大片”。 */
function silhouettes(img) {
  const lab = labImage(img), { width: w, height: h } = img, rim = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) rim.push(labAt(lab, y * w + x));
  const bg = mainColors(rim, 4, 0.08).map(c => ({ lab: c.lab })), away = new Float32Array(w * h), masks = [];
  nearest(lab, bg, (i, d) => { away[i] = Math.sqrt(d); });
  for (const limit of [10, 18, 30]) masks.push(Uint8Array.from(away, d => d > limit ? 1 : 0));
  const some = []; for (let i = 0; i < w * h; i += 17) some.push(labAt(lab, i));
  for (const c of mainColors(some, 6, 0.04)) { const m = new Uint8Array(w * h), lim = Math.max(10, 2 * c.spread) ** 2; nearest(lab, [{ lab: c.lab }], (i, d) => { m[i] = d < lim ? 1 : 0; }); masks.push(m); }
  return masks.map(m => biggestBlob(m, w, h)).filter(b => b && b.area > 0.03 * w * h && b.area < 0.98 * w * h);
}

function biggestBlob(mask, w, h) {
  const grown = blur(Float32Array.from(mask), w, h, 1), on = i => grown[i] > 0.45, seen = new Int32Array(w * h); let best = null, id = 0;
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || !on(s)) continue;
    const list = [s]; seen[s] = ++id;
    for (let k = 0; k < list.length; k++) {
      const i = list[k], x = i % w;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && !seen[j] && on(j)) { seen[j] = id; list.push(j); }
    }
    if (!best || list.length > best.list.length) best = { list, id };
  }
  if (!best) return null;
  const hull = convexHull(best.list.map(i => [i % w + 0.5, ((i / w) | 0) + 0.5]));
  return { hull, area: Math.abs(polyArea(hull)) };
}

const polyArea = p => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j][0] * p[i][1] - p[i][0] * p[j][1]; return s / 2; };
export function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]), turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), half = list => {
    const s = []; for (const q of list) { while (s.length > 1 && turn(s.at(-2), s.at(-1), q) <= 0) s.pop(); s.push(q); } s.pop(); return s;
  };
  return p.length < 3 ? p : [...half(p), ...half(p.reverse())];
}

/** 凸多边形简化成四边形：每次去掉一条边、延长两侧邻边，挑面积增加最少的。圆角会自然还原成尖角。 */
function toQuad(hull) {
  let p = hull;
  const meet = (a, b, c, d) => {
    const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]], k = r[0] * s[1] - r[1] * s[0]; if (Math.abs(k) < 1e-9) return null;
    const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / k; return t > 1 - 1e-9 ? [a[0] + t * r[0], a[1] + t * r[1]] : null;
  };
  while (p.length > 4) {
    let best = null; const n = p.length;
    for (let i = 0; i < n; i++) {
      const a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n], d = p[(i + 2) % n], x = meet(a, b, d, c); if (!x) continue;
      const back = meet(d, c, a, b); if (!back) continue;
      const add = Math.abs(polyArea([b, x, c])); if (!best || add < best.add) best = { add, i, x };
    }
    if (!best) return null;
    p = p.flatMap((q, k) => k === best.i ? [best.x] : k === (best.i + 1) % n ? [] : [q]);
  }
  return p.length === 4 ? p : null;
}

function moments(poly) {
  let A = 0, x = 0, y = 0, xx = 0, yy = 0, xy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = poly[j], [c, d] = poly[i], k = a * d - c * b;
    A += k / 2; x += (a + c) * k / 6; y += (b + d) * k / 6; xx += (a * a + a * c + c * c) * k / 12; yy += (b * b + b * d + d * d) * k / 12; xy += (a * d + 2 * a * b + 2 * c * d + c * b) * k / 24;
  }
  x /= A; y /= A; xx = xx / A - x * x; yy = yy / A - y * y; xy = xy / A - x * y;
  // 协方差矩阵的平方根
  const s = Math.sqrt(Math.max(1e-12, xx * yy - xy * xy)), t = Math.sqrt(xx + yy + 2 * s);
  return { x, y, a: (xx + s) / t, b: xy / t, d: (yy + s) / t };
}

/** 由一块区域给出若干初始猜测。 */
function guesses(hull, outer, box, t, side) {
  const unit = p => [(p[0] - t.cx) / t.R, (p[1] - t.cy) / t.R], out = [], flip = side === 'bottom' ? 1 : -1;
  const boardHull = convexHull(outer.map(unit)), ob = bbox(boardHull), fill = Math.abs(polyArea(boardHull)) / ((ob.maxX - ob.minX) * (ob.maxY - ob.minY));
  const quad = fill > 0.9 ? toQuad(hull) : null;
  if (quad) {
    const want = [[box.minX, box.maxY], [box.maxX, box.maxY], [box.maxX, box.minY], [box.minX, box.minY]].map(unit); // 正面看为顺时针
    const q = (polyArea(quad) > 0) === (side === 'top') ? quad : [...quad].reverse();
    for (let k = 0; k < 4; k++) try { out.push(homography(want, q.map((_, i) => q[(i + k) % 4]))); } catch { /* 退化的四边形，跳过 */ }
  }
  const m = moments(boardHull), p = moments(hull), det = m.a * m.d - m.b * m.b;
  if (det > 1e-12) for (let i = 0; i < 72; i++) {
    const c = Math.cos(i * Math.PI / 36), s = Math.sin(i * Math.PI / 36), R = [c, -s * flip, s, c * flip];
    const I = [m.d / det, -m.b / det, -m.b / det, m.a / det];
    const B = [R[0] * I[0] + R[1] * I[2], R[0] * I[1] + R[1] * I[3], R[2] * I[0] + R[3] * I[2], R[2] * I[1] + R[3] * I[3]];
    const A = [p.a * B[0] + p.b * B[2], p.a * B[1] + p.b * B[3], p.b * B[0] + p.d * B[2], p.b * B[1] + p.d * B[3]];
    out.push([A[0], A[1], p.x - A[0] * m.x - A[1] * m.y, A[2], A[3], p.y - A[2] * m.x - A[3] * m.y, 0, 0, 1]);
  }
  return out;
}

/** 按候选位置从照片里取“应该是阻焊”的地方，估出阻焊颜色，再算整张图每个像素像不像阻焊。 */
function likeness(img, lab, colors) {
  const data = new Float32Array(img.width * img.height), cs = colors.map(c => ({ lab: c.lab, inv: 1 / (2 * Math.max(6, Math.min(12, 2 * c.spread)) ** 2) }));
  nearest(lab, cs, (i, d) => { data[i] = d < 9 ? Math.exp(-d) : 0; });
  return { data, width: img.width, height: img.height };
}
function maskColors(img, lab, H, t, want = 2500) {
  const seen = [], M = mul(H, t.toUnit), step = Math.max(1, Math.round(Math.sqrt(t.w * t.h / want)));
  for (let y = 0; y < t.h; y += step) for (let x = 0; x < t.w; x += step) {
    const i = y * t.w + x; if (t.T[i] !== 1 || t.W[i] !== 1) continue;
    const [u, v] = project(M, [x + 0.5, y + 0.5]), a = u | 0, b = v | 0; if (a >= 0 && b >= 0 && a < img.width && b < img.height) seen.push(labAt(lab, b * img.width + a));
  }
  if (seen.length < 30) return null;
  const cs = mainColors(seen, 3, 0.05), top = cs.reduce((m, c) => c.share > m.share ? c : m);
  return cs.filter(c => c === top || (c.share > 0.12 && colorDist(c.lab, top.lab) < 22)); // 铜皮上下的阻焊深浅不同，都算
}

const unitToBoard = (H, t) => mul(H, [1 / t.R, 0, -t.cx / t.R, 0, 1 / t.R, -t.cy / t.R, 0, 0, 1]);
const boardToUnit = (H, t) => mul(H, [t.R, 0, t.cx, 0, t.R, t.cy, 0, 0, 1]);
const scaleH = (H, k) => [H[0] * k, H[1] * k, H[2] * k, H[3] * k, H[4] * k, H[5] * k, H[6], H[7], H[8]];

function polish(photo, H, coarse, fine) {
  // H：归一化板子坐标 → photo 像素。先小图后大图。
  const small = shrink(photo, 420), big = shrink(photo, 1300), run = (img, t, plan, G) => {
    const lab = labImage(img); let cur = { H: scaleH(G, img.k), s: -1 }, map;
    for (const [r, steps] of plan) {
      const colors = maskColors(img, lab, cur.H, t); if (!colors) return null;
      map = likeness(img, lab, colors); cur = refine(map, cur.H, t, r, steps);
    }
    return { H: scaleH(cur.H, 1 / img.k), s: cur.s };
  };
  const a = run(small, coarse, [[6, 12], [3, 12], [1, 8]], H); if (!a) return null;
  return run(big, fine, [[4, 8], [2, 8], [1, 6]], a.H);
}

/**
 * 自动定位。hint 是人工给的初始矩阵（可选），给了就只做细调。
 * 返回 { H, score, sure }；score 是样板和照片的相关系数，sure 为 false 时应请人确认。
 */
export function align(photo, board, side = 'top', hint = null) {
  const coarse = prepare(makeTemplate(board, side, 110), [6, 3, 1]), fine = prepare(makeTemplate(board, side, 420), [4, 2, 1]);
  const finish = r => r && { H: unitToBoard(r.H, fine), score: Math.round(r.s * 1000) / 1000 };
  if (hint) { const r = finish(polish(photo, boardToUnit(hint, fine), coarse, fine)); return r && { ...r, sure: r.score > 0.55 }; }

  const img = shrink(photo, 260), lab = labImage(img), { outer } = outlineOf(board), found = [];
  for (const blob of silhouettes(img)) for (const H of guesses(blob.hull, outer, board.box, coarse, side)) {
    const colors = maskColors(img, lab, H, coarse, 350); if (!colors) continue;
    found.push({ H, colors });
  }
  if (!found.length) return null;
  const maps = new Map(), key = cs => cs.map(c => c.lab.map(v => Math.round(v / 4)).join()).sort().join('|');
  for (const f of found) { const k = key(f.colors); if (!maps.has(k)) maps.set(k, likeness(img, lab, f.colors)); f.map = maps.get(k); f.s = scoreAt(f.map, f.H, coarse, 6); }
  found.sort((a, b) => b.s - a.s);
  const spot = H => [[-0.7, -0.7], [0.7, -0.7], [0.7, 0.7], [-0.7, 0.7]].map(p => project(H, p)), far = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])));
  const picks = [];
  for (const f of found) { if (picks.length >= 10) break; f.at = spot(f.H); if (picks.every(p => far(p.at, f.at) > 12)) picks.push(f); }
  for (const p of picks) { const r = refine(p.map, p.H, coarse, 6, 10), q = refine(p.map, r.H, coarse, 3, 10); p.H = q.H; p.s = q.s; p.at = spot(q.H); }
  picks.sort((a, b) => b.s - a.s);
  const best = picks[0], rival = picks.find(p => far(p.at, best.at) > 12);
  const ends = [best, rival].filter(Boolean).map(p => { const r = polish(photo, scaleH(p.H, 1 / img.k), coarse, fine); return r && { ...r, at: spot(scaleH(r.H, img.k)) }; }).filter(Boolean).sort((a, b) => b.s - a.s);
  const win = finish(ends[0]); if (!win) return null;
  const second = ends[1] && far(ends[0].at, ends[1].at) > 12 ? ends[1].s : 0;
  return { ...win, sure: win.score > 0.6 && win.score - second > 0.08, rival: Math.round(second * 1000) / 1000 };
}
