// 命令行用的出图：摆正的标注图，和单个元件的“照片 | 工程图”对照小图。网页自己用画布画，不用这个文件。
import { mul, project } from './geom.js';
import { makeView, sample } from './inspect.js';
import { componentBox, fillPolygon, strokeLine } from './raster.js';

const COLOR = { missing: [255, 77, 66], unsure: [255, 194, 51], present: [88, 214, 141] };
const blank = (width, height, c = [0, 0, 0]) => { const data = new Uint8ClampedArray(width * height * 4); for (let i = 0; i < data.length; i += 4) data.set([...c, 255], i); return { data, width, height }; };
const pen = (img, c) => i => { img.data[i * 4] = c[0]; img.data[i * 4 + 1] = c[1]; img.data[i * 4 + 2] = c[2]; };
const boxLine = (b, m) => [[b.minX - m, b.minY - m], [b.maxX + m, b.minY - m], [b.maxX + m, b.maxY + m], [b.minX - m, b.maxY + m], [b.minX - m, b.minY - m]];
/** 1 脚。没有数字 1 时认常见的极性标记。 */
const pin1 = c => c.pads.find(p => p.num === '1') ?? c.pads.find(p => /^(A1|K|\+)$/.test(p.num));

/** 整块板：照片按工程摆正，红框疑似漏焊，黄框要人工看，绿框有元件。 */
export function drawResult(photo, board, H, side, results) {
  const v = makeView(board, side), img = blank(v.width, v.height), by = new Map(board.components.map(c => [c.id, c]));
  for (let y = 0, i = 0; y < v.height; y++) for (let x = 0; x < v.width; x++, i += 4) { const c = sample(photo, ...project(H, v.toBoard([x, y]))); if (c) img.data.set([c[0], c[1], c[2]], i); }
  const order = ['present', 'unsure', 'missing'], width = Math.max(3, v.width / 450);
  for (const r of [...results].sort((a, b) => order.indexOf(a.result) - order.indexOf(b.result))) strokeLine(v.width, v.height, boxLine(componentBox(by.get(r.id)), 20).map(v.toPx), width, pen(img, COLOR[r.result]));
  return img;
}

/** 单个元件：左边照片，右边工程图，红点是 1 脚。给人看，也给能看图的模型看。 */
export function drawPart(photo, board, H, side, c, size = 360) {
  const v = makeView(board, side), b = componentBox(c), half = Math.max(b.maxX - b.minX, b.maxY - b.minY) * 0.75 + 12, mid = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  const flip = Math.sign(v.toPx([mid[0] + 1, mid[1]])[0] - v.toPx(mid)[0]), k = 2 * half / size;
  const toBoard = [flip * k, 0, mid[0] - flip * half, 0, -k, mid[1] + half, 0, 0, 1], G = mul(H, toBoard);
  const px = p => [(p[0] - toBoard[2]) / toBoard[0], (p[1] - toBoard[5]) / toBoard[4]], gap = 8, W = size * 2 + gap, img = blank(W, size, [255, 255, 255]);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const s = sample(photo, ...project(G, [x, y])); img.data.set(s ? [s[0], s[1], s[2]] : [0, 0, 0], (y * W + x) * 4); }
  const plan = blank(size, size, [23, 66, 47]), mask = color => pen(plan, color);
  for (const p of c.pads) fillPolygon(size, size, p.poly.map(px), mask([201, 180, 106]));
  for (const s of c.silk) strokeLine(size, size, s.points.map(px), Math.max(2, s.width / k), mask([238, 242, 238]));
  for (const l of c.body) strokeLine(size, size, [...l, l[0]].map(px), 2, mask([142, 197, 255]));
  const one = pin1(c); if (one) { const q = px(one.center); strokeLine(size, size, [[q[0] - 1, q[1]], [q[0] + 1, q[1]]], 16, mask([255, 45, 45])); }
  for (let y = 0; y < size; y++) img.data.set(plan.data.subarray(y * size * 4, (y + 1) * size * 4), (y * W + size + gap) * 4);
  return img;
}
