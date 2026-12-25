// 合成漏焊：把真实照片里焊着的元件抹掉，变成空焊盘。
// 板面取自同一张照片里真实露出的阻焊，焊盘的金属取自同一块板上真正裸露的焊盘，丝印按工程里的线补画。
// 同一个种子每次结果一样。
import { distToSegment, homography, inPolygon, project, rotate, bbox } from '../src/geom.js';
import { mainColors, shadeDist, toLab } from '../src/color.js';
import { KIND, bodyBox, componentBox, fillPolygon, paintBoard } from '../src/raster.js';

export function random(text) { // 由文字得到的随机数，和运行次数、先后顺序无关
  let h = 2166136261; for (const c of String(text)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return () => { h = h + 0x6d2b79f5 | 0; let t = Math.imul(h ^ h >>> 15, 1 | h); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)), mid = l => l.toSorted((a, b) => a - b)[l.length >> 1];
const box = (b, m) => [[b.minX - m, b.minY - m], [b.maxX + m, b.minY - m], [b.maxX + m, b.maxY + m], [b.minX - m, b.maxY + m]];
const inverse = H => { const q = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]; return homography(q.map(p => project(H, p)), q); };

/** 点到多边形边的距离，里面是正的。 */
const depth = (p, poly) => { let d = Infinity; for (let i = 0; i < poly.length; i++) d = Math.min(d, distToSegment(p, poly[i], poly[(i + 1) % poly.length])); return inPolygon(p, poly) ? d : -d; };

/**
 * 准备一张照片。H 是原照片的定位，empty 是人工答案里本来就没焊的位号。
 * 返回 erase(要抹的元件)，每次都从原照片开始。
 */
export function eraser(photo, board, H, side, empty = [], seed = '') {
  const { width: W, height: h, data } = photo, back = inverse(H), px = p => project(H, p), at = (x, y) => (y * W + x) * 4;
  const c0 = [(board.box.minX + board.box.maxX) / 2, (board.box.minY + board.box.maxY) / 2], scaleAt = p => { const o = px(p), a = px([p[0] + 10, p[1]]), b = px([p[0], p[1] + 10]); return Math.sqrt(Math.abs((a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]))) / 10; };
  const mine = board.components.filter(c => c.side === side), isEmpty = c => empty.includes(c.designator), real = mine.filter(c => !c.skip && !isEmpty(c));

  // 哪些像素是真实露出的板面。离元件太近的不要：高的元件在照片里会歪出去。
  const map = paintBoard(board, side, { size: 2000, grow: 4 }), bad = new Uint8Array(W * h).fill(1);
  const own = new Uint8Array(map.part.length); for (const c of mine) if (!c.skip && !isEmpty(c)) fillPolygon(map.w, map.h, box(bodyBox(c), 14).map(map.px), i => { own[i] = 1; });
  // 工程里说露着，照片里也可能被别的元件（例如插座的铁壳）压住，所以还要像板面的颜色。门槛很宽，只挡明显不是板面的。
  const cell = p => { const [a, b] = map.px(p).map(Math.floor); return a >= 0 && b >= 0 && a < map.w && b < map.h ? b * map.w + a : -1; }, rgb = (x, y) => { const i = at(clamp(Math.round(x), 0, W - 1), clamp(Math.round(y), 0, h - 1)); return [data[i], data[i + 1], data[i + 2]]; };
  const some = []; for (let k = 0; k < map.kind.length; k += 41) if (map.kind[k] === KIND.MASK && !own[k]) some.push(toLab(rgb(...px(project(map.toBoard, [k % map.w + 0.5, Math.floor(k / map.w) + 0.5]))))); 
  const tone = some.length > 50 ? mainColors(some, 4, 0.05).reduce((m, c) => c.share > m.share ? c : m).lab : [30, 0, 0], boardish = c => shadeDist(toLab(c), tone, 0.35, 2.4) < 30;
  for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) { const [a, b] = map.px(project(back, [x, y])), i = Math.floor(a), j = Math.floor(b); if (i >= 0 && j >= 0 && i < map.w && j < map.h) { const k = j * map.w + i; if (map.kind[k] === KIND.MASK && !own[k] && boardish(rgb(x, y))) bad[y * W + x] = 0; } }
  const sum = new Uint32Array((W + 1) * (h + 1)); for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < W; x++) { row += bad[y * W + x]; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row; }
  const clean = (x, y, w, t) => x >= 0 && y >= 0 && x + w <= W && y + t <= h && sum[(y + t) * (W + 1) + x + w] - sum[y * (W + 1) + x + w] - sum[(y + t) * (W + 1) + x] + sum[y * (W + 1) + x] === 0;

  // 整张照片的灯光：对露出的板面，红绿蓝各拟合一个平滑的二次曲面。用整张照片拟合，不看要抹的元件旁边是什么颜色。
  const lum = i => [Math.log(12 + data[i]), Math.log(12 + data[i + 1]), Math.log(12 + data[i + 2])], terms = (x, y) => { const u = x / W - 0.5, v = y / h - 0.5; return [1, u, v, u * u, u * v, v * v]; };
  const all = []; const step = Math.max(1, Math.round(Math.sqrt(W * h / 60000))); for (let y = 0; y < h; y += step) for (let x = 0; x < W; x += step) if (!bad[y * W + x]) all.push([terms(x, y), lum(at(x, y))]);
  const fits = [0, 1, 2].map(n => {
  let fit = [0, 0, 0, 0, 0, 0], pts = all; const val = t => t.reduce((s, v, i) => s + v * fit[i], 0);
  for (let it = 0; it < 3 && pts.length > 200; it++) {
    const A = Array.from({ length: 6 }, (_, i) => Array.from({ length: 7 }, (_, j) => pts.reduce((s, [t, l]) => s + t[i] * (j < 6 ? t[j] : l[n]), 0) + (i === j ? 1e-3 * pts.length : 0)));
    for (let i = 0; i < 6; i++) { for (let k = 0; k < 6; k++) if (k !== i) { const f = A[k][i] / A[i][i]; for (let j = i; j < 7; j++) A[k][j] -= f * A[i][j]; } } fit = A.map((r, i) => r[6] / r[i]);
    const res = pts.map(([t, l]) => Math.abs(l[n] - val(t))), cut = 2.5 * mid(res); pts = pts.filter((_, i) => res[i] <= cut);
  }
  return fit; });
  const light = (x, y) => { const t = terms(x, y); return fits.map(f => t.reduce((s, v, i) => s + v * f[i], 0)); };

  const ringed = d => { let n = 0; for (let i = 0; i < 24; i++) for (const g of [10, 20]) { const [x, y] = rotate([d.r + g, 0], i * 15); if (boardish(rgb(...px([d.p.center[0] + x, d.p.center[1] + y])))) n++; } return n >= 16; }; // 周围露着板面，才说明没有东西压在上面
  // 真正裸露的金属：没焊的焊盘、测试点、定位点、短接焊盘。
  const read = (x, y) => { x = clamp(x, 0, W - 1.01); y = clamp(y, 0, h - 1.01); const X = Math.floor(x), Y = Math.floor(y), p = x - X, q = y - Y, i = at(X, Y), j = i + W * 4; return [0, 1, 2].map(c => (data[i + c] * (1 - p) + data[i + 4 + c] * p) * (1 - q) + (data[j + c] * (1 - p) + data[j + 4 + c] * p) * q); };
  const bare = mine.filter(c => c.skip && c.skip !== '不在物料清单里' || isEmpty(c)).flatMap(c => c.pads).concat(board.components.filter(c => c.side !== side && c.skip).flatMap(c => c.pads).filter(p => p.hole)).filter(p => p.plated !== false).map(p => {
    const b = bbox(p.poly), k = scaleAt(p.center), r = Math.min(b.maxX - b.minX, b.maxY - b.minY) / 2, metal = (p.hole ? r - p.hole : 2 * r) * k, [x, y] = px(p.center); return { p, k, r, metal, hole: p.hole * k, inside: x > 2 && y > 2 && x < W - 2 && y < h - 2 };
  }).filter(d => d.inside && d.metal >= (d.hole ? 2.5 : 4) && ringed(d));
  // 边缘有多虚：从裸露焊盘中间往外走，亮度变化 10% 到 90% 用了多少像素。
  const widths = bare.filter(d => !d.hole).flatMap(({ p, k, r }) => [0, 90, 180, 270].map(a => { const [ux, uy] = rotate([1, 0], a), line = Array.from({ length: 41 }, (_, i) => { const t = r * 0.3 + i / 40 * r * 1.5, i4 = px([p.center[0] + ux * t, p.center[1] + uy * t]); return [t * k, read(...i4).reduce((s, v) => s + v, 0)]; }); const a0 = mid(line.slice(0, 8).map(q => q[1])), a1 = mid(line.slice(-8).map(q => q[1])); if (Math.abs(a0 - a1) < 90) return null; const f = line.map(([t, v]) => [t, (v - a0) / (a1 - a0)]), s = f.find(q => q[1] > 0.15), e = f.find(q => q[1] > 0.85); return s && e ? e[0] - s[0] : null; })).filter(v => v !== null);
  const soft = clamp(widths.length > 3 ? widths.sort((a, b) => a - b)[widths.length >> 2] * 1.4 : Math.max(W, h) / 900, 1.2, Math.max(2.5, Math.max(W, h) / 500)), cover = d => clamp(0.5 + d / soft, 0, 1);

  /** 从裸露金属上取一块质地：u、v 在 -1 到 1 之间。 */
  const metalAt = (d, u, v) => {
    if (!d.hole) return read(...px([d.p.center[0] + u * d.r * 0.62, d.p.center[1] + v * d.r * 0.62]));
    const a = (u + 1) * 90 + d.turn, t = d.p.hole + (d.r - d.p.hole) * (0.5 + 0.22 * v), [x, y] = rotate([t, 0], a); return read(...px([d.p.center[0] + x, d.p.center[1] + y]));
  };
  // 丝印的颜色：取露在外面的丝印线中间的颜色。
  const lines = [...board.art[side], ...mine.flatMap(c => c.silk)], inks = [];
  for (const l of lines) for (let i = 1; i < l.points.length && inks.length < 4000; i++) { const p = [(l.points[i - 1][0] + l.points[i][0]) / 2, (l.points[i - 1][1] + l.points[i][1]) / 2], [a, b] = map.px(p).map(Math.floor), k = b * map.w + a; if (a >= 0 && b >= 0 && a < map.w && b < map.h && !own[k]) inks.push(read(...px(p))); }
  const ink = inks.length > 5 ? inks.sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2])[Math.floor(inks.length * 0.8)] : null;

  /** 找一块干净的板面，随机挑，不挑“最像的”。 */
  function source(w, t, rnd) {
    for (let i = 0; i < 300; i++) { const x = Math.floor(rnd() * (W - w)), y = Math.floor(rnd() * (h - t)); if (clean(x, y, w, t)) return [x, y]; }
    const s = Math.max(1, Math.floor(Math.min(w, t) / 5)); let hit = null, n = 0; for (let y = 0; y + t <= h; y += s) for (let x = 0; x + w <= W; x += s) if (clean(x, y, w, t) && rnd() < 1 / ++n) hit = [x, y];
    return hit;
  }
  const F = 2; // 拼缝的过渡宽度
  function tiles(x, y, w, t, rnd, out) {
    const from = source(w + 2 * F, t + 2 * F, rnd); if (from) { out.push([x, y, w, t, ...from]); return true; }
    if (Math.max(w, t) < 8) return false;
    if (w >= t) { const a = w >> 1; return tiles(x, y, a, t, rnd, out) && tiles(x + a, y, w - a, t, rnd, out); }
    const a = t >> 1; return tiles(x, y, w, a, rnd, out) && tiles(x, y + a, w, t - a, rnd, out);
  }

  const smd = bare.filter(d => !d.hole), th = bare.filter(d => d.hole >= 2);
  /** 能不能抹，不能就说原因。 */
  function why(c) {
    if (c.skip || isEmpty(c)) return '本来就没有元件'; if (c.frame) return '插座或外框'; if (!bare.length) return '板上没有裸露的金属可以取样';
    if (c.pads.some(p => p.hole) && !th.length) return '板上没有空着的通孔可以取样';
    if (box(componentBox(c), 0).some(p => { const [x, y] = px(p); return x < 4 || y < 4 || x > W - 5 || y > h - 5; })) return '不完整地在照片里';
    const { area } = region(c), a = bbox(area); let all = 0, out = 0, ring = 0, odd = 0; for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) { const p = [a.minX + (a.maxX - a.minX) * (i + 0.5) / 40, a.minY + (a.maxY - a.minY) * (j + 0.5) / 40]; if (!inPolygon(p, area)) continue; all++; const k = cell(p); if (k < 0 || map.kind[k] === KIND.OUT) out++; }
    if (out > all * 0.1) return '伸出板边';
    const me = componentBox(c), size = (me.maxX - me.minX) * (me.maxY - me.minY); if (real.some(o => { if (o === c || o.frame) return false; const b = componentBox(o), w = Math.min(b.maxX, me.maxX) - Math.max(b.minX, me.minX), h = Math.min(b.maxY, me.maxY) - Math.max(b.minY, me.minY); return w > 0 && h > 0 && w * h > 0.05 * size; })) return '和别的元件叠在一起';
    for (let i = 0; i < 4; i++) for (let j = 0; j < 60; j++) for (const g of [5, 10]) { const [p, q] = [area[i], area[(i + 1) % 4]], t = (j + 0.5) / 60, l = Math.hypot(q[0] - p[0], q[1] - p[1]), at = [p[0] + (q[0] - p[0]) * t + (q[1] - p[1]) / l * g, p[1] + (q[1] - p[1]) * t - (q[0] - p[0]) / l * g], k = cell(at); if (k < 0 || map.kind[k] !== KIND.MASK || real.some(o => { if (o === c || o.frame) return false; const b = bodyBox(o); return at[0] > b.minX - 8 && at[0] < b.maxX + 8 && at[1] > b.minY - 8 && at[1] < b.maxY + 8; })) continue; ring++; if (!boardish(rgb(...px(at)))) odd++; }
    return ring > 10 && odd > ring * 0.3 ? '比工程里画的大，抹不干净' : '';
  }
  /** 要抹的范围：焊盘加外形，四周留一点余量。 */
  function region(c) {
    const k = scaleAt([c.x, c.y]), local = p => rotate([p[0] - c.x, p[1] - c.y], -c.angle), b = bbox([...c.pads.flatMap(p => p.poly), ...c.body.flat(), ...(c.body.length ? [] : c.silk.flatMap(s => s.points))].map(local)), m = Math.max(8, 3 / k, 0.05 * Math.max(b.maxX - b.minX, b.maxY - b.minY));
    return { k, area: box(b, m).map(p => { const [x, y] = rotate(p, c.angle); return [x + c.x, y + c.y]; }) };
  }

  function erase(list) {
    const out = new Uint8ClampedArray(data), done = [], failed = [];
    for (const c of list) {
      const no = why(c); if (no) { failed.push([c.designator, no]); continue; }
      const rnd = random(`${seed}|${side}|${c.designator}`), { k, area } = region(c), q = bbox(area.map(px));
      const x0 = clamp(Math.floor(q.minX), 0, W - 1), y0 = clamp(Math.floor(q.minY), 0, h - 1), w = Math.min(W, Math.ceil(q.maxX) + 1) - x0, t = Math.min(h, Math.ceil(q.maxY) + 1) - y0, parts = [];
      if (!tiles(x0, y0, w, t, rnd, parts)) { failed.push([c.designator, '找不到足够大的干净板面']); continue; }
      const acc = new Float32Array(w * t * 4), near = real.filter(o => o !== c && !o.frame && !list.includes(o)).map(o => componentBox(o)).filter(o => { const r = bbox(area); return o.minX < r.maxX && o.maxX > r.minX && o.minY < r.maxY && o.maxY > r.minY; });
      for (const [tx, ty, tw, tt, sx, sy] of parts) {
        const there = light(sx + F + tw / 2, sy + F + tt / 2), gain = light(tx + tw / 2, ty + tt / 2).map((v, n) => clamp(Math.exp(v - there[n]), 0.4, 2.5));
        for (let y = -F; y < tt + F; y++) for (let x = -F; x < tw + F; x++) {
          const X = tx + x - x0, Y = ty + y - y0; if (X < 0 || Y < 0 || X >= w || Y >= t) continue;
          const e = Math.min(x + F, y + F, tw + F - 1 - x, tt + F - 1 - y), a = Math.min(1, (e + 1) / (2 * F + 1)), i = at(sx + F + x, sy + F + y), j = (Y * w + X) * 4;
          for (let n = 0; n < 3; n++) acc[j + n] += a * clamp((data[i + n] + 12) * gain[n] - 12, 0, 255); acc[j + 3] += a;
        }
      }
      const pads = c.pads.map(p => { const l = p.hole ? th : smd.length ? smd : bare, d = { ...l[Math.floor(rnd() * l.length)], turn: rnd() * 360 }, r = bbox(p.poly); return { p, d, cx: (r.minX + r.maxX) / 2, cy: (r.minY + r.maxY) / 2, hw: (r.maxX - r.minX) / 2 || 1, hh: (r.maxY - r.minY) / 2 || 1, r }; });
      const silk = ink ? lines.filter(l => { const r = bbox(l.points), a = bbox(area); return r.minX < a.maxX && r.maxX > a.minX && r.minY < a.maxY && r.maxY > a.minY; }) : [];
      for (let y = 0; y < t; y++) for (let x = 0; x < w; x++) {
        const p = project(back, [x0 + x, y0 + y]), a = clamp(depth(p, area) * k / 2, 0, 1); if (!a || near.some(o => p[0] > o.minX && p[0] < o.maxX && p[1] > o.minY && p[1] < o.maxY)) continue;
        const j = (y * w + x) * 4; let v = [acc[j] / acc[j + 3], acc[j + 1] / acc[j + 3], acc[j + 2] / acc[j + 3]]; const mix = (to, s) => { if (s > 0) v = v.map((o, i) => o + (to[i] - o) * s); };
        for (const l of silk) { let d = Infinity; for (let i = 1; i < l.points.length; i++) d = Math.min(d, distToSegment(p, l.points[i - 1], l.points[i])); mix(ink, 0.92 * cover((l.width / 2 - d) * k)); }
        for (const { p: pad, d, cx, cy, hw, hh, r } of pads) {
          const reach = soft / k; if (p[0] < r.minX - reach || p[0] > r.maxX + reach || p[1] < r.minY - reach || p[1] > r.maxY + reach) continue;
          mix(metalAt(d, clamp((p[0] - cx) / hw, -1, 1), clamp((p[1] - cy) / hh, -1, 1)), cover(depth(p, pad.poly) * k));
          if (pad.hole) { const e = Math.hypot(p[0] - pad.center[0], p[1] - pad.center[1]), s = d.p.hole * 0.75 / pad.hole; mix(read(...px([d.p.center[0] + (p[0] - pad.center[0]) * s, d.p.center[1] + (p[1] - pad.center[1]) * s])), cover((pad.hole - e) * k)); }
        }
        const i = at(x0 + x, y0 + y); for (let n = 0; n < 3; n++) out[i + n] = out[i + n] * (1 - a) + v[n] * a;
      }
      done.push(c.designator);
    }
    return { photo: { width: W, height: h, data: out }, done, failed };
  }
  return { erase, why, soft, sources: { smd: smd.length, th: th.length }, parts: real, scale: scaleAt(c0) };
}

const LIN = Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2), GAMMA = v => 255 * clamp(v, 0, 1) ** (1 / 2.2);
const each = (photo, f) => { const { width, height } = photo, data = new Uint8ClampedArray(photo.data); for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) f(data, i, x, y); return { width, height, data }; };
const exposed = (photo, gain, noise, seed) => { const r = random(seed); return each(photo, (d, i, x, y) => { const g = gain(x / photo.width, y / photo.height); for (let c = 0; c < 3; c++) d[i + c] = GAMMA(LIN[photo.data[i + c]] * g[c]) + noise * (r() + r() + r() - 1.5); }); };
function blurred(photo, sigma) {
  const { width: W, height: h } = photo, r = Math.ceil(sigma * 3), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / 2 / sigma ** 2)), n = k.reduce((a, b) => a + b, 0); let a = photo.data;
  for (const [dx, dy] of [[1, 0], [0, 1]]) { const o = new Uint8ClampedArray(a.length); for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) { let R = 0, G = 0, B = 0; for (let i = -r; i <= r; i++) { const j = (clamp(y + dy * i, 0, h - 1) * W + clamp(x + dx * i, 0, W - 1)) * 4, w = k[i + r]; R += a[j] * w; G += a[j + 1] * w; B += a[j + 2] * w; } const j = (y * W + x) * 4; o[j] = R / n; o[j + 1] = G / n; o[j + 2] = B / n; o[j + 3] = 255; } a = o; }
  return { width: W, height: h, data: a };
}
/** 相机绕着板子歪 deg 度：真的按针孔相机算透视。元件的高度模拟不了。 */
function tilted(photo, deg, seed) {
  const { width: W, height: h, data } = photo, a = random(seed)() * 360, f = 1.4 * Math.max(W, h), t = deg * Math.PI / 180, q = [[-W / 2, -h / 2], [W / 2, -h / 2], [W / 2, h / 2], [-W / 2, h / 2]].map(p => { const [u, v] = rotate(p, a), z = f + v * Math.sin(t); return rotate([u * f / z, v * Math.cos(t) * f / z], -a); });
  const b = bbox(q), s = Math.min(W / (b.maxX - b.minX), h / (b.maxY - b.minY)), M = homography(q.map(p => [(p[0] - (b.minX + b.maxX) / 2) * s + W / 2, (p[1] - (b.minY + b.maxY) / 2) * s + h / 2]), [[0, 0], [W, 0], [W, h], [0, h]]);
  const rim = []; for (let x = 0; x < W; x += 9) for (const y of [0, h - 1]) { const i = (y * W + x) * 4; rim.push([data[i], data[i + 1], data[i + 2]]); } const bg = [0, 1, 2].map(c => mid(rim.map(p => p[c])));
  return each(photo, (d, i, x, y) => { const [u, v] = project(M, [x, y]), X = Math.floor(u), Y = Math.floor(v); if (X < 0 || Y < 0 || X + 1 >= W || Y + 1 >= h) { for (let c = 0; c < 3; c++) d[i + c] = bg[c]; return; } const p = u - X, r = v - Y, j = (Y * W + X) * 4; for (let c = 0; c < 3; c++) d[i + c] = (data[j + c] * (1 - p) + data[j + 4 + c] * p) * (1 - r) + (data[j + W * 4 + c] * (1 - p) + data[j + W * 4 + 4 + c] * p) * r; });
}
/** 拍摄条件。强度都写死，跑之前定好。 */
export const CONDITIONS = {
  原图: p => p,
  '斜拍 20°': (p, s) => tilted(p, 20, s), '斜拍 35°': (p, s) => tilted(p, 35, s),
  有点糊: p => blurred(p, Math.max(p.width, p.height) / 1200), 很糊: p => blurred(p, Math.max(p.width, p.height) / 500),
  偏暗: (p, s) => exposed(p, () => [0.25, 0.25, 0.25], 10, s), 一边亮一边暗: (p, s) => { const a = random(s)() * 2 * Math.PI; return exposed(p, (x, y) => { const g = 0.65 + 0.7 * ((x - 0.5) * Math.cos(a) + (y - 0.5) * Math.sin(a)); return [g, g, g]; }, 4, s); }, 黄色灯光: (p, s) => exposed(p, () => [1, 0.78, 0.45], 4, s),
};
