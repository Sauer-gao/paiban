// 照片核对。浏览器和 Node 共用。图像格式统一为 {data: RGBA 字节数组, width, height}。
import { bbox, distToSegment, homography, mul, project, rotate } from './geom.js';
import { blendDist, chroma, colorDist, mainColors, middle, shadeDist, tintDist, toLab } from './color.js';
import { KIND, componentBox, outlineOf, paintBoard } from './raster.js';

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

/** 按工程把照片摆正：正上方看、横平竖直，和 makeView 的坐标一致。照片外面的地方是黑的。 */
export function flatten(photo, board, H, side = 'top') {
  const v = makeView(board, side), data = new Uint8ClampedArray(v.width * v.height * 4);
  for (let y = 0, i = 0; y < v.height; y++) for (let x = 0; x < v.width; x++, i += 4) {
    const c = sample(photo, ...project(H, v.toBoard([x, y])));
    if (c) { data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; } data[i + 3] = 255;
  }
  return { data, width: v.width, height: v.height };
}

export const RESULT = { MISSING: 'missing', PRESENT: 'present', UNSURE: 'unsure' };
export const WHY = { small: '照片里这个元件太小，请靠近一点拍', color: '板子颜色和元件接近，请人工看一眼', frame: '里面还有别的元件，像是插座或外框，请人工看一眼', noBoard: '元件下面几乎全是焊盘和丝印，没有可比较的板面', edge: '焊盘贴着板边，本体可能伸在板外，请人工看一眼' };

const kindAt = (map, p) => { const [x, y] = map.px(p), a = Math.floor(x), b = Math.floor(y); return a < 0 || b < 0 || a >= map.w || b >= map.h ? -1 : b * map.w + a; };

const spans = list => { // 合并重叠的区间
  const out = []; for (const [a, b] of list.sort((p, q) => p[0] - q[0])) { if (out.length && a <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], b); else out.push([a, b]); } return out;
};

/**
 * 元件本体一定会盖住的范围（元件自身坐标系里的若干矩形）。
 * 有外形数据就用外形；没有就看焊盘排布：本体在两排焊盘之间，同一排引脚之间往往本来就露着板面。
 */
function coveredRects(comp) {
  const local = pts => bbox(pts.map(p => rotate([p[0] - comp.x, p[1] - comp.y], -comp.angle)));
  if (comp.body.flat().length >= 3) return [local(comp.body.flat())];
  const pads = comp.pads.map(p => local(p.poly)), b = local(comp.pads.flatMap(p => p.poly)), W = b.maxX - b.minX, H = b.maxY - b.minY;
  const gaps = l => l.slice(1).map((s, i) => [l[i][1], s[0]]), widest = l => Math.max(0, ...l.map(g => g[1] - g[0]));
  const gx = gaps(spans(pads.map(p => [p.minX, p.maxX]))), gy = gaps(spans(pads.map(p => [p.minY, p.maxY]))), wx = widest(gx), wy = widest(gy);
  // 丝印框明显偏向焊盘的一侧（弯脚排针、立着的模块、贴片稳压管）：本体在焊盘旁边，不在焊盘上面
  const s = comp.silk.length ? local(comp.silk.flatMap(l => l.points)) : b;
  const beside = [[{ ...s, maxY: b.minY }, H], [{ ...s, minY: b.maxY }, H], [{ ...s, maxX: b.minX }, W], [{ ...s, minX: b.maxX }, W]]
    .map(([r, thick]) => ({ r, w: r.maxX - r.minX, h: r.maxY - r.minY, thick })).filter(q => q.w > 0 && q.h > 0 && Math.min(q.w, q.h) > 1.2 * q.thick).sort((p, q) => q.w * q.h - p.w * p.h)[0];
  if (beside) return [beside.r];
  const holes = comp.pads.every(p => p.hole);
  if (holes && (!gx.length || !gy.length)) return [b]; // 单排直插，塑料座盖住整排
  if (Math.max(wx / W, wy / H) < 0.12 && gx.length && gy.length) { // 四边都有引脚：取中间
    const r = { ...b };
    for (const p of pads) {
      if (p.minX - b.minX < 0.04 * W && p.maxX < (b.minX + b.maxX) / 2) r.minX = Math.max(r.minX, p.maxX);
      if (b.maxX - p.maxX < 0.04 * W && p.minX > (b.minX + b.maxX) / 2) r.maxX = Math.min(r.maxX, p.minX);
      if (p.minY - b.minY < 0.04 * H && p.maxY < (b.minY + b.maxY) / 2) r.minY = Math.max(r.minY, p.maxY);
      if (b.maxY - p.maxY < 0.04 * H && p.minY > (b.minY + b.maxY) / 2) r.maxY = Math.min(r.maxY, p.minY);
    }
    return r.maxX > r.minX && r.maxY > r.minY ? [r] : [b];
  }
  if (!gx.length || !gy.length) { // 只有一排焊盘：本体在丝印框里、焊盘那一排的旁边
    const side = [{ ...s, maxY: b.minY }, { ...s, minY: b.maxY }, { ...s, maxX: b.minX }, { ...s, minX: b.maxX }]
      .filter(r => r.maxX > r.minX && r.maxY > r.minY).map(r => ({ r, size: (r.maxX - r.minX) * (r.maxY - r.minY) })).sort((p, q) => q.size - p.size)[0];
    if (gx.length + gy.length > 1 && side && side.size > 0.5 * W * H) return [side.r];
  }
  if (!gx.length && !gy.length) return [b];
  return wx * H >= wy * W ? gx.filter(g => g[1] - g[0] > wx / 2).map(g => ({ ...b, minX: g[0], maxX: g[1] })) : gy.filter(g => g[1] - g[0] > wy / 2).map(g => ({ ...b, minY: g[0], maxY: g[1] }));
}

/**
 * 元件本体盖住、但焊盘和丝印没盖住的位置。没焊元件时，这里露出的应当是阻焊。
 * edge 是离焊盘、丝印至少要留的距离（mil），照片越模糊留得越多。
 */
export function gapPoints(comp, map, edge = 0, n = 30) {
  const pts = [], rects = coveredRects(comp), size = rects.map(b => (b.maxX - b.minX) * (b.maxY - b.minY)), total = size.reduce((a, b) => a + b, 0);
  const bare = p => { const k = kindAt(map, p); return k >= 0 && (map.kind[k] === KIND.MASK || map.kind[k] === KIND.TEXT); };
  rects.forEach((b, k) => { const nx = Math.max(3, Math.min(90, Math.round(n * Math.sqrt(size[k] / total * (b.maxX - b.minX) / (b.maxY - b.minY))))), ny = Math.max(3, Math.min(90, Math.round(n * n * size[k] / total / nx)));
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    // 边缘留一点余量，避免对位误差把板面算进来
    const lx = b.minX + (b.maxX - b.minX) * (0.08 + 0.84 * (i + 0.5) / nx), ly = b.minY + (b.maxY - b.minY) * (0.08 + 0.84 * (j + 0.5) / ny);
    const [rx, ry] = rotate([lx, ly], comp.angle), p = [rx + comp.x, ry + comp.y];
    if (bare(p) && (!edge || [[edge, 0], [-edge, 0], [0, edge], [0, -edge]].every(d => bare([p[0] + d[0], p[1] + d[1]])))) pts.push(p);
  } });
  return { points: pts, cell: 0.84 ** 2 * total / (n * n) };
}

/** 焊盘上取色的位置。带孔的焊盘避开孔，取孔外的一圈。 */
function padPoints(pad) {
  if (!pad.hole) return [pad.center];
  const [x, y] = pad.center;
  return pad.poly.map(([a, b]) => { const d = Math.hypot(a - x, b - y) || 1, k = (d + pad.hole) / 2 / d; return [x + (a - x) * k, y + (b - y) * k]; });
}

/** 元件周围露出的板面。 */
function boardPoints(comp, map, reach, edge) {
  const own = componentBox(comp), step = Math.max(3, reach / 16), pts = [], bare = p => { const k = kindAt(map, p); return k >= 0 && map.kind[k] === KIND.MASK && !map.part[k]; };
  for (let x = own.minX - reach; x <= own.maxX + reach; x += step) for (let y = own.minY - reach; y <= own.maxY + reach; y += step) {
    if ([[0, 0], [edge, 0], [-edge, 0], [0, edge], [0, -edge]].every(d => bare([x + d[0], y + d[1]]))) pts.push([x, y]);
  }
  return pts;
}

/** 整块板的阻焊颜色。取露出最多的一种，再加上和它相近的（底下有没有铜皮，深浅会不同）。 */
function boardColors(map, look) {
  const all = []; for (let k = 0; k < map.kind.length; k++) if (map.kind[k] === KIND.MASK && !map.part[k]) all.push(k);
  const step = Math.max(1, Math.floor(all.length / 4000)), M = map.toBoard;
  const labs = look(all.filter((_, i) => i % step === 0).map(k => project(M, [k % map.w + 0.5, Math.floor(k / map.w) + 0.5]))).map(toLab);
  if (labs.length < 50) return { colors: [], base: null };
  const cs = mainColors(labs, 4, 0.05), top = cs.reduce((m, c) => c.share > m.share ? c : m);
  const colors = cs.filter(c => colorDist(c.lab, top.lab) < 24);
  return { colors, base: middle(labs.filter(p => colors.some(c => shadeDist(p, c.lab) < 14))) };
}

/** 板子背后的颜色。空着的通孔里看到的就是它。 */
function backdrop(map, look) {
  const pts = []; for (let k = 0; k < map.kind.length; k += 97) if (map.kind[k] === KIND.OUT) pts.push(project(map.toBoard, [k % map.w + 0.5, Math.floor(k / map.w) + 0.5]));
  const labs = look(pts).map(toLab); return labs.length < 20 ? null : middle(labs);
}

/**
 * 照片偏暗时要乘多少倍。板上最亮的是焊盘和白字，拍得正常时接近全白，用它们当参照。
 * 参照够亮就不动（返回 1）；最多提到 3 倍，再暗的照片里噪点太多，提亮了也不可信。
 */
function lift(map, look) {
  const all = []; for (let k = 0; k < map.kind.length; k++) if (map.kind[k] !== KIND.OUT) all.push(k);
  const step = Math.max(1, Math.floor(all.length / 20000)), lum = look(all.filter((_, i) => i % step === 0).map(k => project(map.toBoard, [k % map.w + 0.5, Math.floor(k / map.w) + 0.5]))).map(c => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]).sort((a, b) => a - b);
  const top = lum[Math.floor(0.99 * (lum.length - 1))] ?? 255; return top < 180 ? Math.min(3, 240 / Math.max(1, top)) : 1;
}

/**
 * 逐个元件判断是否漏焊。只在证据足够时下结论，否则返回 unsure 并说明原因。
 * H 是从板子坐标到照片像素的单应矩阵。slack 是定位可能差多少像素。
 */
export function inspect(photo, board, H, side = 'top', slack = 1.2) {
  const map = paintBoard(board, side, { size: 2000, grow: 3 }), gain = lift(map, pts => pts.map(p => sample(photo, ...project(H, p))).filter(Boolean));
  const [mid, ...near] = [[0, 0], [slack, 0], [-slack, 0], [0, slack], [0, -slack]].map(([x, y]) => judge(photo, board, mul([1, 0, x, 0, 1, y, 0, 0, 1], H), side, map, gain));
  // 定位差一两个像素是常事。挪一点就不成立的结论交给人看。说“有元件”要更严：说错了就没人再去看那个位置。
  const holds = (r, i) => near.every(l => r.result === RESULT.PRESENT ? l[i].result === RESULT.PRESENT : l[i].result !== RESULT.PRESENT);
  return mid.map((r, i) => r.result === RESULT.UNSURE || holds(r, i) ? r : { ...r, result: RESULT.UNSURE, reason: '证据不够清楚，请人工看一眼' });
}

function judge(photo, board, H, side, map, gain) {
  const rim = outlineOf(board).main, atEdge = c => c.pads.filter(p => p.poly.some(q => rim.some((a, i) => distToSegment(q, a, rim[(i + 1) % rim.length]) < 15))).length > c.pads.length / 2;
  const raw = pts => pts.map(p => sample(photo, ...project(H, p))).filter(Boolean), look = gain === 1 ? raw : pts => raw(pts).map(c => c.map(v => Math.min(255, v * gain))), { colors: whole, base } = boardColors(map, look), behind = backdrop(map, look);
  return board.components.filter(c => c.side === side && !c.skip).map(comp => {
    const say = (result, reason, score = null) => ({ id: comp.id, designator: comp.designator, result, reason, score });
    if (comp.frame) return say(RESULT.UNSURE, WHY.frame);
    const o = project(H, [comp.x, comp.y]), a = project(H, [comp.x + 10, comp.y]), b = project(H, [comp.x, comp.y + 10]);
    const pxPerMil = Math.sqrt(Math.abs((a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]))) / 10;
    if (gapPoints(comp, map).points.length < 20) return say(RESULT.UNSURE, WHY.noBoard);
    // 离焊盘越远越干净，所以先要求远一点，不够再放宽。
    let gap; for (const px of [3, 2, 1]) { gap = gapPoints(comp, map, px / pxPerMil); if (gap.points.length >= 20 && gap.points.length * gap.cell * pxPerMil ** 2 >= 30) break; }
    if (gap.points.length < 10 || gap.points.length * gap.cell * pxPerMil ** 2 < 14) return say(RESULT.UNSURE, WHY.small);

    const seen = look(gap.points);
    if (seen.length < gap.points.length * 0.9) return say(RESULT.UNSURE, '元件不在照片范围内');

    let ref = [];
    for (const reach of [70, 140, 280]) {
      ref = look(boardPoints(comp, map, reach, 1.5 / pxPerMil)).map(toLab).filter(p => whole.some(c => shadeDist(p, c.lab) < 14));
      if (ref.length >= 60) break;
    }
    const colors = ref.length >= 60 ? [...mainColors(ref), { lab: base, share: 0, spread: 0 }] : whole;
    if (!colors.length) return say(RESULT.UNSURE, '周围没有露出的板面可以比较');
    const main = colors.reduce((m, c) => c.share > m.share ? c : m), limit = Math.max(8, Math.min(14, 2.5 * main.spread));
    const labs = seen.map(toLab), part = f => labs.filter(p => colors.some(c => f(p, c.lab) < limit)).length / labs.length;
    const metal = look(comp.pads.flatMap(padPoints)).map(toLab), mid = middle(labs), pad = metal.length ? middle(metal) : [70, 0, 0];
    const share = part((p, c) => blendDist(p, c, pad, 0.4)), tint = tintDist(mid, base), score = Math.round(share * 100) / 100;
    // 反光、阴影、搭在上面的线缆不会正好停在元件边上。紧挨着元件的板面也是这个颜色，就不能说这是元件。
    const around = look(boardPoints(comp, map, 30, 1 / pxPerMil)).map(toLab), spill = around.length < 12 ? 0 : around.filter(p => colorDist(p, mid) < 12 && !whole.some(c => shadeDist(p, c.lab) < 9)).length / around.length;
    const own = componentBox(comp), small = Math.max(own.maxX - own.minX, own.maxY - own.minY) < 160;
    if (small && spill > 0.15) return say(RESULT.UNSURE, '有反光、阴影或别的东西挡着，请人工看一眼', score);
    if (share < 0.35) return say(RESULT.PRESENT, '本体位置的颜色和板面明显不同', score);
    // 黑板或白板上，元件本体可能和板面同色，不能凭颜色说漏焊。太暗时看到的颜色多半来自灯光，也不能信。
    if (chroma(base) < 9 || base[0] < 18) return say(RESULT.UNSURE, WHY.color, score);
    // 色调偏灰，但大部分点又像板面：两个证据打架，不下结论（黄色灯光下的蓝板子就是这样）。
    if (share < 0.6 && tint > 0.58 && chroma(base) > 20) return say(RESULT.PRESENT, '本体位置没有板子的颜色', score);
    // 提亮会把噪点一起放大，颜色没那么可信，要更像板面才能说漏焊。
    if (share < 0.6 || tint > (gain > 1 ? 0.3 : 0.4)) return say(RESULT.UNSURE, '看不准，请人工看一眼', score);
    // 真空着的话，焊盘应当是金属色，和旁边的板面不一样；一样说明有东西整个盖住了，或者这块板上根本没有这几个焊盘。
    if (colorDist(pad, mid) < 14) return say(RESULT.UNSURE, '看不到焊盘，请人工看一眼', score);
    // 插件的孔里如果看到的是焊锡，说明已经焊过，只是本体不在设计文件说的位置（例如换成了弯脚排针）。
    const through = comp.pads.filter(p => p.hole), filled = through.filter(p => { const c = look([p.center])[0], ring = look(padPoints(p)).map(toLab); return c && ring.length && toLab(c)[0] > middle(ring)[0] - 12 && !(behind && colorDist(toLab(c), behind) < 15); });
    if (through.length && filled.length > through.length / 2) return say(RESULT.UNSURE, '孔里像是有焊锡，请人工看一眼', score);
    if (!through.length && atEdge(comp)) return say(RESULT.UNSURE, WHY.edge, score);
    return say(RESULT.MISSING, '本体位置露出了板面' + (comp.dnp ? `。工程里的值写着“${comp.value}”，可能本来就不用焊` : ''), score);
  });
}

/** 过半元件都要人工看时，用一句话说清主要原因和怎么办；其他时候返回 null。 */
export function advice(results) {
  const unsure = results.filter(r => r.result === RESULT.UNSURE), n = unsure.length, count = why => unsure.filter(r => r.reason === why).length, small = count(WHY.small), color = count(WHY.color);
  if (n < 3 || n <= results.length / 2) return null;
  const head = `${results.length} 个元件里有 ${n} 个要人工看。`;
  // 太小的元件还没轮到比颜色。其余的如果多半是颜色问题，重拍也没用，要先说清楚，免得白跑一趟。
  if (small >= n / 2) return `${head}主要是照片太小，${small} 个看不清，请靠近一点或用更高的分辨率重拍。${color > 0 && color >= (results.length - small) / 2 ? '不过这块板的颜色和元件接近，重拍后多半还是要人工看。' : ''}`;
  if (color >= n / 2) return `${head}主要是板子颜色和元件太接近，${color} 个没法自动判断。如果是拍得太暗，请在亮一点的地方重拍；黑色、白色、灰色的板子只能逐个看。`;
  return `${head}原因写在每个元件里。${small ? `其中 ${small} 个是照片里太小，靠近重拍会好一些。` : ''}`;
}

/** 由四个（或更多）定位点直接得到核对结果。 */
export function inspectWithPoints(photo, board, boardPts, photoPts, side = 'top') {
  return inspect(photo, board, homography(boardPts, photoPts), side);
}
