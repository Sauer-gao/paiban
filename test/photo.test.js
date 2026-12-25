// 用真实照片测。照片和工程来自 PowerMUX-54，出处见 examples/NOTICE.md。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { align } from '../src/align.js';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { homography, project } from '../src/geom.js';
import { cornerPoints, inspect } from '../src/inspect.js';
import { decodeJpeg, orient } from '../src/jpeg.js';

const dir = fileURLToPath(new URL('../examples/powermux54/', import.meta.url)), load = d => buildBoard(loadPcb(openProject(d)));
const board = load(dir), photo = decodeJpeg(fs.readFileSync(dir + 'photo-top.jpg'));
const missing = (img, H) => inspect(img, board, H, 'top').filter(r => r.result === 'missing').map(r => r.designator);
// 人工在照片上量的板角，左上、右上、右下、左下
const CORNERS = [[180, 137], [1753, 91], [1784, 1372], [207, 1406]];
const offBy = (H, want) => Math.max(...cornerPoints(board, 'top').map((p, i) => { const q = project(H, p); return Math.hypot(q[0] - want[i][0], q[1] - want[i][1]); }));

test('真实照片：自动找准板子，正好查出没焊的 C4 和 J3', () => {
  const r = align(photo, board, 'top');
  assert.ok(r.sure); assert.ok(offBy(r.H, CORNERS) < 10, `角点差 ${offBy(r.H, CORNERS)} 像素`);
  assert.deepEqual(missing(photo, r.H), ['C4', 'J3']);
  const all = inspect(photo, board, r.H, 'top');
  assert.equal(all.length, 75); assert.ok(all.filter(x => x.result === 'present').length >= 60);
});
test('真实照片倒着拍也一样', () => {
  const img = orient(photo, 3), r = align(img, board, 'top');
  assert.ok(r.sure); assert.ok(offBy(r.H, CORNERS.map(([x, y]) => [photo.width - x, photo.height - y])) < 10);
  assert.deepEqual(missing(img, r.H), ['C4', 'J3']);
});
test('手动点的四角差 15 像素，会自动校正', () => {
  const from = cornerPoints(board, 'top'), to = CORNERS.map(([x, y], i) => [x + (i % 2 ? 15 : -15), y + (i < 2 ? 12 : -12)]);
  const r = align(photo, board, 'top', homography(from, to)); assert.ok(r.sure); assert.ok(offBy(r.H, CORNERS) < 10);
});
test('照片和工程不是同一块板，或者照片里没有板子，不下结论', () => {
  assert.ok(!align(photo, load(fileURLToPath(new URL('../examples/rc-board', import.meta.url))), 'top')?.sure);
  const data = new Uint8ClampedArray(800 * 600 * 4).map((_, i) => i % 4 === 3 ? 255 : 120 + (i * 7919 % 23));
  assert.ok(!align({ data, width: 800, height: 600 }, board, 'top')?.sure);
});
test('安装孔、测试点这类没有元件的封装不参与核对', () => {
  const skipped = board.components.filter(c => c.skip); assert.ok(skipped.length >= 4);
  const checked = new Set(inspect(photo, board, align(photo, board, 'top', null).H, 'top').map(r => r.id)); assert.ok(skipped.every(c => !checked.has(c.id)));
});
test('按 EXIF 方向转正', () => {
  const img = { data: Uint8ClampedArray.from([1, 2, 3, 4, 5, 6].flatMap(v => [v, v, v, 255])), width: 3, height: 2 }, reds = i => [i.width, i.height, ...[...i.data].filter((_, k) => k % 4 === 0)];
  assert.deepEqual(reds(orient(img, 1)), [3, 2, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(reds(orient(img, 3)), [3, 2, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual(reds(orient(img, 6)), [2, 3, 4, 1, 5, 2, 6, 3]);
  assert.deepEqual(reds(orient(img, 8)), [2, 3, 3, 6, 2, 5, 1, 4]);
});
