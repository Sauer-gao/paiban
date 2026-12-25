// 自动定位：在照片里找到板子，算出“板子坐标 → 照片像素”的单应矩阵。浏览器和 Node 共用。
//
// 做法：先按工程画一张“哪里该露出阻焊”的样板（焊盘、丝印、孔不是阻焊，元件本体不确定），
// 再把照片换算成“每个像素像不像阻焊颜色”，让两张图对上。只看阻焊，所以少焊几个元件不影响定位。
import { bbox, homography, inverse, mul, project } from './geom.js';
import { colorDist, mainColors, toLab } from './color.js';
import { KIND, fillPolygon, outlineOf, paintBoard } from './raster.js';

/** 缩小图片（取平均）。返回的 k 是新尺寸 / 原尺寸。 */
export function shrink(img, max) {
  const k = Math.min(1, max / Math.max(img.width, img.height)), w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
  if (k === 1) return { data: img.data, width: w, height: h, k }; // 不能写 { ...img }：浏览器的 ImageData 展开后是空的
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

/** 由分类图得到样板。T：1 该是阻焊，0 该不是；W：可信程度，0 表示不参与比较。坐标归一化到大约 [-1, 1]。 */
function makeTemplate(board, side, size) {
  const { minX, minY, maxX, maxY } = board.box, cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, R = Math.max(maxX - minX, maxY - minY) / 2;
  const { kind, part, w, h, toBoard } = paintBoard(board, side, { size }), weight = { [KIND.OUT]: 0.5, [KIND.MASK]: 1, [KIND.OTHER]: 1, [KIND.VAGUE]: 0, [KIND.TEXT]: 0 };
  const T = Float32Array.from(kind, k => k === KIND.MASK ? 1 : 0), W = Float32Array.from(kind, (k, i) => k === KIND.MASK && part[i] ? 0 : weight[k]);
  const bare = []; for (let i = 0; i < T.length; i++) if (T[i] && W[i] === 1) bare.push(i);
  return { T, W, bare, w, h, toUnit: mul([1 / R, 0, -cx / R, 0, 1 / R, -cy / R, 0, 0, 1], toBoard), cx, cy, R };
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

/** 细调：反复求一个小的单应修正，使照片和样板的差最小。n 是 6 时只调平移、转角和拉伸，不动远近。 */
function refine(map, H, t, r, steps, n = 8) {
  const { w, h, W } = t, T = t.BT[r], kx = t.toUnit[0]; let best = { H, s: scoreAt(map, H, t, r) };
  for (let it = 0; it < steps; it++) {
    const L = masked(warp(map, H, t), t, r); let m = 0, sl = 0, st = 0, slt = 0, stt = 0;
    for (let i = 0; i < L.length; i++) { m += W[i]; sl += W[i] * L[i]; st += W[i] * T[i]; slt += W[i] * L[i] * T[i]; stt += W[i] * T[i] * T[i]; }
    const g = (slt - sl * st / m) / (stt - st * st / m || 1); if (!(g > 0.02)) break;
    const o = (sl - g * st) / m, A = Array.from({ length: n }, () => new Float64Array(n)), b = new Float64Array(n), J = new Float64Array(8);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, k = W[i]; if (!k) continue;
      const gx = (L[i + 1] - L[i - 1]) / 2 / kx, gy = (L[i + w] - L[i - w]) / 2 / kx, e = g * T[i] + o - L[i];
      const X = kx * (x + 0.5) + t.toUnit[2], Y = kx * (y + 0.5) + t.toUnit[5], q = -(gx * X + gy * Y);
      J[0] = gx * X; J[1] = gx * Y; J[2] = gx; J[3] = gy * X; J[4] = gy * Y; J[5] = gy; J[6] = q * X; J[7] = q * Y;
      for (let a = 0; a < n; a++) { const v = k * J[a]; b[a] += v * e; for (let c = a; c < n; c++) A[a][c] += v * J[c]; }
    }
    let trace = 0; for (let a = 0; a < n; a++) trace += A[a][a];
    for (let a = 0; a < n; a++) { for (let c = 0; c < a; c++) A[a][c] = A[c][a]; A[a][a] += 1e-3 * trace / n + 1e-9; }
    const d = solveSym(A, b, n); if (!d) break;
    const big = Math.max(...d.map(Math.abs)), lim = 0.08, f = big > lim ? lim / big : 1;
    H = mul(H, [1 + f * d[0], f * d[1], f * d[2], f * d[3], 1 + f * d[4], f * d[5], f * (d[6] ?? 0), f * (d[7] ?? 0), 1]);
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
/** 每个像素到最近一种颜色的距离平方，算法同 shadeDist。 */
function nearest(lab, colors, each) {
  for (let i = 0, n = lab.length / 3; i < n; i++) {
    let best = Infinity, which = 0;
    for (let k = 0; k < colors.length; k++) {
      const c = colors[k], x = lab[i * 3] + 16, y = c.lab[0] + 16, s = Math.max(0.72, Math.min(1.3, (x * y + lab[i * 3 + 1] * c.lab[1] + lab[i * 3 + 2] * c.lab[2]) / (c.n2 ??= y * y + c.lab[1] ** 2 + c.lab[2] ** 2)));
      const a = x - s * y, b = lab[i * 3 + 1] - s * c.lab[1], e = lab[i * 3 + 2] - s * c.lab[2], l = 18 * (s - 1), d = (a * a + b * b + e * e + l * l) * (c.inv ?? 1);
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
  return masks.flatMap(m => blobs(m, w, h)).filter(b => b.area > 0.03 * w * h && b.area < 0.98 * w * h);
}

/** 连成片的区域，取最大的两块（桌上可能不止一块板子）。 */
function blobs(mask, w, h) {
  const grown = blur(Float32Array.from(mask), w, h, 1), on = i => grown[i] > 0.45, seen = new Uint8Array(w * h), lists = [];
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || !on(s)) continue;
    const list = [s]; seen[s] = 1;
    for (let k = 0; k < list.length; k++) {
      const i = list[k], x = i % w;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && !seen[j] && on(j)) { seen[j] = 1; list.push(j); }
    }
    if (list.length > 0.02 * w * h) lists.push(list);
  }
  return lists.sort((a, b) => b.length - a.length).slice(0, 2).map(l => { const hull = convexHull(l.map(i => [i % w + 0.5, ((i / w) | 0) + 0.5])); return { hull, area: Math.abs(polyArea(hull)) }; });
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

/** 由一块区域给出若干初始猜测。outer 是这块区域应当对应的板框点。 */
function guesses(hull, outer, t, side) {
  const box = bbox(outer);
  const unit = p => [(p[0] - t.cx) / t.R, (p[1] - t.cy) / t.R], out = [], flip = side === 'bottom' ? 1 : -1;
  const boardHull = convexHull(outer.map(unit)), ob = bbox(boardHull), fill = Math.abs(polyArea(boardHull)) / ((ob.maxX - ob.minX) * (ob.maxY - ob.minY));
  const quad = fill > 0.9 ? toQuad(hull) : null;
  if (quad) {
    const want = [[box.minX, box.maxY], [box.maxX, box.maxY], [box.maxX, box.minY], [box.minX, box.minY]].map(unit); // 正面看为顺时针
    const q = (polyArea(quad) > 0) === (side === 'top') ? quad : [...quad].reverse();
    for (let k = 0; k < 4; k++) try { const H = homography(want, q.map((_, i) => q[(i + k) % 4])); H.quad = true; out.push(H); } catch { /* 退化的四边形，跳过 */ }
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
/** 返回几种可能的阻焊颜色，占比大的在前：伸出焊盘范围的模块会盖住一片板面，占比最大的未必是板子。 */
function maskOptions(img, lab, H, t, want = 2500) {
  const seen = [], M = mul(H, t.toUnit), step = Math.max(1, Math.floor(t.bare.length / want));
  for (let k = 0; k < t.bare.length; k += step) {
    const i = t.bare[k], [u, v] = project(M, [i % t.w + 0.5, Math.floor(i / t.w) + 0.5]), a = u | 0, b = v | 0; if (a >= 0 && b >= 0 && a < img.width && b < img.height) seen.push(labAt(lab, b * img.width + a));
  }
  if (seen.length < 30) return [];
  const cs = mainColors(seen, 3, 0.05).sort((a, b) => b.share - a.share), sets = [];
  for (const top of cs) if ((top === cs[0] || top.share > 0.2) && !sets.some(l => l.includes(top))) sets.push([top, ...cs.filter(c => c !== top && c.share > 0.12 && colorDist(c.lab, top.lab) < 22)]); // 铜皮上下的阻焊深浅不同，都算
  return sets;
}
/** 已经知道大概是什么颜色时，挑最接近的那一种。 */
const closest = (sets, near) => near && sets.length ? sets.reduce((m, l) => colorDist(l[0].lab, near.lab) < colorDist(m[0].lab, near.lab) ? l : m) : sets[0];

/** 摆放是否合理：没翻面、没压扁、远近相差不悬殊、在画面里占得够大。H 是归一化板子坐标 → 照片像素。 */
function plausible(H, t, side, W, h) {
  const ex = t.w * t.toUnit[0] / 2 / 1.08, ey = t.h * t.toUnit[0] / 2 / 1.08, spots = [[0, 0], [-ex, -ey], [ex, -ey], [ex, ey], [-ex, ey]], scale = [];
  for (const [x, y] of spots) {
    const k = H[6] * x + H[7] * y + H[8]; if (!(k > 1e-6)) return false;
    const [u, v] = project(H, [x, y]), a = (H[0] - u * H[6]) / k, b = (H[1] - u * H[7]) / k, c = (H[3] - v * H[6]) / k, d = (H[4] - v * H[7]) / k, det = a * d - b * c;
    if ((det < 0) !== (side === 'top')) return false;
    const e = a * a + b * b + c * c + d * d, r = Math.sqrt(Math.max(0, e * e / 4 - det * det)); // 两个方向的缩放比
    if (Math.sqrt((e / 2 + r) / Math.max(1e-12, e / 2 - r)) > 2.6) return false;
    scale.push(Math.abs(det));
  }
  const q = spots.slice(1).map(p => project(H, p)), area = Math.abs(polyArea(q)), out = q.filter(p => p[0] < -0.15 * W || p[0] > 1.15 * W || p[1] < -0.15 * h || p[1] > 1.15 * h).length;
  return Math.max(...scale) / Math.min(...scale) < 8 && area > 0.02 * W * h && out < 2;
}

const unitToBoard = (H, t) => mul(H, [1 / t.R, 0, -t.cx / t.R, 0, 1 / t.R, -t.cy / t.R, 0, 0, 1]);
const boardToUnit = (H, t) => mul(H, [t.R, 0, t.cx, 0, t.R, t.cy, 0, 0, 1]);
const scaleH = (H, k) => [H[0] * k, H[1] * k, H[2] * k, H[3] * k, H[4] * k, H[5] * k, H[6], H[7], H[8]];

/** 裁出一块。返回的 x、y 是左上角在原图里的位置。 */
function crop(img, x0, y0, x1, y1) {
  const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0)), w = Math.min(img.width, Math.ceil(x1)) - x, h = Math.min(img.height, Math.ceil(y1)) - y;
  if (w < 20 || h < 20) return null;
  const data = new Uint8ClampedArray(w * h * 4); for (let r = 0; r < h; r++) data.set(img.data.subarray(((y + r) * img.width + x) * 4, ((y + r) * img.width + x + w) * 4), r * w * 4);
  return { data, width: w, height: h, x, y };
}

const WIDE = [[[6, 12], [3, 12], [1, 8]], [[4, 8], [2, 8], [1, 6]]], TIGHT = [[[1, 8]], [[2, 8], [1, 6]]], STAY = [[[1, 0]], [[1, 0]]];
/**
 * H：归一化板子坐标 → photo 像素。只看板子附近，先小图后大图，这样板子在画面里占得小也能对准。
 * plan 是 [小图, 大图] 各轮的 [模糊半径, 步数]：WIDE 能纠正较大的偏差，TIGHT 只在附近微调，STAY 只打分。
 */
function polish(photo, H, coarse, fine, near0 = null, quick = false, plan = WIDE) {
  const ex = coarse.w * coarse.toUnit[0] / 2, ey = coarse.h * coarse.toUnit[0] / 2, b = bbox([[-ex, -ey], [ex, -ey], [ex, ey], [-ex, ey]].map(p => project(H, p))), m = 0.12 * Math.max(b.maxX - b.minX, b.maxY - b.minY);
  const near = crop(photo, b.minX - m, b.minY - m, b.maxX + m, b.maxY + m); if (!near) return null;
  let color = near0;
  const move = (G, x, y) => mul([1, 0, x, 0, 1, y, 0, 0, 1], G), small = shrink(near, 300), big = quick ? null : shrink(near, 1100), run = (img, t, plan, G) => {
    const lab = labImage(img); let cur = { H: scaleH(G, img.k), s: -1 }, map;
    for (const [r, steps] of plan) {
      const colors = closest(maskOptions(img, lab, cur.H, t), color); if (!colors) return null; color = colors[0];
      map = likeness(img, lab, colors); cur = refine(map, cur.H, t, r, steps);
    }
    return { H: scaleH(cur.H, 1 / img.k), s: cur.s };
  };
  const a = run(small, coarse, plan[0], move(H, -near.x, -near.y)); if (!a) return null;
  if (quick) return { H: move(a.H, near.x, near.y), s: a.s, color };
  const f = run(big, fine, plan[1], a.H); return f && { H: move(f.H, near.x, near.y), s: f.s };
}

/**
 * 自动定位。hint 是人工给的初始矩阵（可选），给了就只做细调。
 * 返回 { H, score, sure }；score 是样板和照片的相关系数，sure 为 false 时应请人确认。
 */
export function align(photo, board, side = 'top', hint = null) {
  const coarse = prepare(makeTemplate(board, side, 110), [6, 3, 1]), fine = prepare(makeTemplate(board, side, 420), [4, 2, 1]);
  const finish = r => r && { H: unitToBoard(r.H, fine), score: Math.round(r.s * 1000) / 1000 };
  const fits = (H, k) => plausible(H, coarse, side, photo.width * k, photo.height * k);
  if (hint) {
    const G = boardToUnit(hint, fine), tiny = shrink(photo, 400), sets = maskOptions(tiny, labImage(tiny), scaleH(G, tiny.k), coarse);
    const at = H => [[-0.7, -0.7], [0.7, -0.7], [0.7, 0.7], [-0.7, 0.7]].map(p => project(H, p)), G4 = at(G), most = 0.12 * Math.hypot(G4[0][0] - G4[2][0], G4[0][1] - G4[2][1]);
    // 大步调在图案重复的板子上（例如 LED 阵列）会被带偏，所以小步调、不调也各算一次，取对得最好的。
    const r = sets.flatMap(l => [STAY, TIGHT, WIDE].map(p => polish(photo, G, coarse, fine, l[0], false, p)))
      .filter(q => q && fits(q.H, 1) && at(q.H).every((p, i) => Math.hypot(p[0] - G4[i][0], p[1] - G4[i][1]) < most)).sort((a, b) => b.s - a.s)[0];
    return r ? { ...finish(r), sure: r.s > 0.55 } : { H: hint, score: 0, sure: false };
  }

  const img = shrink(photo, 260), lab = labImage(img), { main, extras } = outlineOf(board), found = [];
  const shapes = extras.length ? [main, [main, ...extras].flat()] : [main]; // 小块可能连着，也可能已经掰掉
  for (const blob of silhouettes(img)) for (const shape of shapes) for (const H of guesses(blob.hull, shape, coarse, side)) {
    for (const colors of maskOptions(img, lab, H, coarse, 350)) found.push({ H, colors });
  }
  if (!found.length) return null;
  const maps = new Map(), key = cs => cs.map(c => c.lab.map(v => Math.round(v / 4)).join()).sort().join('|');
  for (const f of found) { const k = key(f.colors); if (!maps.has(k)) maps.set(k, likeness(img, lab, f.colors)); f.map = maps.get(k); f.s = scoreAt(f.map, f.H, coarse, 6); }
  found.sort((a, b) => b.s - a.s);
  const spot = H => [[-0.7, -0.7], [0.7, -0.7], [0.7, 0.7], [-0.7, 0.7]].map(p => project(H, p)), far = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])));
  // 粗筛的分数只看大轮廓，正确的摆法未必靠前。由四条边直接推出来的位置最准，全部留下；其余按分数取互不相同的。
  const picks = [], take = (list, most) => { for (const f of list) { if (picks.length >= most) break; if (!fits(f.H, img.k)) continue; f.at ??= spot(f.H); if (picks.every(p => far(p.at, f.at) > 12 || colorDist(p.colors[0].lab, f.colors[0].lab) > 20)) picks.push(f); } };
  take(found.filter(f => f.H.quad), 24); take(found, picks.length + 10);
  if (!picks.length) return null;
  for (const p of picks) { const r = refine(p.map, p.H, coarse, 6, 10), q = refine(p.map, r.H, coarse, 3, 10); p.H = q.H; p.s = fits(q.H, img.k) ? q.s : -1; p.at = spot(q.H); }
  picks.sort((a, b) => b.s - a.s); if (picks[0].s <= 0) return null;
  // 复赛：前几名各自裁到板子附近，用小图对细节。决赛：最好的两个用大图精调。
  const distinct = (list, most, at) => { const out = []; for (const p of list) if (out.length < most && p.s > 0 && out.every(q => far(at(p), at(q)) > 12)) out.push(p); return out; };
  const tried = photo.width * photo.height > 3e6 ? shrink(photo, 1400) : shrink(photo, Infinity);
  const semi = distinct(picks, 9, p => p.at).map(p => { const r = polish(tried, scaleH(p.H, tried.k / img.k), coarse, fine, p.colors[0], true); return r && { ...r, H: scaleH(r.H, 1 / tried.k) }; }).filter(r => r && fits(r.H, 1)).sort((a, b) => b.s - a.s);
  const ends = distinct(semi, 2, p => spot(scaleH(p.H, img.k))).map(p => { const r = polish(photo, p.H, coarse, fine, p.color); return r && fits(r.H, 1) && { ...r, at: spot(scaleH(r.H, img.k)) }; }).filter(Boolean).sort((a, b) => b.s - a.s);
  const win = finish(ends[0]); if (!win) return null;
  const second = ends[1] && far(ends[0].at, ends[1].at) > 12 ? ends[1].s : 0;
  return { ...win, sure: win.score > 0.65 && win.score - second > 0.08, rival: Math.round(second * 1000) / 1000 };
}

/**
 * 特写和工程图细对。H 是大致位置（板子坐标 → 特写像素），只拿特写拍到的那一块来比，只许小范围微调。
 * 返回 { H, score, before, moved }：score 是样板和照片的相关系数，before 是微调以前的，moved 是挪了多少（占特写长边的比例）。
 */
export function matchTemplate(close, board, side, H) {
  const W = close.width, h = close.height, G = inverse(H), quad = [[0, 0], [W, 0], [W, h], [0, h]].map(p => project(G, p)), b = bbox(quad), { minX, minY, maxX, maxY } = board.box;
  const box = { minX: Math.max(minX, b.minX), minY: Math.max(minY, b.minY), maxX: Math.min(maxX, b.maxX), maxY: Math.min(maxY, b.maxY) }; if (!(Math.min(box.maxX - box.minX, box.maxY - box.minY) > 20)) return null;
  const t = prepare(partTemplate(board, side, box, quad, 420), [4, 2, 1]), img = shrink(close, 1100), lab = labImage(img), start = scaleH(boardToUnit(H, t), img.k);
  let best = null;
  for (const colors of maskOptions(img, lab, start, t)) { const map = likeness(img, lab, colors); let cur = { H: start }; for (const r of [4, 2, 1]) cur = refine(map, cur.H, t, r, 8, 6); const before = scoreAt(map, start, t, 1), s = Math.max(before, cur.s); if (!best || s > best.s) best = { s, before, H: cur.H, after: cur.s }; }
  if (!best) return null;
  const out = unitToBoard(scaleH(best.H, 1 / img.k), t), moved = Math.max(...[[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]].map(([x, y]) => { const p = [x * W, y * h], q = project(out, project(G, p)); return Math.hypot(q[0] - p[0], q[1] - p[1]); })) / Math.max(W, h);
  const use = moved < 0.015 && best.after > best.before, three = v => Math.round(v * 1000) / 1000;
  return { H: use ? out : H, score: three(use ? best.after : best.before), before: three(best.before), moved: three(moved), use };
}
/** 板子一部分的样板。quad 是特写四角在板子上的位置，拍不到的地方不参与比较。 */
function partTemplate(board, side, box, quad, size) {
  const long = Math.max(box.maxX - box.minX, box.maxY - box.minY), all = Math.max(board.box.maxX - board.box.minX, board.box.maxY - board.box.minY), full = makeTemplate(board, side, Math.round(size * all / long)), M = inverse(full.toUnit);
  const px = p => project(M, [(p[0] - full.cx) / full.R, (p[1] - full.cy) / full.R]), c = bbox([[box.minX, box.minY], [box.maxX, box.maxY]].map(px)), m = Math.round(0.03 * size), x0 = Math.max(0, Math.floor(c.minX) - m), y0 = Math.max(0, Math.floor(c.minY) - m), w = Math.min(full.w, Math.ceil(c.maxX) + m) - x0, h = Math.min(full.h, Math.ceil(c.maxY) + m) - y0;
  const inside = new Uint8Array(w * h), mid = [0, 1].map(k => quad.reduce((s, p) => s + p[k], 0) / 4); fillPolygon(w, h, quad.map(p => { const [x, y] = px([mid[0] + (p[0] - mid[0]) * 0.97, mid[1] + (p[1] - mid[1]) * 0.97]); return [x - x0, y - y0]; }), i => { inside[i] = 1; });
  const T = new Float32Array(w * h), W = new Float32Array(w * h), bare = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x, j = (y + y0) * full.w + x + x0; T[i] = full.T[j]; W[i] = inside[i] ? full.W[j] : 0; if (T[i] && W[i] === 1) bare.push(i); }
  const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2, R = long / 2, toBoard = mul(mul([full.R, 0, full.cx, 0, full.R, full.cy, 0, 0, 1], full.toUnit), [1, 0, x0, 0, 1, y0, 0, 0, 1]);
  return { T, W, bare, w, h, toUnit: mul([1 / R, 0, -cx / R, 0, 1 / R, -cy / R, 0, 0, 1], toBoard), cx, cy, R };
}
