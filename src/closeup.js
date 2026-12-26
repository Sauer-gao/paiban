// 补拍的特写：和整板照片对上位置，算出“板子坐标 → 特写像素”的单应矩阵。浏览器和 Node 共用。
//
// 先在两张照片里找相同的小图案（不怕远近、转向和明暗不同），由它们投票得出特写拍的是哪一块；
// 再拿特写和工程图细对一遍。两边都对得上才算数，否则请人重拍，不猜。
import { bbox, homography, mul, project } from './geom.js';
import { matchTemplate, shrink } from './align.js';
import { RESULT, WHY, inspect } from './inspect.js';
import { componentBox } from './raster.js';

function gauss(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(3 * sigma)), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma))), sum = k.reduce((a, b) => a + b, 0), K = Float32Array.from(k, v => v / sum);
  const mid = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let i = -r; i <= r; i++) s += K[i + r] * src[y * w + Math.max(0, Math.min(w - 1, x + i))]; mid[y * w + x] = s; }
  for (let y = 0; y < h; y++) { const row = y * w; for (let i = -r; i <= r; i++) { const from = Math.max(0, Math.min(h - 1, y + i)) * w, c = K[i + r]; for (let x = 0; x < w; x++) out[row + x] += c * mid[from + x]; } }
  return out;
}
const half = (src, w, h) => { const W = w >> 1, H = h >> 1, out = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = src[2 * y * w + 2 * x]; return out; };
/** 放大一倍，小照片能多找到一些图案。 */
function double(src, w, h) {
  const W = 2 * w, H = 2 * h, out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const u = Math.min(w - 1, x / 2), v = Math.min(h - 1, y / 2), a = u | 0, b = v | 0, a1 = Math.min(w - 1, a + 1), b1 = Math.min(h - 1, b + 1), p = u - a, q = v - b; out[y * W + x] = (src[b * w + a] * (1 - p) + src[b * w + a1] * p) * (1 - q) + (src[b1 * w + a] * (1 - p) + src[b1 * w + a1] * p) * q; }
  return out;
}

const LEVELS = 3, SIGMA = 1.6;
/** 找出有特点的点，每个点带位置、大小、方向和一段 128 个数的描述（SIFT 的做法）。 */
export function features(img, most = 2500) {
  let w = img.width, h = img.height, g = new Float32Array(w * h), unit = 1; const d = img.data, found = [];
  for (let i = 0; i < g.length; i++) g[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
  let had = 0.5; if (Math.max(w, h) < 900) { g = double(g, w, h); w *= 2; h *= 2; unit = 0.5; had = 1; }
  g = gauss(g, w, h, Math.sqrt(SIGMA ** 2 - had ** 2));
  for (; Math.min(w, h) >= 24; unit *= 2) {
    const G = [g], D = [];
    for (let s = 1; s < LEVELS + 3; s++) { const a = SIGMA * 2 ** ((s - 1) / LEVELS); G.push(gauss(G[s - 1], w, h, a * Math.sqrt(2 ** (2 / LEVELS) - 1))); const x = new Float32Array(w * h); for (let i = 0; i < x.length; i++) x[i] = G[s][i] - G[s - 1][i]; D.push(x); }
    for (let s = 1; s <= LEVELS; s++) for (let y = 6; y < h - 6; y++) for (let x = 6; x < w - 6; x++) {
      const i = y * w + x, v = D[s][i], a = Math.abs(v); if (a < 0.008) continue;
      let top = true; for (let k = -1; k <= 1 && top; k++) for (let j = -1; j <= 1 && top; j++) for (let l = -1; l <= 1; l++) { if (!k && !j && !l) continue; const q = D[s + k][i + j * w + l]; if (v > 0 ? q >= v : q <= v) { top = false; break; } }
      if (!top) continue;
      const E = D[s], xx = E[i + 1] + E[i - 1] - 2 * v, yy = E[i + w] + E[i - w] - 2 * v, xy = (E[i + w + 1] - E[i + w - 1] - E[i - w + 1] + E[i - w - 1]) / 4, tr = xx + yy, det = xx * yy - xy * xy;
      if (det <= 0 || tr * tr * 10 > det * 121) continue; // 只在一个方向上有变化的（直边），位置定不准
      const dx = (E[i + 1] - E[i - 1]) / 2, dy = (E[i + w] - E[i - w]) / 2, ox = Math.max(-0.5, Math.min(0.5, -(yy * dx - xy * dy) / det)), oy = Math.max(-0.5, Math.min(0.5, -(xx * dy - xy * dx) / det));
      found.push({ a, x: x + ox, y: y + oy, s, sig: SIGMA * 2 ** (s / LEVELS), unit, G: G[s], w, h });
    }
    g = half(G[LEVELS], w, h); w >>= 1; h >>= 1;
  }
  found.sort((a, b) => b.a - a.a); return found.slice(0, most).flatMap(describe);
}
const grad = (f, x, y) => { const X = Math.round(x), Y = Math.round(y); if (X < 1 || Y < 1 || X >= f.w - 1 || Y >= f.h - 1) return null; const i = Y * f.w + X; return [(f.G[i + 1] - f.G[i - 1]) / 2, (f.G[i + f.w] - f.G[i - f.w]) / 2]; };
function describe(f) {
  const bins = new Float32Array(36), r = Math.round(4.5 * f.sig);
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const q = grad(f, f.x + i, f.y + j); if (!q || i * i + j * j > r * r) continue; bins[Math.floor((Math.atan2(q[1], q[0]) / (2 * Math.PI) + 1) * 36) % 36] += Math.hypot(...q) * Math.exp(-(i * i + j * j) / (2 * (1.5 * f.sig) ** 2)); }
  for (let k = 0; k < 2; k++) { const c = bins.slice(); for (let i = 0; i < 36; i++) bins[i] = (c[(i + 35) % 36] + 2 * c[i] + c[(i + 1) % 36]) / 4; }
  const top = Math.max(...bins), out = [];
  for (let i = 0; i < 36; i++) {
    const l = bins[(i + 35) % 36], c = bins[i], n = bins[(i + 1) % 36]; if (c < 0.8 * top || c <= l || c < n) continue;
    const dir = (i + 0.5 + 0.5 * (l - n) / (l - 2 * c + n)) * Math.PI / 18, C = Math.cos(dir), S = Math.sin(dir), v = new Float32Array(128);
    for (let b = 0; b < 16; b++) for (let a = 0; a < 16; a++) {
      const p = (a - 7.5) / 4, q = (b - 7.5) / 4, e = grad(f, f.x + 3 * f.sig * (p * C - q * S), f.y + 3 * f.sig * (p * S + q * C)); if (!e) continue;
      const m = Math.hypot(e[0], e[1]) * Math.exp(-(p * p + q * q) / 8), o = ((Math.atan2(e[1], e[0]) - dir) / (2 * Math.PI) + 2) % 1 * 8, u = p + 1.5, t = q + 1.5, u0 = Math.floor(u), t0 = Math.floor(t), o0 = Math.floor(o);
      for (let k = 0; k < 8; k++) { const x = u0 + (k & 1), y = t0 + (k >> 1 & 1); if (x < 0 || y < 0 || x > 3 || y > 3) continue; const z = (o0 + (k >> 2)) % 8; v[(y * 4 + x) * 8 + z] += m * (k & 1 ? u - u0 : 1 - u + u0) * (k & 2 ? t - t0 : 1 - t + t0) * (k & 4 ? o - o0 : 1 - o + o0); }
    }
    let n2 = Math.hypot(...v) || 1; for (let k = 0; k < 128; k++) v[k] = Math.min(0.2, v[k] / n2); n2 = Math.hypot(...v) || 1; for (let k = 0; k < 128; k++) v[k] /= n2;
    out.push({ x: (f.x + 0.5) * f.unit, y: (f.y + 0.5) * f.unit, size: f.sig * f.unit, dir, v });
  }
  return out;
}

/** 每个点在另一张照片里最像的那个。和第二像的差不多就不算，重复的图案（排针、灯珠）会这样被去掉。 */
function pairs(from, to) {
  const out = [];
  for (const a of from) {
    let b1 = Infinity, b2 = Infinity, hit = null;
    for (const b of to) { let s = 0; const p = a.v, q = b.v; for (let k = 0; k < 128 && s < b2; k += 8) for (let j = k; j < k + 8; j++) { const e = p[j] - q[j]; s += e * e; } if (s < b1) { if (hit && Math.hypot(hit.x - b.x, hit.y - b.y) > 3) b2 = b1; b1 = s; hit = b; } else if (s < b2 && Math.hypot(hit.x - b.x, hit.y - b.y) > 3) b2 = s; }
    if (hit && b1 < 0.72 * b2) out.push([a, hit]);
  }
  return out;
}

/** 每一对都能推出一种摆法，看有多少对同意，取同意最多的，再用同意的点算出单应矩阵。返回 整板像素 → 特写像素。 */
function vote(list, size) {
  const err = (H, [a, b]) => { const p = project(H, [b.x, b.y]); return Math.hypot(p[0] - a.x, p[1] - a.y); }, turn = (a, b) => Math.abs(((a - b) / (2 * Math.PI) % 1 + 1.5) % 1 - 0.5) * 2 * Math.PI; let best = [];
  for (const [a, b] of list) {
    const k = a.size / b.size, t = a.dir - b.dir, c = k * Math.cos(t), s = k * Math.sin(t), H = [c, -s, a.x - c * b.x + s * b.y, s, c, a.y - s * b.x - c * b.y, 0, 0, 1];
    const ok = list.filter(m => turn(m[0].dir - m[1].dir, t) < 0.5 && Math.abs(Math.log(m[0].size / m[1].size / k)) < 0.5 && err(H, m) < 0.06 * size); if (ok.length > best.length) best = ok;
  }
  if (best.length < 6) return null;
  let H = null; for (const lim of [0.04, 0.02, 0.012, 0.008, 0.008]) {
    try { H = homography(best.map(m => [m[1].x, m[1].y]), best.map(m => [m[0].x, m[0].y])); } catch { return null; }
    const next = list.filter(m => err(H, m) < lim * size); if (next.length < 6) return null; best = next;
  }
  return { H, n: new Set(best.map(m => Math.round(m[1].x) + ',' + Math.round(m[1].y))).size };
}

const at = (k, H) => mul([k, 0, 0, 0, k, 0, 0, 0, 1], H);
/** 整板照片的图案只用找一次，补拍几张都能用。H 是整板照片的定位结果。 */
export function closeupBase(photo, board, H) {
  const { minX, minY, maxX, maxY } = board.box, b = bbox([[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map(p => project(H, p))), m = 0.05 * Math.max(b.maxX - b.minX, b.maxY - b.minY);
  const x0 = Math.max(0, Math.floor(b.minX - m)), y0 = Math.max(0, Math.floor(b.minY - m)), w = Math.min(photo.width, Math.ceil(b.maxX + m)) - x0, h = Math.min(photo.height, Math.ceil(b.maxY + m)) - y0, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) data.set(photo.data.subarray(((y0 + y) * photo.width + x0) * 4, ((y0 + y) * photo.width + x0 + w) * 4), y * w * 4);
  const img = shrink({ data, width: w, height: h }, 1400);
  return { list: features(img, 3500), H: at(img.k, mul([1, 0, -x0, 0, 1, -y0, 0, 0, 1], H)) };
}
/** 返回 { H, sure, pairs, score }，或 null。H：板子坐标 → 特写像素。 */
export function alignCloseup(base, close, board, side = 'top') {
  const img = shrink(close, 1100), size = Math.max(img.width, img.height), v = vote(pairs(features(img, 2500), base.list), size); if (!v) return null;
  const first = at(1 / img.k, mul(v.H, base.H)), fine = matchTemplate(close, board, side, first);
  const use = v.n < 40 && !!fine?.use, score = (use ? fine?.score : fine?.before) ?? 0; // 配得多的时候，投票得出的位置已经很准，细对反而可能带偏
  return { H: use ? fine.H : first, pairs: v.n, score, sure: v.n >= 10 && score > 0.45 };
}

/** 边缘有多宽（像素）。对准焦的照片大约 2 到 3，越糊越宽。取最分明的那些边缘的中位数。 */
export function edgeWidth(img) {
  const { width: w, height: h, data: d } = img, g = new Float32Array(w * h), all = []; for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  const s = gauss(g, w, h, 0.8), R = 12;
  for (let y = R; y < h - R; y += 2) for (let x = R; x < w - R; x += 2) { const i = y * w + x, a = Math.abs(s[i + 1] - s[i - 1]) / 2, b = Math.abs(s[i + w] - s[i - w]) / 2; if (Math.max(a, b) > 3 && Math.min(a, b) < 0.4 * Math.max(a, b)) all.push([Math.max(a, b), i, a > b ? 1 : w]); }
  if (all.length < 50) return null;
  const out = []; all.sort((p, q) => q[0] - p[0]);
  for (const [m, i, step] of all.slice(0, Math.max(50, all.length >> 4))) { const up = Math.sign(s[i + step] - s[i - step]); let a = i, b = i; for (let k = 0; k < R && (s[a - step] - s[a]) * up < -0.15 * m; k++) a -= step; for (let k = 0; k < R && (s[b + step] - s[b]) * up > 0.15 * m; k++) b += step; out.push(Math.abs(s[b] - s[a]) / m); }
  return out.sort((p, q) => p - q)[out.length >> 1];
}

/** 靠近重拍也没用的原因：不是看不清，是没有可比的东西。 */
const HOPELESS = new Set([WHY.color, WHY.frame, WHY.noBoard, WHY.edge]);
/**
 * 建议补拍哪几块。每块约占板子长边的三分之一，先挑能看清最多元件的，最多 most 块。
 * 返回 [{ box, ids }]，box 是板子坐标。
 */
export function suggest(board, results, side = 'top', most = 4) {
  const unsure = results.filter(r => r.result === RESULT.UNSURE), small = unsure.filter(r => r.reason === WHY.small).length, color = unsure.filter(r => r.reason === WHY.color).length;
  if (color && color >= (results.length - small) / 2) return []; // 黑板子、白板子：拍近了也还是分不出来
  const want = new Set(unsure.filter(r => !HOPELESS.has(r.reason) && !r.closeup).map(r => r.id)), list = board.components.filter(c => c.side === side && want.has(c.id)).map(c => ({ id: c.id, b: componentBox(c) }));
  const B = board.box, W = B.maxX - B.minX, H = B.maxY - B.minY, L = Math.max(W, H) / 3, w = Math.min(W, W >= H ? L : 0.75 * L), h = Math.min(H, W >= H ? 0.75 * L : L), out = [];
  const holds = (x, y, b) => b.minX >= x + 0.06 * w && b.maxX <= x + 0.94 * w && b.minY >= y + 0.06 * h && b.maxY <= y + 0.94 * h;
  for (let left = list; left.length && out.length < most;) {
    let best = null;
    for (const p of left) for (const q of left) { const x = p.b.minX - 0.07 * w, y = q.b.minY - 0.07 * h, inside = left.filter(o => holds(x, y, o.b)); if (inside.length > (best?.inside.length ?? 0)) best = { inside }; }
    if (!best) break; // 剩下的都比一块还大，不用凑近
    const b = best.inside.reduce((m, o) => ({ minX: Math.min(m.minX, o.b.minX), minY: Math.min(m.minY, o.b.minY), maxX: Math.max(m.maxX, o.b.maxX), maxY: Math.max(m.maxY, o.b.maxY) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }), cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    out.push({ box: { minX: cx - w / 2, minY: cy - h / 2, maxX: cx + w / 2, maxY: cy + h / 2 }, ids: best.inside.map(o => o.id) }); left = left.filter(o => !best.inside.includes(o));
  }
  return out;
}

const CLASH = '几张照片的结论相反，请人工看一眼';

/**
 * 用特写更新结论。没对上焦的特写像素多、细节少，先按边缘的宽度缩小，免得把糊掉的颜色当成证据。
 *只动完整拍进特写的元件：原来拿不准的，特写看清了就用特写的；
 * 两张照片都有把握却说法相反，交给人看，之后再来的特写也不改口（可能是手指挡住了）。返回新的结论，用了特写的带 closeup: true。
 */
function inspectCloseup(close, board, H, side, results) {
  const k = Math.min(1, 3.2 / (edgeWidth(close) ?? 3.2)); if (k < 0.85) { const img = shrink(close, Math.round(k * Math.max(close.width, close.height))); H = at(img.k, H); close = img; }
  const size = Math.max(close.width, close.height), seen = new Map(inspect(close, board, H, side, Math.max(1.2, 0.003 * size)).map(r => [r.id, r])), by = new Map(board.components.map(c => [c.id, c])), m = 0.01 * size;
  const whole = c => { const b = componentBox(c); return [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].map(p => project(H, p)).every(([x, y]) => x > m && y > m && x < close.width - m && y < close.height - m); };
  const far = [], now = results.map(r => {
    const s = seen.get(r.id); if (!s || r.reason === CLASH || !whole(by.get(r.id))) return r;
    if (s.reason === WHY.small && r.result === RESULT.UNSURE) far.push(r.id);
    if (s.result === RESULT.UNSURE) return r.result === RESULT.UNSURE && s.reason !== WHY.small ? { ...s, closeup: true } : r; // 拍近了还是拿不准，就写拍近以后的原因
    if (s.result === r.result) return r;
    if (r.result === RESULT.UNSURE) return { ...s, closeup: true };
    return { ...r, result: RESULT.UNSURE, reason: CLASH, closeup: true };
  });
  return { now, far };
}

/**
 * 收下一张特写：对位置，对上了就更新结论。返回 { sure, pairs, score, H, results, changed, far }。
 * changed 是变了结论的元件；far 是拍进来了、但还是太小看不清的元件，要请人再靠近拍。
 */
export function addCloseup(base, close, board, side, results) {
  const found = alignCloseup(base, close, board, side); if (!found?.sure) return { sure: false, pairs: found?.pairs ?? 0, score: found?.score ?? 0, H: null, results, changed: [], far: [] };
  const { now, far } = inspectCloseup(close, board, found.H, side, results);
  return { sure: true, pairs: found.pairs, score: found.score, H: found.H, results: now, changed: now.filter((r, i) => r.result !== results[i].result).map(r => r.id), far };
}

/** 用“左上”“中间”这样的话说一块在哪，按人看到的方向。 */
export function whereabouts(board, box, side = 'top') {
  const B = board.box, x = ((box.minX + box.maxX) / 2 - B.minX) / (B.maxX - B.minX), y = ((box.minY + box.maxY) / 2 - B.minY) / (B.maxY - B.minY), u = side === 'bottom' ? 1 - x : x;
  const h = u < 0.36 ? '左' : u > 0.64 ? '右' : '', v = y > 0.64 ? '上' : y < 0.36 ? '下' : ''; return h && v ? h + v + '角' : h || v ? (h || v) + '边' : '中间';
}
