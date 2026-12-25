// 照片核对。浏览器和 Node 共用。图像格式统一为 {data: RGBA 字节数组, width, height}。
import { bbox, distToSegment, homography, inPolygon, project, rotate } from './geom.js';

/** 摆正后的画布：底面朝人时左右翻转，和照片里看到的一致。 */
export function makeView(board, side = 'top', maxSize = 1800, margin = 40) {
  const { minX, minY, maxX, maxY } = board.box, W = maxX - minX + 2 * margin, H = maxY - minY + 2 * margin;
  const scale = Math.min(maxSize / Math.max(W, H), 4), flip = side === 'bottom';
  return {
    side, scale, width: Math.round(W * scale), height: Math.round(H * scale),
    toPx: ([x, y]) => [(flip ? maxX + margin - x : x - minX + margin) * scale, (maxY + margin - y) * scale],
    toBoard: ([u, v]) => [flip ? maxX + margin - u / scale : u / scale + minX - margin, maxY + margin - v / scale],
  };
}

/** 建议的定位点：板框四角，从看到的左上角开始顺时针。 */
export function cornerPoints(board, side = 'top') {
  const { minX, minY, maxX, maxY } = board.box, [l, r] = side === 'bottom' ? [maxX, minX] : [minX, maxX];
  return [[l, maxY], [r, maxY], [r, minY], [l, minY]];
}

export function sample(img, x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 + 1 >= img.width || y0 + 1 >= img.height) return null;
  const fx = x - x0, fy = y - y0, i = (y0 * img.width + x0) * 4, w = img.width * 4, d = img.data, out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    out[c] = (d[i + c] * (1 - fx) + d[i + 4 + c] * fx) * (1 - fy) + (d[i + w + c] * (1 - fx) + d[i + w + 4 + c] * fx) * fy;
  }
  return out;
}

const LIN = Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
export function toLab(rgb) {
  const [r, g, b] = rgb.map(v => LIN[Math.max(0, Math.min(255, Math.round(v)))]);
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
// 明暗受打光影响大，颜色更可靠，所以亮度差打折。
export const colorDist = (p, q) => Math.hypot(0.6 * (p[0] - q[0]), p[1] - q[1], p[2] - q[2]);

/** 把一组颜色分成几类，返回占比够大的类中心。 */
export function mainColors(labs, k = 3, minShare = 0.2) {
  const sorted = [...labs].sort((a, b) => a[0] - b[0]);
  let centers = Array.from({ length: k }, (_, i) => sorted[Math.floor((i + 0.5) * sorted.length / k)]), groups = [];
  for (let it = 0; it < 12; it++) {
    groups = centers.map(() => []);
    for (const p of labs) {
      let best = 0;
      for (let i = 1; i < k; i++) if (colorDist(p, centers[i]) < colorDist(p, centers[best])) best = i;
      groups[best].push(p);
    }
    centers = groups.map((g, i) => g.length ? [0, 1, 2].map(a => g.reduce((s, p) => s + p[a], 0) / g.length) : centers[i]);
  }
  return centers.map((c, i) => ({
    lab: c, share: groups[i].length / labs.length,
    spread: groups[i].length ? groups[i].reduce((s, p) => s + colorDist(p, c), 0) / groups[i].length : 0,
  })).filter(c => c.share >= minShare);
}

const grow = (b, m) => ({ minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m });
const inBox = ([x, y], b) => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
const nearLine = (p, s, m) => s.points.some((q, i) => i && distToSegment(p, s.points[i - 1], q) < s.width / 2 + m);
export const componentBox = c => bbox([...c.pads.flatMap(p => p.poly), ...c.body.flat()]);

/** 元件本体盖住、但焊盘和丝印没盖住的位置。没焊元件时，这里露出的应当是阻焊。 */
export function gapPoints(comp, n = 26) {
  const area = comp.body.flat().length >= 3 ? comp.body.flat() : comp.pads.flatMap(p => p.poly);
  const back = area.map(p => rotate([p[0] - comp.x, p[1] - comp.y], -comp.angle)), b = bbox(back), pts = [];
  const pads = comp.pads.map(p => ({ poly: p.poly, box: grow(bbox(p.poly), 3) }));
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    // 边缘留一点余量，避免对位误差把板面算进来
    const lx = b.minX + (b.maxX - b.minX) * (0.08 + 0.84 * (i + 0.5) / n), ly = b.minY + (b.maxY - b.minY) * (0.08 + 0.84 * (j + 0.5) / n);
    const [rx, ry] = rotate([lx, ly], comp.angle), p = [rx + comp.x, ry + comp.y];
    if (pads.some(q => inBox(p, q.box)) || comp.silk.some(s => nearLine(p, s, 3))) continue;
    pts.push(p);
  }
  return pts;
}

/** 元件周围裸露板面的取样位置。 */
function boardPoints(board, comp, boxes, reach) {
  const own = componentBox(comp), area = grow(own, reach), step = Math.max(3, reach / 16), pts = [];
  const vias = board.vias.filter(v => inBox(v.center, grow(area, v.r)));
  for (let x = area.minX; x <= area.maxX; x += step) for (let y = area.minY; y <= area.maxY; y += step) {
    const p = [x, y];
    if (!inBox(p, grow(board.box, -8)) || boxes.some(b => inBox(p, b)) || vias.some(v => Math.hypot(x - v.center[0], y - v.center[1]) < v.r + 3)) continue;
    pts.push(p);
  }
  return pts;
}

export const RESULT = { MISSING: 'missing', PRESENT: 'present', UNSURE: 'unsure' };

/**
 * 逐个元件判断是否漏焊。只在证据足够时下结论，否则返回 unsure 并说明原因。
 * H 是从板子坐标到照片像素的单应矩阵。
 */
export function inspect(photo, board, H, side = 'top') {
  const comps = board.components.filter(c => c.side === side), parts = comps.filter(c => !c.skip);
  const boxes = comps.map(c => grow(bbox([...c.pads.flatMap(p => p.poly), ...c.body.flat(), ...c.silk.flatMap(s => s.points)]), 8));
  const look = pts => pts.map(p => sample(photo, ...project(H, p))).filter(Boolean);
  return parts.map(comp => {
    const say = (result, reason, score = null) => ({ id: comp.id, designator: comp.designator, result, reason, score });
    const gap = gapPoints(comp);
    if (gap.length < 20) return say(RESULT.UNSURE, '元件下面几乎全是焊盘，没有可比较的板面');
    const o = project(H, [comp.x, comp.y]), a = project(H, [comp.x + 10, comp.y]), b = project(H, [comp.x, comp.y + 10]);
    const pxPerMil = Math.sqrt(Math.abs((a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]))) / 10;
    const gb = bbox(gap.map(p => rotate([p[0] - comp.x, p[1] - comp.y], -comp.angle)));
    if (Math.min(gb.maxX - gb.minX, gb.maxY - gb.minY) * pxPerMil < 5) return say(RESULT.UNSURE, '照片里这个元件太小，请靠近一点拍');

    const seen = look(gap);
    if (seen.length < gap.length * 0.9) return say(RESULT.UNSURE, '元件不在照片范围内');
    if (seen.filter(c => Math.min(...c) > 247).length > seen.length * 0.4) return say(RESULT.UNSURE, '反光太强，请换个角度拍');

    let ref = [];
    for (const reach of [70, 140, 280]) { ref = look(boardPoints(board, comp, boxes, reach)); if (ref.length >= 60) break; }
    if (ref.length < 60) return say(RESULT.UNSURE, '周围没有露出的板面可以比较');
    const colors = mainColors(ref.map(toLab)), main = colors.reduce((m, c) => c.share > m.share ? c : m);
    const limit = Math.max(7, Math.min(14, 2.5 * main.spread));
    const share = seen.map(toLab).filter(p => colors.some(c => colorDist(p, c.lab) < limit)).length / seen.length;
    const score = Math.round(share * 100) / 100;
    if (share < 0.35) return say(RESULT.PRESENT, '本体位置的颜色和板面明显不同', score);
    // 黑板或白板上，元件本体可能和板面同色，不能凭颜色说漏焊。
    if (Math.hypot(main.lab[1], main.lab[2]) < 9) return say(RESULT.UNSURE, '板子颜色和元件接近，请人工看一眼', score);
    if (share > 0.7) return say(RESULT.MISSING, '本体位置露出了板面', score);
    return say(RESULT.UNSURE, '看不准，请人工看一眼', score);
  });
}

/** 由四个（或更多）定位点直接得到核对结果。 */
export function inspectWithPoints(photo, board, boardPts, photoPts, side = 'top') {
  return inspect(photo, board, homography(boardPts, photoPts), side);
}
