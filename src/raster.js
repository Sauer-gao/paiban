// 按工程把板面画成一张分类图：哪里露出阻焊、哪里是焊盘丝印、哪里说不准。
// 定位和核对用的是同一张图，浏览器和 Node 共用。
import { bbox } from './geom.js';

/** 分类：板外、露出的阻焊、焊盘或丝印或孔、说不准（过孔、图案内部、板边）、可能有文字。 */
export const KIND = { OUT: 0, MASK: 1, OTHER: 2, VAGUE: 3, TEXT: 4 };

export function fillPolygon(w, h, pts, put) {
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

export function strokeLine(w, h, pts, width, put) {
  const r = Math.max(width / 2, 0.6);
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / d * r, uy = (b[1] - a[1]) / d * r;
    fillPolygon(w, h, [[a[0] - ux - uy, a[1] - uy + ux], [b[0] + ux - uy, b[1] + uy + ux], [b[0] + ux + uy, b[1] + uy - ux], [a[0] - ux + uy, a[1] - uy - ux]], put);
  }
}

/**
 * 把零散的板框线段接成闭合轮廓；接不上就用外接矩形。
 * main 是主板，extras 是用邮票孔连着的小块（可能已经掰掉），holes 是板内开孔。
 */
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
  const inside = (l, o) => { const a = bbox(l), b = bbox(o); return a.minX >= b.minX && a.maxX <= b.maxX && a.minY >= b.minY && a.maxY <= b.maxY; };
  loops.sort((a, b) => size(b) - size(a));
  const outers = loops.filter((l, i) => !loops.slice(0, i).some(o => inside(l, o))), whole = outers.length ? size(outers.flat()) : 0;
  if (whole < 0.9 * size(rect) || size(outers[0]) < 0.3 * size(rect)) return { main: rect, extras: [], holes: [] };
  return { main: outers[0], extras: outers.slice(1), holes: loops.filter(l => !outers.includes(l)) };
}

/** 元件大概占的范围。没有外形数据时，封装丝印画的就是外形，也算进去。 */
export const bodyBox = c => bbox([...c.pads.flatMap(p => p.poly), ...c.body.flat(), ...(c.body.length ? [] : c.silk.flatMap(s => s.points))]);
export const componentBox = c => bbox([...c.pads.flatMap(p => p.poly), ...c.body.flat()]);
const boxPoly = (b, m) => [[b.minX - m, b.minY - m], [b.maxX + m, b.minY - m], [b.maxX + m, b.maxY + m], [b.minX - m, b.maxY + m]];

/**
 * 画分类图。size 是长边的像素数，margin 是四周留白占长边的比例，grow 是焊盘和丝印向外多画的宽度（mil）。
 * part 标出元件占的地方：焊了元件时，那里看到的是元件而不是板面。
 */
export function paintBoard(board, side, { size, margin = 0.04, grow = 0 } = {}) {
  const { minX, minY, maxX, maxY } = board.box, long = Math.max(maxX - minX, maxY - minY), s = size / long;
  const w = Math.round((maxX - minX) * s + 2 * margin * size), h = Math.round((maxY - minY) * s + 2 * margin * size), ox = margin * size - minX * s, oy = margin * size - minY * s;
  const kind = new Uint8Array(w * h), part = new Uint8Array(w * h), px = ([x, y]) => [x * s + ox, y * s + oy], set = k => i => { kind[i] = k; };
  const poly = (p, k) => { const q = p.map(px); fillPolygon(w, h, q, set(k)); if (grow && k === KIND.OTHER) strokeLine(w, h, [...q, q[0]], 2 * grow * s, set(k)); };
  const line = (p, width, k) => strokeLine(w, h, p.map(px), (width + 2 * grow) * s, set(k));
  const { main, extras, holes } = outlineOf(board);
  poly(main, KIND.MASK); holes.forEach(l => poly(l, KIND.OUT));
  line([...main, main[0]], 14, KIND.VAGUE); // 板边有倒角和毛边
  board.texts[side].forEach(t => poly(t, KIND.TEXT));
  for (const v of board.vias) poly(Array.from({ length: 12 }, (_, i) => [v.center[0] + (v.r + 2) * Math.cos(i * Math.PI / 6), v.center[1] + (v.r + 2) * Math.sin(i * Math.PI / 6)]), KIND.VAGUE);
  for (const a of board.art[side]) if (a.points.length > 3) poly(a.points, KIND.VAGUE); // 图案内部可能实心也可能空心
  for (const a of board.art[side]) line(a.points, a.width, KIND.OTHER);
  const mine = board.components.filter(c => c.side === side);
  mine.forEach(c => c.silk.forEach(l => line(l.points, l.width, KIND.OTHER)));
  board.components.forEach(c => c.pads.forEach(p => { if (c.side === side || p.hole) poly(p.poly, KIND.OTHER); }));
  board.freePads.forEach(p => { if (!p.side || p.side === side) poly(p.poly, KIND.OTHER); });
  extras.forEach(l => { poly(l, KIND.VAGUE); line([...l, l[0]], 40, KIND.VAGUE); });
  for (const c of mine) if (!c.skip && !c.frame) fillPolygon(w, h, boxPoly(bodyBox(c), 6).map(px), i => { part[i] = 1; });
  return { kind, part, w, h, scale: s, px, toBoard: [1 / s, 0, -ox / s, 0, 1 / s, -oy / s, 0, 0, 1] };
}
