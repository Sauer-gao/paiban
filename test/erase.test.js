// 合成漏焊的抹图程序：抹掉的要真的变成空焊盘，没抹的一个像素都不动。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { align } from '../src/align.js';
import { buildBoard } from '../src/board.js';
import { loadPcb, openProject } from '../src/eprj3.js';
import { project } from '../src/geom.js';
import { inspect } from '../src/inspect.js';
import { readJpeg } from '../src/photo.js';
import { CONDITIONS, eraser } from '../bench/erase.mjs';

const dir = fileURLToPath(new URL('../examples/powermux54', import.meta.url)), board = buildBoard(loadPcb(openProject(dir))), photo = readJpeg(fs.readFileSync(dir + '/photo-top.jpg')), { H } = align(photo, board, 'top');
const e = eraser(photo, board, H, 'top', ['C4', 'J3'], '测试'), pick = ['R8', 'C3', 'U5', 'D11'].map(d => board.components.find(c => c.designator === d)), made = e.erase(pick);

test('抹掉的四个元件都查得出来，别的元件结论不变', () => {
  assert.deepEqual(made.done, ['R8', 'C3', 'U5', 'D11']);
  const before = inspect(photo, board, H, 'top'), after = inspect(made.photo, board, H, 'top');
  for (const [i, r] of after.entries()) assert.equal(r.result, made.done.includes(r.designator) ? 'missing' : before[i].result, r.designator);
});
test('同一个种子抹两次，结果一个像素都不差；离得远的地方没动过', () => {
  assert.deepEqual(e.erase(pick).photo.data, made.photo.data);
  const c = board.components.find(x => x.designator === 'U4'), [x, y] = project(H, [c.x, c.y]).map(Math.round), i = (y * photo.width + x) * 4; assert.deepEqual([...made.photo.data.subarray(i, i + 40)], [...photo.data.subarray(i, i + 40)]);
});
test('本来就空着的、没有东西可抹的，会说明原因', () => {
  assert.equal(e.why(board.components.find(c => c.designator === 'C4')), '本来就没有元件'); assert.deepEqual(e.erase([board.components.find(c => c.designator === 'J3')]).failed, [['J3', '本来就没有元件']]);
});
test('改变拍摄条件不改变照片大小', () => { for (const [name, f] of Object.entries(CONDITIONS)) { const r = f({ width: 40, height: 30, data: photo.data.slice(0, 4800) }, 'x'); assert.deepEqual([r.width, r.height, r.data.length], [40, 30, 4800], name); } });
