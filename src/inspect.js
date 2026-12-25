// 照片核对。浏览器和 Node 共用。图像格式统一为 {data: RGBA 字节数组, width, height}。
import { bbox, homography, project, rotate } from './geom.js';
import { colorDist, mainColors, shadeDist, toLab } from './color.js';
import { KIND, componentBox, paintBoard } from './raster.js';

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

export const RESULT = { MISSING: 'missing', PRESENT: 'present', UNSURE: 'unsure' };

const kindAt = (map, p) => { const [x, y] = map.px(p), a = Math.floor(x), b = Math.floor(y); return a < 0 || b < 0 || a >= map.w || b >= map.h ? -1 : b * map.w + a; };

/**
 * 元件本体盖住、但焊盘和丝印没盖住的位置。没焊元件时，这里露出的应当是阻焊。
 * edge 是离焊盘、丝印至少要留的距离（mil），照片越模糊留得越多。
 */
export function gapPoints(comp, map, edge = 0, n = 30) {
  const area = comp.body.flat().length >= 3 ? comp.body.flat() : comp.pads.flatMap(p => p.poly);
  const b = bbox(area.map(p => rotate([p[0] - comp.x, p[1] - comp.y], -comp.angle))), pts = [];
  const bare = p => { const k = kindAt(map, p); return k >= 0 && (map.kind[k] === KIND.MASK || map.kind[k] === KIND.TEXT); };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    // 边缘留一点余量，避免对位误差把板面算进来
    const lx = b.minX + (b.maxX - b.minX) * (0.08 + 0.84 * (i + 0.5) / n), ly = b.minY + (b.maxY - b.minY) * (0.08 + 0.84 * (j + 0.5) / n);
    const [rx, ry] = rotate([lx, ly], comp.angle), p = [rx + comp.x, ry + comp.y];
    if (bare(p) && (!edge || [[edge, 0], [-edge, 0], [0, edge], [0, -edge]].every(d => bare([p[0] + d[0], p[1] + d[1]])))) pts.push(p);
  }
  return { points: pts, cell: 0.84 ** 2 * (b.maxX - b.minX) * (b.maxY - b.minY) / (n * n) };
}

/** 元件周围露出的板面。 */
function boardPoints(comp, map, reach) {
  const own = componentBox(comp), step = Math.max(3, reach / 16), pts = [];
  for (let x = own.minX - reach; x <= own.maxX + reach; x += step) for (let y = own.minY - reach; y <= own.maxY + reach; y += step) {
    const k = kindAt(map, [x, y]); if (k >= 0 && map.kind[k] === KIND.MASK && !map.part[k]) pts.push([x, y]);
  }
  return pts;
}

/** 整块板的阻焊颜色。取露出最多的一种，再加上和它相近的（底下有没有铜皮，深浅会不同）。 */
function boardColors(map, look) {
  const all = []; for (let k = 0; k < map.kind.length; k++) if (map.kind[k] === KIND.MASK && !map.part[k]) all.push(k);
  const step = Math.max(1, Math.floor(all.length / 4000)), M = map.toBoard;
  const labs = look(all.filter((_, i) => i % step === 0).map(k => project(M, [k % map.w + 0.5, Math.floor(k / map.w) + 0.5]))).map(toLab);
  if (labs.length < 50) return [];
  const cs = mainColors(labs, 4, 0.05), top = cs.reduce((m, c) => c.share > m.share ? c : m);
  return cs.filter(c => colorDist(c.lab, top.lab) < 24);
}

/**
 * 逐个元件判断是否漏焊。只在证据足够时下结论，否则返回 unsure 并说明原因。
 * H 是从板子坐标到照片像素的单应矩阵。
 */
export function inspect(photo, board, H, side = 'top') {
  const map = paintBoard(board, side, { size: 2000, grow: 3 });
  const look = pts => pts.map(p => sample(photo, ...project(H, p))).filter(Boolean), whole = boardColors(map, look);
  return board.components.filter(c => c.side === side && !c.skip).map(comp => {
    const say = (result, reason, score = null) => ({ id: comp.id, designator: comp.designator, result, reason, score });
    const o = project(H, [comp.x, comp.y]), a = project(H, [comp.x + 10, comp.y]), b = project(H, [comp.x, comp.y + 10]);
    const pxPerMil = Math.sqrt(Math.abs((a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]))) / 10;
    if (gapPoints(comp, map).points.length < 20) return say(RESULT.UNSURE, '元件下面几乎全是焊盘，没有可比较的板面');
    const gap = gapPoints(comp, map, 1 / pxPerMil);
    if (gap.points.length < 10 || gap.points.length * gap.cell * pxPerMil ** 2 < 14) return say(RESULT.UNSURE, '照片里这个元件太小，请靠近一点拍');

    const seen = look(gap.points);
    if (seen.length < gap.points.length * 0.9) return say(RESULT.UNSURE, '元件不在照片范围内');

    let ref = [];
    for (const reach of [70, 140, 280]) {
      ref = look(boardPoints(comp, map, reach)).map(toLab).filter(p => whole.some(c => shadeDist(p, c.lab) < 14));
      if (ref.length >= 60) break;
    }
    const colors = ref.length >= 60 ? mainColors(ref) : whole;
    if (!colors.length) return say(RESULT.UNSURE, '周围没有露出的板面可以比较');
    const main = colors.reduce((m, c) => c.share > m.share ? c : m), limit = Math.max(8, Math.min(14, 2.5 * main.spread));
    const share = seen.map(toLab).filter(p => colors.some(c => shadeDist(p, c.lab) < limit)).length / seen.length;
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
